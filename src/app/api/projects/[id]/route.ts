import { NextRequest, NextResponse } from 'next/server'
import connectDB from '@/lib/db-config'
import { Project } from '@/models/Project'
import { Task } from '@/models/Task'
import { TimeEntry } from '@/models/TimeEntry'
import { authenticateUser } from '@/lib/auth-utils'
import { PermissionService } from '@/lib/permissions/permission-service'
import { Permission } from '@/lib/permissions/permission-definitions'
import { Types } from 'mongoose'
import { User } from '@/models/User'
import { logActivity } from '@/lib/activity-logger'
import { invalidateCache } from '@/lib/redis'
import { checkProjectAccess } from '@/lib/permissions/project-access'
import { resolveProjectCreator } from '@/lib/projects/creator'

/** Removes every hourly rate from a project (plain object), in place. */
function stripRates(projectData: any) {
  delete projectData.memberRates
  if (projectData.budget) delete projectData.budget.defaultHourlyRate
  if (Array.isArray(projectData.teamMembers)) {
    projectData.teamMembers = projectData.teamMembers.map((tm: any) => {
      const { hourlyRate, ...member } = tm || {}
      if (member.memberId && typeof member.memberId === 'object') {
        const { hourlyRate: _rate, billingRate: _billing, ...user } = member.memberId
        member.memberId = user
      }
      return member
    })
  }
}

export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    await connectDB()

    const authResult = await authenticateUser()
    if ('error' in authResult) {
      return NextResponse.json(
        { error: authResult.error },
        { status: authResult.status }
      )
    }

    const { user } = authResult
    const userId = user.id
    const organizationId = user.organization
    const projectId = params.id

    // Find project (only non-deleted projects)
    const project = await Project.findOne({
      _id: projectId,
      organization: organizationId,
      is_deleted: { $ne: true } // Only return non-deleted projects
    })
      .populate('createdBy', 'firstName lastName email avatar')
      .populate('teamMembers.memberId', 'firstName lastName email avatar role hourlyRate billingRate')
      .populate('client', 'firstName lastName email avatar')
      .populate('projectRoles.user', 'firstName lastName email avatar')

    if (!project) {
      return NextResponse.json(
        { error: 'Project not found' },
        { status: 404 }
      )
    }
    // Check if user can access this project. Uses the shared rule (admins and
    // project:view_all, including via a custom role, see every project in
    // the organisation; everyone else the projects they are on). The old
    // hand-written check left out the project's client, so a client could
    // see their project in the reports but got 403 here.
    const permissions = await PermissionService.getUserPermissions(userId)
    if (!PermissionService.canAccessProjectIn(permissions, projectId)) {
      return NextResponse.json(
        { error: 'Access denied to project' },
        { status: 403 }
      )
    }

    if (!project) {
      return NextResponse.json(
        { error: 'Project not found' },
        { status: 404 }
      )
    }

    // Calculate progress from tasks and time stats in parallel
    const [taskStats, timeEntries] = await Promise.all([
      Task.aggregate([
        { $match: { project: new Types.ObjectId(projectId) } },
        {
          $group: {
            _id: null,
            totalTasks: { $sum: 1 },
            tasksCompleted: {
              $sum: {
                $cond: [{ $in: ['$status', ['done', 'completed']] }, 1, 0]
              }
            }
          }
        }
      ]),
      TimeEntry.find({ project: projectId })
        .select('duration user hourlyRate')
        .lean()
    ])

    const totalTasks = taskStats[0]?.totalTasks || 0
    const tasksCompleted = taskStats[0]?.tasksCompleted || 0
    const completionPercentage = totalTasks > 0 ? Math.round((tasksCompleted / totalTasks) * 100) : 0

    const progress = {
      completionPercentage,
      tasksCompleted,
      totalTasks
    }

    // Calculate stats for reports tab and budget consumption
    const totalMinutes = timeEntries.reduce((sum: number, entry: any) => sum + (entry.duration || 0), 0)

    // Build rate map for project team members to resolve individual member hourly rates
    const memberRateMap = new Map<string, number>()

    // 1. Check project.memberRates overrides
    if (Array.isArray(project.memberRates)) {
      for (const mr of project.memberRates) {
        const userId = mr.user?._id?.toString() || mr.user?.toString()
        if (userId && typeof mr.hourlyRate === 'number' && mr.hourlyRate > 0) {
          memberRateMap.set(userId, mr.hourlyRate)
        }
      }
    }

    // 2. Check teamMembers project-specific rate and member's profile default rate
    if (Array.isArray(project.teamMembers)) {
      for (const tm of project.teamMembers) {
        const memberId = tm.memberId?._id?.toString() || tm.memberId?.toString()
        if (memberId) {
          if (typeof tm.hourlyRate === 'number' && tm.hourlyRate > 0) {
            memberRateMap.set(memberId, tm.hourlyRate)
          } else if (!memberRateMap.has(memberId)) {
            const memberObj = tm.memberId as any
            const userRate = memberObj?.hourlyRate ?? memberObj?.billingRate
            if (typeof userRate === 'number' && userRate > 0) {
              memberRateMap.set(memberId, userRate)
            }
          }
        }
      }
    }

    const defaultHourlyRate = project.budget?.defaultHourlyRate || 0

    // Calculate labor cost from real-time logged hours
    let loggedHoursLaborCost = 0
    for (const entry of timeEntries) {
      const durationHours = (entry.duration || 0) / 60
      const entryUserId = entry.user?.toString()
      const rate = (typeof entry.hourlyRate === 'number' && entry.hourlyRate > 0)
        ? entry.hourlyRate
        : (entryUserId && memberRateMap.has(entryUserId))
          ? memberRateMap.get(entryUserId)!
          : defaultHourlyRate
      loggedHoursLaborCost += durationHours * rate
    }
    loggedHoursLaborCost = Math.round(loggedHoursLaborCost * 100) / 100

    const totalBudget = project.budget?.total || 0
    const expensesSpent = project.budget?.spent || 0
    // Total spent: based on real-time logged hours if any, plus expense tracking spent, or fallback
    const actualSpend = loggedHoursLaborCost > 0
      ? (expensesSpent > 0 ? loggedHoursLaborCost + expensesSpent : loggedHoursLaborCost)
      : expensesSpent
    const budgetRemaining = Math.max(0, totalBudget - actualSpend)
    const budgetUtilizationRate = totalBudget > 0 ? Math.round((actualSpend / totalBudget) * 1000) / 10 : 0

    const stats = {
      tasks: {
        total: totalTasks,
        completed: tasksCompleted,
        completionRate: completionPercentage
      },
      budget: {
        total: totalBudget,
        spent: actualSpend,
        actualSpend,
        loggedHoursCost: loggedHoursLaborCost,
        expensesSpent,
        remaining: budgetRemaining,
        utilizationRate: budgetUtilizationRate
      },
      timeTracking: {
        totalHours: Math.round((totalMinutes / 60) * 10) / 10,
        entries: timeEntries.length
      }
    }

    const projectData = project.toObject()
    // The creator may have been removed; never return a null creator
    projectData.createdBy = resolveProjectCreator(
      projectData.createdBy,
      project.populated('createdBy')
    ) as any
    // Cross-reference teamMembers with User collection for isActive === true
    if (Array.isArray(projectData.teamMembers) && projectData.teamMembers.length > 0) {
      const memberIds = projectData.teamMembers.map((tm: any) => tm.memberId?._id || tm.memberId).filter(Boolean)
      const activeUsers = await User.find({ _id: { $in: memberIds }, isActive: true }).select('_id')
      const activeUserIds = new Set(activeUsers.map((u: any) => u._id.toString()))
      projectData.teamMembers = projectData.teamMembers.filter(
        (tm: any) => {
          const id = tm.memberId?._id?.toString() || tm.memberId?.toString()
          return id && activeUserIds.has(id)
        }
      )
    }
    // Hourly rates are budget data: only with budget:handling, as on the
    // project team route. This route used to send every member's project
    // rate, profile and billing rates to anyone on the project (a viewer
    // saw "31/hr" for a colleague on the project overview). Budget totals
    // and the computed spend stay visible.
    if (!PermissionService.hasPermissionIn(permissions, Permission.BUDGET_HANDLING)) {
      stripRates(projectData)
    }
    // Ensure externalLinks always exists with proper structure
    if (!projectData.externalLinks) {
      projectData.externalLinks = {
        figma: [],
        documentation: []
      }
    } else {
      // Ensure arrays exist even if undefined
      projectData.externalLinks = {
        figma: Array.isArray(projectData.externalLinks.figma) ? projectData.externalLinks.figma : [],
        documentation: Array.isArray(projectData.externalLinks.documentation) ? projectData.externalLinks.documentation : []
      }
    }
    return NextResponse.json({
      success: true,
      data: {
        ...projectData,
        progress,
        stats
      }
    })

  } catch (error) {
    console.error('Get project error:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}

export async function PUT(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    await connectDB()

    const authResult = await authenticateUser()
    if ('error' in authResult) {
      return NextResponse.json(
        { error: authResult.error },
        { status: authResult.status }
      )
    }

    const { user } = authResult
    const userId = user.id
    const organizationId = user.organization
    const projectId = params.id

    // Check if user can update this project
    // F27: project:update is granted organisation-wide to project managers, so
    // also need access to this project.
    const updateAccess = await checkProjectAccess({ user, projectId, permission: Permission.PROJECT_UPDATE })
    if (!updateAccess.ok && updateAccess.response.status === 404) {
      return NextResponse.json({ error: 'Project not found' }, { status: 404 })
    }
    if (!updateAccess.ok) {
      return NextResponse.json(
        { error: 'Insufficient permissions to update project' },
        { status: 403 }
      )
    }

    const updateData = await request.json()

    // Check for duplicate project name if name is being updated (excluding deleted projects and current project)
    if (updateData.name && updateData.name.trim()) {
      const existingProject = await Project.findOne({
        name: updateData.name.trim(),
        createdBy: userId,
        organization: organizationId,
        is_deleted: { $ne: true }, // Exclude deleted projects
        _id: { $ne: projectId } // Exclude current project
      })

      if (existingProject) {
        return NextResponse.json(
          { error: 'A project with this name already exists' },
          { status: 409 }
        )
      }
    }

    // Validate client data before building update object
    if (updateData.clients !== undefined) {
      if (!Array.isArray(updateData.clients)) {
        return NextResponse.json(
          { error: 'clients must be an array of client IDs' },
          { status: 400 }
        )
      }
      if (updateData.clients.length > 0) {
        const clientId = updateData.clients[0]
        if (typeof clientId !== 'string' || !Types.ObjectId.isValid(clientId)) {
          return NextResponse.json(
            { error: 'Invalid client ID provided' },
            { status: 400 }
          )
        }
      }
    } else if (updateData.client !== undefined) {
      if (updateData.client && !Types.ObjectId.isValid(updateData.client)) {
        return NextResponse.json(
          { error: 'Invalid client ID provided' },
          { status: 400 }
        )
      }
    }

    // Build update object with proper handling for nested fields
    const updateObject: any = { $set: {} }
    
    // Explicitly handle status field if provided
    if (updateData.status !== undefined) {
      updateObject.$set['status'] = updateData.status
    }
    
    // Explicitly handle priority field if provided
    if (updateData.priority !== undefined) {
      updateObject.$set['priority'] = updateData.priority
    }
    
    // Rates need budget:handling. Without it the caller never sees them (GET
    // strips them), so the edit form sends members without rates and a
    // fallback default rate: keep the stored rates instead of overwriting
    // them, and ignore any rate sent.
    const callerPermissions = updateAccess.permissions
    const canSetRates = PermissionService.hasPermissionIn(callerPermissions, Permission.BUDGET_HANDLING)
    const storedProject = updateData.budget === undefined && updateData.teamMembers === undefined
      ? null
      : await Project.findOne({ _id: projectId, organization: organizationId })
          .select('teamMembers budget')
          .lean() as any

    // F27: the edit form always sends the whole budget and team. Changing the
    // money needs financial:manage_budget, and changing who is on the team
    // needs project:manage_team (as on the team routes); project:update alone
    // only re-sends what is already stored, which is then left alone.
    if (updateData.budget !== undefined) {
      const sent = updateData.budget && typeof updateData.budget === 'object' ? updateData.budget : {}
      const stored = storedProject?.budget || {}
      const num = (v: unknown) => (v === undefined || v === null || v === '' ? 0 : Number(v))
      const moneyChanged =
        num(sent.total) !== num(stored.total) ||
        ['materials', 'overhead', 'external'].some(
          (key) => num(sent.categories?.[key]) !== num(stored.categories?.[key])
        )
      if (moneyChanged) {
        if (!PermissionService.hasPermissionIn(callerPermissions, Permission.FINANCIAL_MANAGE_BUDGET, projectId)) {
          return NextResponse.json(
            { error: 'You do not have permission to change the project budget' },
            { status: 403 }
          )
        }
        const values = [sent.total, ...['materials', 'overhead', 'external'].map((k) => sent.categories?.[k])]
        if (values.some((v) => v !== undefined && v !== null && v !== '' && (!Number.isFinite(Number(v)) || Number(v) < 0))) {
          return NextResponse.json({ error: 'Budget amounts must be numbers of 0 or more' }, { status: 400 })
        }
        const { defaultHourlyRate, spent: _spent, lastUpdated: _lu, updatedBy: _ub, ...rest } = sent
        const budget: any = {
          ...rest,
          // Spent is worked out from expenses; never taken from the form.
          spent: stored.spent ?? 0,
          defaultHourlyRate: canSetRates && defaultHourlyRate !== undefined ? defaultHourlyRate : stored.defaultHourlyRate,
          lastUpdated: new Date(),
          updatedBy: userId
        }
        updateObject.$set['budget'] = budget
      } else {
        if (canSetRates && sent.defaultHourlyRate !== undefined && num(sent.defaultHourlyRate) !== num(stored.defaultHourlyRate)) {
          updateObject.$set['budget.defaultHourlyRate'] = sent.defaultHourlyRate
        }
        // Amounts unchanged: a currency change is still saved for callers who
        // may manage the budget. Without that permission it is left alone, not
        // refused: the edit form always sends the organisation currency, so
        // refusing would block every edit of a project whose stored currency
        // differs from it.
        if (
          typeof sent.currency === 'string' && sent.currency.trim() &&
          sent.currency !== (stored.currency ?? 'USD') &&
          PermissionService.hasPermissionIn(callerPermissions, Permission.FINANCIAL_MANAGE_BUDGET, projectId)
        ) {
          updateObject.$set['budget.currency'] = sent.currency
        }
      }
    }

    // Handle billable default toggle
    if (updateData.isBillableByDefault !== undefined) {
      updateObject.$set['isBillableByDefault'] = !!updateData.isBillableByDefault
    }

    // Handle teamMembers array
    if (updateData.teamMembers !== undefined) {
      if (!Array.isArray(updateData.teamMembers)) {
        return NextResponse.json({ error: 'teamMembers must be a list' }, { status: 400 })
      }
      const memberIdOf = (tm: any) => String(typeof tm === 'object' && tm ? (tm.memberId?._id ?? tm.memberId) : tm)
      const storedMembers = (storedProject?.teamMembers || []) as any[]
      const before = new Set(storedMembers.map(memberIdOf))
      const after = new Set((updateData.teamMembers as any[]).map(memberIdOf))
      const membersChanged = before.size !== after.size || Array.from(after).some((id) => !before.has(id))
      if (membersChanged && !PermissionService.hasPermissionIn(callerPermissions, Permission.PROJECT_MANAGE_TEAM, projectId)) {
        return NextResponse.json(
          { error: 'You do not have permission to change the project team' },
          { status: 403 }
        )
      }

      let teamMembers = updateData.teamMembers
      if (!canSetRates) {
        const storedRates = new Map<string, number | undefined>(
          storedMembers.map((tm: any) => [String(tm.memberId), tm.hourlyRate])
        )
        teamMembers = teamMembers.map((tm: any) => {
          const memberId = memberIdOf(tm)
          const { hourlyRate, ...rest } = typeof tm === 'object' && tm ? tm : { memberId: tm }
          const stored = storedRates.get(memberId)
          return stored === undefined ? rest : { ...rest, hourlyRate: stored }
        })
      }
      if (membersChanged || canSetRates) {
        updateObject.$set['teamMembers'] = teamMembers
      }
    }
    
    // Handle client (single value, but may come as array from frontend)
    if (updateData.clients !== undefined) {
      if (Array.isArray(updateData.clients) && updateData.clients.length > 0) {
        updateObject.$set['client'] = updateData.clients[0]
      } else {
        updateObject.$set['client'] = null
      }
    } else if (updateData.client !== undefined) {
      updateObject.$set['client'] = updateData.client || null
    }
    
    // Handle tags array
    if (updateData.tags !== undefined) {
      updateObject.$set['tags'] = updateData.tags
    }
    
    // Handle customFields object
    if (updateData.customFields !== undefined) {
      updateObject.$set['customFields'] = updateData.customFields
    }
    
    // Handle date fields (convert string dates to Date objects)
    if (updateData.startDate !== undefined) {
      updateObject.$set['startDate'] = updateData.startDate 
        ? new Date(updateData.startDate) 
        : updateData.startDate
    }
    if (updateData.endDate !== undefined) {
      updateObject.$set['endDate'] = updateData.endDate 
        ? new Date(updateData.endDate) 
        : updateData.endDate
    }
    
    // Handle isDraft flag
    if (updateData.isDraft !== undefined) {
      updateObject.$set['isDraft'] = updateData.isDraft
    }
    
    // Extract settings if present and handle nested updates
    if (updateData.settings) {
      if (updateData.settings.kanbanStatuses !== undefined) {
        updateObject.$set['settings.kanbanStatuses'] = updateData.settings.kanbanStatuses
      }
      // Handle other settings fields
      if (updateData.settings.allowTimeTracking !== undefined) {
        updateObject.$set['settings.allowTimeTracking'] = updateData.settings.allowTimeTracking
      }
      if (updateData.settings.allowManualTimeSubmission !== undefined) {
        updateObject.$set['settings.allowManualTimeSubmission'] = updateData.settings.allowManualTimeSubmission
      }
      if (updateData.settings.allowExpenseTracking !== undefined) {
        updateObject.$set['settings.allowExpenseTracking'] = updateData.settings.allowExpenseTracking
      }
      if (updateData.settings.requireApproval !== undefined) {
        updateObject.$set['settings.requireApproval'] = updateData.settings.requireApproval
      }
      if (updateData.settings.notifications) {
        Object.keys(updateData.settings.notifications).forEach(key => {
          updateObject.$set[`settings.notifications.${key}`] = updateData.settings.notifications[key]
        })
      }
    }
    
    // Handle attachments array
    if (updateData.attachments !== undefined) {
      updateObject.$set['attachments'] = updateData.attachments.map((att: any) => ({
        name: att.name,
        url: att.url,
        size: att.size,
        type: att.type,
        uploadedBy: att.uploadedById || att.uploadedBy || userId,
        uploadedAt: att.uploadedAt ? new Date(att.uploadedAt) : new Date()
      }))
    }
    
    // Handle externalLinks object
    if (updateData.externalLinks !== undefined) {
      const processedExternalLinks = {
        figma: Array.isArray(updateData.externalLinks.figma) 
          ? updateData.externalLinks.figma.filter((link: string) => link && link.trim()).map((link: string) => link.trim())
          : [],
        documentation: Array.isArray(updateData.externalLinks.documentation) 
          ? updateData.externalLinks.documentation.filter((link: string) => link && link.trim()).map((link: string) => link.trim())
          : []
      }
      updateObject.$set['externalLinks'] = processedExternalLinks
      console.log('Updating externalLinks:', JSON.stringify(processedExternalLinks, null, 2))
    }
    
    // Other plain top-level fields: an allowlist, not a pass-through. Copying
    // every unhandled key into $set let a caller with project:update soft-delete
    // the project (`is_deleted`), reach into budget / team fields through dotted
    // names ("budget.total", "teamMembers.0.hourlyRate") and skip the checks
    // above, or rewrite `organization` / `createdBy`. Everything else this
    // route accepts is handled explicitly above.
    const PLAIN_UPDATABLE_FIELDS = ['name', 'description', 'isBillableByDefault', 'projectNumber']
    PLAIN_UPDATABLE_FIELDS.forEach((key) => {
      if (updateData[key] !== undefined) {
        updateObject.$set[key] = updateData[key]
      }
    })

    // Always use $set operator for proper MongoDB updates
    const finalUpdateData = updateObject

    // Fetch old project before update for team member comparison
    const oldProject = await Project.findOne({
      _id: projectId,
      organization: organizationId,
      is_deleted: { $ne: true }
    }).populate('teamMembers.memberId', 'firstName lastName email').lean()

    // Find and update project (only update non-deleted projects)
    const project = await Project.findOneAndUpdate(
      {
        _id: projectId,
        organization: organizationId,
        is_deleted: { $ne: true } // Only update non-deleted projects
      },
      finalUpdateData,
      { new: true }
    )
      .populate('createdBy', 'firstName lastName email')
      .populate('teamMembers.memberId', 'firstName lastName email')
      .populate('client', 'firstName lastName email')

    if (!project) {
      return NextResponse.json(
        { error: 'Project not found' },
        { status: 404 }
      )
    }

    // Log activity: project updated (non-blocking)
    logActivity({
      organizationId: String(organizationId),
      userId,
      action: 'project_updated',
      entityType: 'project',
      entityId: String(projectId),
      entityName: project.name,
      projectId: String(projectId),
      projectName: project.name,
      details: {
        changedFields: Object.keys(updateData).filter(k => k !== 'settings'),
        status: project.status
      }
    }).catch(err => console.error('Failed to log project update activity:', err))

    // Log team member additions/removals (non-blocking)
    if (updateData.teamMembers !== undefined && oldProject) {
      const getOldMemberIds = (members: any[]) =>
        (members || []).map((m: any) => {
          const id = m.memberId?._id?.toString() || m.memberId?.toString()
          return id
        }).filter(Boolean)

      const getNewMemberIds = (members: any[]) =>
        (members || []).map((m: any) => {
          const id = m.memberId?._id?.toString() || m.memberId?.toString()
          return id
        }).filter(Boolean)

      const oldMemberIds = getOldMemberIds((oldProject as any).teamMembers || [])
      const newMemberIds = getNewMemberIds(project.teamMembers || [])

      const addedIds = newMemberIds.filter((id: string) => !oldMemberIds.includes(id))
      const removedIds = oldMemberIds.filter((id: string) => !newMemberIds.includes(id))

      // Log added members
      const newMembersPopulated = project.teamMembers || []
      addedIds.forEach((memberId: string) => {
        const member = newMembersPopulated.find((m: any) => {
          const mId = m.memberId?._id?.toString() || m.memberId?.toString()
          return mId === memberId
        })
        const memberName = member?.memberId?.firstName && member?.memberId?.lastName
          ? `${member.memberId.firstName} ${member.memberId.lastName}`
          : undefined

        logActivity({
          organizationId: String(organizationId),
          userId,
          action: 'project_member_added',
          entityType: 'project',
          entityId: String(projectId),
          entityName: project.name,
          projectId: String(projectId),
          projectName: project.name,
          details: {
            memberId,
            memberName,
            memberRole: member?.role || undefined
          }
        }).catch(err => console.error('Failed to log project member add activity:', err))
      })

      // Log removed members
      const oldMembersPopulated = (oldProject as any).teamMembers || []
      removedIds.forEach((memberId: string) => {
        const member = oldMembersPopulated.find((m: any) => {
          const mId = m.memberId?._id?.toString() || m.memberId?.toString()
          return mId === memberId
        })
        const memberName = member?.memberId?.firstName && member?.memberId?.lastName
          ? `${member.memberId.firstName} ${member.memberId.lastName}`
          : undefined

        logActivity({
          organizationId: String(organizationId),
          userId,
          action: 'project_member_removed',
          entityType: 'project',
          entityId: String(projectId),
          entityName: project.name,
          projectId: String(projectId),
          projectName: project.name,
          details: {
            memberId,
            memberName
          }
        }).catch(err => console.error('Failed to log project member remove activity:', err))
      })
    }

    return NextResponse.json({
      success: true,
      message: 'Project updated successfully',
      data: project
    })

  } catch (error) {
    console.error('Update project error:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    await connectDB()

    const authResult = await authenticateUser()
    if ('error' in authResult) {
      return NextResponse.json(
        { error: authResult.error },
        { status: authResult.status }
      )
    }

    const { user } = authResult
    const userId = user.id
    const organizationId = user.organization
    const projectId = params.id

    const roleStr = typeof user.role === 'string' ? user.role : ''
    const isAdmin = ['admin', 'super_admin', 'superadmin'].includes(roleStr.toLowerCase())
    if (!isAdmin) {
      return NextResponse.json(
        { error: 'Insufficient permissions to delete project. Only Admins can delete projects.' },
        { status: 403 }
      )
    }

    // F22: soft delete. Deleting the document left its tasks, sprints,
    // stories and epics pointing at nothing. The project is now marked deleted
    // instead: lists and access checks skip it, and its work is kept, so the
    // delete can be undone in the database.
    const project = await Project.findOneAndUpdate(
      {
        _id: projectId,
        organization: organizationId,
        is_deleted: { $ne: true }
      },
      { $set: { is_deleted: true, deletedAt: new Date(), deletedBy: userId } },
      { new: true }
    )

    if (!project) {
      return NextResponse.json(
        { error: 'Project not found' },
        { status: 404 }
      )
    }

    // Cached task lists for this project would still show its tasks.
    invalidateCache(`tasks:*project:${projectId}*`).catch(() => {})

    return NextResponse.json({
      success: true,
      message: 'Project deleted successfully'
    })

  } catch (error) {
    console.error('Delete project error:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}
