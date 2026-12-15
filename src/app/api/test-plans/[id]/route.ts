import { NextRequest, NextResponse } from 'next/server'
import { connectDB } from '@/lib/db-config'
import { TestPlan, Project, TestCase } from '@/models'
import mongoose from 'mongoose'
import '@/models/TestCase' // Ensure TestCase model is registered for populate
// import { getServerSession } from 'next-auth'
import { authenticateUser } from '@/lib/auth-utils'
import { hasTestPermission } from '@/lib/permissions/test-permission-helper'
import { checkTestItemAccess } from '@/lib/test-management-scope'
import { Permission } from '@/lib/permissions/permission-definitions'

export async function GET(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    await connectDB()
    const authResult = await authenticateUser()
    
    if ('error' in authResult) {
      return NextResponse.json({ success: false, error: authResult.error }, { status: authResult.status })
    }

    const testPlan = await TestPlan.findById(params.id)
      .populate('createdBy', 'firstName lastName email')
      .populate('assignedTo', 'firstName lastName email')
      .populate('project', 'name')
      .populate('testCases', 'title priority category automationStatus')

    if (!testPlan) {
      return NextResponse.json({ success: false, error: 'Test plan not found' }, { status: 404 })
    }

    // Check if user has access to the project (safe ObjectId comparisons)
    const project = await Project.findById(testPlan.project)
    const userIdStr_GET = (authResult as any)?.user?.id?.toString?.() || String((authResult as any)?.user?.id)
    const roleStr_GET = (((authResult as any)?.user?.role ?? (authResult as any)?.role) || '').toString()
    // F21: role permission alone used to grant access to any project (and
    // any organisation); see checkTestItemAccess.
    const accessDenied_GET = await checkTestItemAccess({ user: authResult.user, projectId: project?._id, permission: Permission.TEST_PLAN_READ, mode: 'read' })
    if (accessDenied_GET) return accessDenied_GET

    return NextResponse.json({
      success: true,
      data: testPlan
    })
  } catch (error) {
    console.error('Error fetching test plan:', error)
    return NextResponse.json(
      { success: false, error: 'Failed to fetch test plan' },
      { status: 500 }
    )
  }
}

export async function PUT(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    await connectDB()
    const authResult = await authenticateUser()
    
    if ('error' in authResult) {
      return NextResponse.json({ success: false, error: authResult.error }, { status: authResult.status })
    }

    const {
      name,
      description,
      version,
      assignedTo,
      status,
      startDate,
      endDate,
      isActive,
      testCases,
      tags,
      customFields
    } = await req.json()

    const testPlan = await TestPlan.findById(params.id)

    if (!testPlan) {
      return NextResponse.json({ success: false, error: 'Test plan not found' }, { status: 404 })
    }

    // Check if user has access to the project (safe ObjectId comparisons)
    const project = await Project.findById(testPlan.project)
    const userIdStr_PUT = (authResult as any)?.user?.id?.toString?.() || String((authResult as any)?.user?.id)
    const roleStr_PUT = (((authResult as any)?.user?.role ?? (authResult as any)?.role) || '').toString()
    // F21: role permission alone used to grant access to any project (and
    // any organisation); see checkTestItemAccess.
    const accessDenied_PUT = await checkTestItemAccess({ user: authResult.user, projectId: project?._id, permission: Permission.TEST_PLAN_UPDATE, mode: 'write' })
    if (accessDenied_PUT) return accessDenied_PUT

    // Update test plan
    testPlan.name = name || testPlan.name
    testPlan.description = description !== undefined ? description : testPlan.description
    testPlan.version = version !== undefined ? version : testPlan.version
    if (assignedTo !== undefined) {
      const assignedToId = typeof assignedTo === 'string' && assignedTo.trim().length > 0 ? assignedTo : undefined
      testPlan.assignedTo = assignedToId
    }
    testPlan.status = status || testPlan.status
    testPlan.startDate = startDate ? new Date(startDate) : testPlan.startDate
    testPlan.endDate = endDate ? new Date(endDate) : testPlan.endDate
    testPlan.isActive = isActive !== undefined ? isActive : testPlan.isActive
    if (Array.isArray(testCases)) {
      // F21: any test case id was stored, including another project's.
      const ids = Array.from(new Set(testCases.map(String)))
      if (ids.some((id) => !mongoose.Types.ObjectId.isValid(id))) {
        return NextResponse.json({ success: false, error: 'Invalid test case id' }, { status: 400 })
      }
      const inProject = await TestCase.countDocuments({ _id: { $in: ids }, project: testPlan.project })
      if (inProject !== ids.length) {
        return NextResponse.json(
          { success: false, error: "Test cases must belong to the test plan's project" },
          { status: 400 }
        )
      }
      testPlan.testCases = ids
    }
    testPlan.tags = tags || testPlan.tags
    testPlan.customFields = customFields || testPlan.customFields

    await testPlan.save()
    await testPlan.populate('createdBy', 'firstName lastName email')
    await testPlan.populate('assignedTo', 'firstName lastName email')
    await testPlan.populate('project', 'name')
    await testPlan.populate('testCases', 'title priority category automationStatus')

    return NextResponse.json({
      success: true,
      data: testPlan
    })
  } catch (error) {
    console.error('Error updating test plan:', error)
    return NextResponse.json(
      { success: false, error: 'Failed to update test plan' },
      { status: 500 }
    )
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    await connectDB()
    const authResult = await authenticateUser()
    
    if ('error' in authResult) {
      return NextResponse.json({ success: false, error: authResult.error }, { status: authResult.status })
    }

    const testPlan = await TestPlan.findById(params.id)

    if (!testPlan) {
      return NextResponse.json({ success: false, error: 'Test plan not found' }, { status: 404 })
    }

    // Check if user has access to the project (safe ObjectId comparisons + permission check)
    const project = await Project.findById(testPlan.project)
    const userIdStr_DEL = (authResult as any)?.user?.id?.toString?.() || String((authResult as any)?.user?.id)
    const roleStr_DEL = (((authResult as any)?.user?.role ?? (authResult as any)?.role) || '').toString()
    // F21: role permission alone used to grant access to any project (and
    // any organisation); see checkTestItemAccess.
    const accessDenied_DEL = await checkTestItemAccess({ user: authResult.user, projectId: project?._id, permission: Permission.TEST_PLAN_DELETE, mode: 'write' })
    if (accessDenied_DEL) return accessDenied_DEL

    await TestPlan.findByIdAndDelete(params.id)

    return NextResponse.json({
      success: true,
      message: 'Test plan deleted successfully'
    })
  } catch (error) {
    console.error('Error deleting test plan:', error)
    return NextResponse.json(
      { success: false, error: 'Failed to delete test plan' },
      { status: 500 }
    )
  }
}
