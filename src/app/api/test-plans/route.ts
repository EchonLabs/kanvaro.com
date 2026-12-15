import { NextRequest, NextResponse } from 'next/server'
import { connectDB } from '@/lib/db-config'
import { TestPlan, Project, TestCase } from '@/models'
import mongoose from 'mongoose'
import '@/models/TestCase' // Ensure TestCase model is registered for populate
// import { getServerSession } from 'next-auth'
import { authenticateUser } from '@/lib/auth-utils'
import { hasTestPermission } from '@/lib/permissions/test-permission-helper'
import { Permission } from '@/lib/permissions/permission-definitions'
import { resolveTestListProjectFilter, escapeRegex, checkTestItemAccess } from '@/lib/test-management-scope'

export async function GET(req: NextRequest) {
  try {
    await connectDB()
    const authResult = await authenticateUser()
    
    if ('error' in authResult) {
      return NextResponse.json({ success: false, error: authResult.error }, { status: authResult.status })
    }

    const { searchParams } = new URL(req.url)
    const projectId = searchParams.get('projectId')
    const testCaseId = searchParams.get('testCaseId')
    const status = searchParams.get('status')
    const search = searchParams.get('search')
    const page = parseInt(searchParams.get('page') || '1')
    const limit = parseInt(searchParams.get('limit') || '20')

    let query: any = { organization: authResult.user.organization }

    // F8: this list checked no permission. Without test_plan:read it is now
    // limited to projects where the caller works (see test-management-scope).
    const scope = await resolveTestListProjectFilter({
      user: authResult.user,
      readPermission: Permission.TEST_PLAN_READ,
      requestedProjectId: projectId
    })
    if ('error' in scope) return scope.error
    if (scope.filter) {
      query.project = scope.filter
    }

    if (testCaseId) {
      query.testCases = testCaseId
    }

    if (status) {
      query.status = status
    }

    if (search) {
      const pattern = escapeRegex(search)
      query.$or = [
        { name: { $regex: pattern, $options: 'i' } },
        { description: { $regex: pattern, $options: 'i' } },
        { tags: { $in: [new RegExp(pattern, 'i')] } }
      ]
    }

    const skip = (page - 1) * limit

    const testPlans = await TestPlan.find(query)
      .populate('createdBy', 'firstName lastName email')
      .populate('assignedTo', 'firstName lastName email')
      .populate('project', 'name')
      .populate('testCases', 'title priority category')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)

    const total = await TestPlan.countDocuments(query)

    return NextResponse.json({
      success: true,
      data: testPlans,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit)
      }
    })
  } catch (error) {
    console.error('Error fetching test plans:', error)
    return NextResponse.json(
      { success: false, error: 'Failed to fetch test plans' },
      { status: 500 }
    )
  }
}

export async function POST(req: NextRequest) {
  try {
    await connectDB()
    const authResult = await authenticateUser()
    console.log('authResult', authResult);
    const userIdStr = (authResult as any)?.user?.id
      ? (authResult as any).user.id.toString()
      : (authResult as any)?.id?.toString?.()
    const orgIdStr = (authResult as any)?.user?.organization
      ? (authResult as any).user.organization.toString()
      : (authResult as any)?.organization?.toString?.()
    const roleStr = (((authResult as any)?.user?.role ?? (authResult as any)?.role) || '').toString()
    
    if ('error' in authResult) {
      return NextResponse.json({ success: false, error: authResult.error }, { status: authResult.status })
    }

    const {
      name,
      description,
      projectId,
      version,
      assignedTo,
      startDate,
      endDate,
      testCases,
      tags,
      customFields
    } = await req.json()

    console.log('name', name);
    console.log('projectId', projectId);
    console.log('version', version);
    console.log('assignedTo', assignedTo);
    console.log('startDate', startDate);
    console.log('endDate', endDate);
    console.log('testCases', testCases);
    console.log('tags', tags);
    console.log('customFields', customFields);
    
    if (!name || !projectId) {
      return NextResponse.json(
        { success: false, error: 'Name and projectId are required' },
        { status: 400 }
      )
    }

    // Check if user has access to the project
    const project = await Project.findById(projectId)
    if (!project) {
      return NextResponse.json({ success: false, error: 'Project not found' }, { status: 404 })
    }
    // F21: role permission alone used to grant access to any project (and
    // any organisation); see checkTestItemAccess.
    const accessDenied = await checkTestItemAccess({ user: authResult.user, projectId: project?._id, permission: Permission.TEST_PLAN_CREATE, mode: 'write' })
    if (accessDenied) return accessDenied

    // F21: test cases must belong to this project (any id was stored before).
    if (Array.isArray(testCases) && testCases.length > 0) {
      const ids = Array.from(new Set(testCases.map(String)))
      const inProject = ids.every((id) => mongoose.Types.ObjectId.isValid(id))
        ? await TestCase.countDocuments({ _id: { $in: ids }, project: project._id })
        : -1
      if (inProject !== ids.length) {
        return NextResponse.json(
          { success: false, error: "Test cases must belong to the test plan's project" },
          { status: 400 }
        )
      }
    }

    const assignedToId = typeof assignedTo === 'string' && assignedTo.trim().length > 0 ? assignedTo : undefined
    const testPlan = new TestPlan({
      name,
      description,
      organization: orgIdStr,
      project: projectId,
      version,
      createdBy: userIdStr,
      assignedTo: assignedToId,
      startDate: startDate ? new Date(startDate) : undefined,
      endDate: endDate ? new Date(endDate) : undefined,
      testCases: testCases || [],
      tags: tags || [],
      customFields: customFields || {}
    })

    await testPlan.save()
    await testPlan.populate('createdBy', 'firstName lastName email')
    await testPlan.populate('assignedTo', 'firstName lastName email')
    await testPlan.populate('project', 'name')
    await testPlan.populate('testCases', 'title priority category')

    return NextResponse.json({
      success: true,
      data: testPlan
    })
  } catch (error) {
    console.error('Error creating test plan:', error)
    return NextResponse.json(
      { success: false, error: 'Failed to create test plan' },
      { status: 500 }
    )
  }
}
