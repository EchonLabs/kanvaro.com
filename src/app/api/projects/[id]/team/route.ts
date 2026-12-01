import { NextRequest, NextResponse } from 'next/server'
import mongoose from 'mongoose'
import connectDB from '@/lib/db-config'
import { Project } from '@/models/Project'
import { User } from '@/models/User'
import '@/models/CustomRole'
import { authenticateUser } from '@/lib/auth-utils'
import { PermissionService } from '@/lib/permissions/permission-service'
import { Permission } from '@/lib/permissions/permission-definitions'
import { normalizeUploadUrl } from '@/lib/file-utils'
import { notificationService, NotificationService } from '@/lib/notification-service'

// GET /api/projects/[id]/team - Get project team members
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

    if (!mongoose.Types.ObjectId.isValid(projectId)) {
      return NextResponse.json({ error: 'Project not found' }, { status: 404 })
    }

    // Check if user has budget handling permission
    const permissions = await PermissionService.getUserPermissions(userId)
    const hasBudgetPermission = PermissionService.hasPermissionIn(permissions, Permission.BUDGET_HANDLING)

    // Find project and populate team members
    const project = await Project.findOne({
      _id: projectId,
      organization: organizationId,
      is_deleted: { $ne: true }
    })
      .populate({
        path: 'teamMembers.memberId',
        select: 'firstName lastName email avatar role hourlyRate customRole',
        populate: { path: 'customRole', select: 'name' }
      })
      .populate('createdBy', 'firstName lastName email avatar')
      .populate('client', 'firstName lastName email avatar')
      .populate({
        path: 'projectRoles.user',
        select: 'firstName lastName email avatar role customRole',
        populate: { path: 'customRole', select: 'name' }
      })

    if (!project) {
      return NextResponse.json(
        { error: 'Project not found' },
        { status: 404 }
      )
    }

    // Any member of the organisation could read any project's team: only the
    // project's own people (and admins / project:view_all) may now.
    if (!PermissionService.canAccessProjectIn(permissions, projectId)) {
      return NextResponse.json(
        { error: 'You do not have access to this project' },
        { status: 403 }
      )
    }

    // Get all organization members who are not yet in the team.
    // teamMembers holds { memberId, hourlyRate } subdocuments, so excluding
    // the array itself never excluded anyone: compare the member ids.
    const teamMemberIds = (project.teamMembers || [])
      .map((m: any) => m?.memberId?._id ?? m?.memberId)
      .filter(Boolean)
    const organizationMembers = await User.find({
      organization: organizationId,
      isActive: true,
      _id: { $nin: teamMemberIds }
    })
      .select('firstName lastName email avatar role hourlyRate customRole')
      .populate('customRole', 'name')
      .lean()

    // Normalize avatar URLs for all members
    // Populated users are Mongoose documents: spreading one copies Mongoose's
    // internals, so convert to a plain object first.
    const normalizeUserAvatar = (doc: any) => {
      if (!doc) return doc
      const user = typeof doc.toObject === 'function' ? doc.toObject() : doc
      return {
        ...user,
        avatar: normalizeUploadUrl(user.avatar || '')
      }
    }

    // Auto-sync: persist user default rates to project for members missing a project-specific rate
    if (Array.isArray(project.teamMembers)) {
      let needsSave = false
      for (const tm of project.teamMembers as any[]) {
        if (tm.hourlyRate === undefined || tm.hourlyRate === null) {
          const populatedUser = tm.memberId
          const userRate = populatedUser?.hourlyRate
          if (userRate !== undefined && userRate !== null) {
            tm.hourlyRate = Number(userRate)
            needsSave = true
          }
        }
      }
      if (needsSave) {
        project.markModified('teamMembers')
        await project.save()
      }
    }

    // Enhance team members with rate info if user has permission
    const enhanceMemberWithRate = (member: any) => {
      // Handle both old ObjectId format and new object format
      const memberId = member.memberId || member._id || member
      // member.hourlyRate here is the PROJECT-SPECIFIC rate from teamMembers schema
      const projectMemberHourlyRate = member.hourlyRate

      // Convert populated Mongoose document to plain object for proper spreading
      const populatedUser = typeof member === 'object' && member.memberId ? member.memberId : member
      const plainUser = populatedUser?.toObject ? populatedUser.toObject() : (populatedUser?._doc || populatedUser)
      const normalizedMember = normalizeUserAvatar(plainUser)

      if (!hasBudgetPermission) {
        const { hourlyRate, ...memberWithoutRate } = normalizedMember
        return memberWithoutRate
      }

      // Get the user's default hourly rate from their profile
      const userDefaultHourlyRate = normalizedMember?.hourlyRate

      // Use project-specific rate from teamMembers if available, otherwise fall back to memberRates
      let projectRate = projectMemberHourlyRate
      if (projectRate === undefined) {
        const projectRateEntry = project.memberRates?.find(
          (r: any) => r.user.toString() === memberId.toString()
        )
        projectRate = projectRateEntry ? projectRateEntry.hourlyRate : undefined
      }

      // Fall back to user's default rate if no project-specific rate
      const effectiveProjectRate = projectRate ?? userDefaultHourlyRate

      return {
        ...normalizedMember,
        hourlyRate: userDefaultHourlyRate,
        projectHourlyRate: effectiveProjectRate,
      }
    }

    return NextResponse.json({
      success: true,
      data: {
        teamMembers: Array.isArray(project.teamMembers)
          ? project.teamMembers.map(enhanceMemberWithRate)
          : project.teamMembers ? [enhanceMemberWithRate(project.teamMembers)] : [],
        // Spreading the subdocument itself sent Mongoose internals, including
        // $__parent: the whole project with its budget and member rates, to
        // every caller (about 141 KB). Use the plain object instead.
        projectRoles: (project.projectRoles || []).map((pr: any) => {
          const role = typeof pr?.toObject === 'function' ? pr.toObject() : pr
          return {
            ...role,
            user: pr.user ? normalizeUserAvatar(pr.user) : pr.user
          }
        }),
        createdBy: normalizeUserAvatar(project.createdBy),
        client: normalizeUserAvatar(project.client),
        // Rates only with budget:handling, as for team members above; this
        // list used to send every organisation member's rate to everyone.
        availableMembers: organizationMembers.map((member: any) => {
          const { hourlyRate, ...rest } = normalizeUserAvatar(member)
          return hasBudgetPermission ? { ...rest, hourlyRate } : rest
        }),
        // Include project budget info if user has permission
        budget: hasBudgetPermission ? project.budget : undefined
      }
    })

  } catch (error) {
    console.error('Get project team error:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}

// PUT /api/projects/[id]/team - Update team member rate (or other details)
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
    const { memberId, hourlyRate } = await request.json()


    if (!memberId) {
      return NextResponse.json(
        { error: 'Member ID is required' },
        { status: 400 }
      )
    }

    // If updating hourly rate, check budget permission
    if (hourlyRate !== undefined) {
      const hasBudgetPermission = await PermissionService.hasPermission(userId.toString(), Permission.BUDGET_HANDLING)
      if (!hasBudgetPermission) {
        return NextResponse.json(
          { error: 'Insufficient permissions to manage budget/rates' },
          { status: 403 }
        )
      }
    } else {
      // If updating other things (future use), check project manage team permission
      const canManageTeam = await PermissionService.hasPermission(userId, Permission.PROJECT_MANAGE_TEAM, projectId)
      if (!canManageTeam) {
        return NextResponse.json(
          { error: 'Insufficient permissions to manage project team' },
          { status: 403 }
        )
      }
    }

    // Find project
    const project = await Project.findOne({
      _id: projectId,
      organization: organizationId,
      is_deleted: { $ne: true }
    })

    if (!project) {
      return NextResponse.json(
        { error: 'Project not found' },
        { status: 404 }
      )
    }

    // Verify member is in team
    const memberExists = Array.isArray(project.teamMembers)
      ? project.teamMembers.some((m: any) => (m.memberId || m).toString() === memberId.toString())
      : project.teamMembers?.toString() === memberId.toString()

    if (!memberExists) {
      return NextResponse.json(
        { error: 'Member is not in the project team' },
        { status: 400 }
      )
    }

    // Update hourly rate directly on team member
    if (hourlyRate !== undefined) {

      // Find and update the team member
      if (Array.isArray(project.teamMembers)) {
        const teamMember = project.teamMembers.find((m: any) => {
          const mId = m.memberId || m
          // Convert both to strings for comparison
          const mIdStr = mId ? mId.toString() : ''
          const memberIdStr = memberId ? memberId.toString() : ''
          const comparison = mIdStr === memberIdStr
          return comparison
        })

        if (teamMember) {
          teamMember.hourlyRate = hourlyRate
          // Mark the teamMembers array as modified
          project.markModified('teamMembers')
        }
      }

      const existingRateIndex = project.memberRates.findIndex(
        (r: any) => r.user.toString() === memberId
      )

      if (existingRateIndex > -1) {
        // Update existing rate
        if (hourlyRate === null || hourlyRate === '') {
          // Remove if setting to null/empty (reset to default)
          project.memberRates.splice(existingRateIndex, 1)
        } else {
          project.memberRates[existingRateIndex].hourlyRate = Number(hourlyRate)
        }
      } else if (hourlyRate !== null && hourlyRate !== '') {
        // Add new rate
        project.memberRates.push({
          user: memberId,
          hourlyRate: Number(hourlyRate)
        })
      }
    }

    await project.save()


    return NextResponse.json({
      success: true,
      message: 'Team member updated successfully'
    })

  } catch (error) {
    console.error('Update team member error:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}

// POST /api/projects/[id]/team - Add team member to project
export async function POST(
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

    // Check if user can manage team for this project
    const canManageTeam = await PermissionService.hasPermission(userId, Permission.PROJECT_MANAGE_TEAM, projectId)
    if (!canManageTeam) {
      return NextResponse.json(
        { error: 'Insufficient permissions to manage project team' },
        { status: 403 }
      )
    }

    const { memberId, role, hourlyRate } = await request.json()

    if (!memberId) {
      return NextResponse.json(
        { error: 'Member ID is required' },
        { status: 400 }
      )
    }

    // If setting hourly rate, check budget handling permission
    if (hourlyRate !== undefined && hourlyRate !== null) {
      const hasBudgetPermission = await PermissionService.hasPermission(userId.toString(), Permission.BUDGET_HANDLING)
      if (!hasBudgetPermission) {
        return NextResponse.json(
          { error: 'Insufficient permissions to manage budget/rates' },
          { status: 403 }
        )
      }
    }

    // Find project
    const project = await Project.findOne({
      _id: projectId,
      organization: organizationId,
      is_deleted: { $ne: true }
    })

    if (!project) {
      return NextResponse.json(
        { error: 'Project not found' },
        { status: 404 }
      )
    }

    // Check if member exists and belongs to organization
    const member = await User.findOne({
      _id: memberId,
      organization: organizationId,
      isActive: true
    })

    if (!member) {
      return NextResponse.json(
        { error: 'Member not found or inactive' },
        { status: 404 }
      )
    }

    // Check if member is already in the team
    const memberAlreadyExists = Array.isArray(project.teamMembers)
      ? project.teamMembers.some((m: any) => (m.memberId || m).toString() === memberId.toString())
      : project.teamMembers?.toString() === memberId.toString()

    if (memberAlreadyExists) {
      return NextResponse.json(
        { error: 'Member is already in the project team' },
        { status: 400 }
      )
    }

    // Determine the rate to use: explicit rate > user's default rate > undefined
    const effectiveRate = (hourlyRate !== undefined && hourlyRate !== null)
      ? Number(hourlyRate)
      : (member.hourlyRate ? Number(member.hourlyRate) : undefined)

    // Add member to team
    if (Array.isArray(project.teamMembers)) {
      project.teamMembers.push({
        memberId,
        hourlyRate: effectiveRate
      })
    } else {
      project.teamMembers = [{
        memberId,
        hourlyRate: effectiveRate
      }]
    }

    // Add project role if specified
    if (role && ['project_manager', 'project_member', 'project_viewer', 'project_client', 'project_account_manager', 'project_qa_lead', 'project_tester'].includes(role)) {
      // Remove existing role for this user if any
      project.projectRoles = project.projectRoles.filter(
        (r: any) => r.user.toString() !== memberId
      )

      // Add new role
      project.projectRoles.push({
        user: memberId,
        role: role,
        assignedBy: userId,
        assignedAt: new Date()
      })
    }

    await project.save()
    let baseUrl: string

    // First, check if NEXT_PUBLIC_APP_URL is explicitly set (recommended for all environments)
    if (process.env.NEXT_PUBLIC_APP_URL) {
      baseUrl = process.env.NEXT_PUBLIC_APP_URL.replace(/\/$/, '') // Remove trailing slash
    } else {
      // Fall back to detecting from request headers
      // When behind a proxy/load balancer, check x-forwarded-* headers first
      const forwardedHost = request.headers.get('x-forwarded-host')
      const forwardedProto = request.headers.get('x-forwarded-proto')

      // Get the host from various sources, prioritizing origin/referer headers for external URLs
      const originHeader = request.headers.get('origin')
      const refererHeader = request.headers.get('referer')
      const hostHeader = request.headers.get('host')

      // Extract host from origin or referer (these usually have the correct external domain)
      let extractedHost: string | null = null
      let extractedProtocol: string | null = null

      if (originHeader) {
        try {
          const originUrl = new URL(originHeader)
          extractedHost = originUrl.host
          extractedProtocol = originUrl.protocol.replace(':', '')
        } catch (e) {
          // Invalid origin, continue
        }
      }

      if (!extractedHost && refererHeader) {
        try {
          const refererUrl = new URL(refererHeader)
          extractedHost = refererUrl.host
          extractedProtocol = refererUrl.protocol.replace(':', '')
        } catch (e) {
          // Invalid referer, continue
        }
      }

      // Determine protocol
      let protocol: string
      if (extractedProtocol) {
        protocol = extractedProtocol
      } else if (forwardedProto) {
        protocol = forwardedProto.split(',')[0].trim() // Use first proto if multiple
      } else if (hostHeader?.includes('localhost') || hostHeader?.includes('127.0.0.1')) {
        protocol = 'http'
      } else {
        protocol = 'https' // Default to https for production domains
      }

      // Determine host - prefer extracted host from origin/referer, then forwarded host, then host header
      let host: string
      if (extractedHost && !extractedHost.includes('localhost') && !extractedHost.includes('127.0.0.1')) {
        // Use extracted host if it's a valid external domain
        host = extractedHost
      } else if (forwardedHost) {
        host = forwardedHost.split(',')[0].trim() // Use first host if multiple
      } else if (hostHeader) {
        host = hostHeader.replace(/^https?:\/\//, '') // Remove protocol if present
      } else {
        host = 'localhost:3000' // Fallback
        protocol = 'http'
      }

      // Clean up host (remove any protocol prefix, remove trailing slash, remove port if default)
      host = host.replace(/^https?:\/\//, '').replace(/\/$/, '')
      // Remove default ports
      host = host.replace(/^(.+):80$/, '$1')
      host = host.replace(/^(.+):443$/, '$1')

      baseUrl = `${protocol}://${host}`
    }

    // Send notification to the added member
    await notificationService.notifyProjectTeamMemberAdded(
      projectId,
      [memberId],
      organizationId,
      project.name,
      baseUrl
    )

    // Populate and return updated team
    const updatedProject = await Project.findById(projectId)
      .populate('teamMembers.memberId', 'firstName lastName email avatar role')
      .populate('projectRoles.user', 'firstName lastName email avatar')

    return NextResponse.json({
      success: true,
      message: 'Team member added successfully',
      data: {
        teamMembers: updatedProject.teamMembers,
        projectRoles: updatedProject.projectRoles
      }
    })

  } catch (error) {
    console.error('Add team member error:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}

// DELETE /api/projects/[id]/team - Remove team member from project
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

    // Check if user can manage team for this project
    const canManageTeam = await PermissionService.hasPermission(userId, Permission.PROJECT_MANAGE_TEAM, projectId)
    if (!canManageTeam) {
      return NextResponse.json(
        { error: 'Insufficient permissions to manage project team' },
        { status: 403 }
      )
    }

    const { searchParams } = new URL(request.url)
    const memberId = searchParams.get('memberId')

    if (!memberId) {
      return NextResponse.json(
        { error: 'Member ID is required' },
        { status: 400 }
      )
    }

    // Find project
    const project = await Project.findOne({
      _id: projectId,
      organization: organizationId,
      is_deleted: { $ne: true }
    })

    if (!project) {
      return NextResponse.json(
        { error: 'Project not found' },
        { status: 404 }
      )
    }

    // Prevent removing the project creator
    if (project.createdBy.toString() === memberId) {
      return NextResponse.json(
        { error: 'Cannot remove project creator from team' },
        { status: 400 }
      )
    }

    // Remove member from team
    project.teamMembers = Array.isArray(project.teamMembers)
      ? project.teamMembers.filter((m: any) => (m.memberId || m).toString() !== memberId.toString())
      : []

    // Remove project roles for this user
    project.projectRoles = project.projectRoles.filter(
      (r: any) => r.user.toString() !== memberId
    )

    await project.save()

    return NextResponse.json({
      success: true,
      message: 'Team member removed successfully'
    })

  } catch (error) {
    console.error('Remove team member error:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}

