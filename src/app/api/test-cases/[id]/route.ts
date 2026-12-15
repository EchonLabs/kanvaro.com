import { NextRequest, NextResponse } from 'next/server'
import { connectDB } from '@/lib/db-config'
import { TestCase, TestSuite, Project } from '@/models'
// import { getServerSession } from 'next-auth'
import { authenticateUser } from '@/lib/auth-utils'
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

    const testCase = await TestCase.findById(params.id)
      .populate('createdBy', 'firstName lastName email')
      .populate('testSuite', 'name')
      .populate('project', 'name')

    if (!testCase) {
      return NextResponse.json({ success: false, error: 'Test case not found' }, { status: 404 })
    }

    // Check if user has access to the project (safe ObjectId comparisons)
    const project = await Project.findById(testCase.project)
    const userIdStr_GET = authResult.user.id?.toString?.() || String(authResult.user.id)
    const roleStr_GET = (authResult.user.role || '').toString()
    // F21: role permission alone used to grant access to any project (and
    // any organisation); see checkTestItemAccess.
    const accessDenied_GET = await checkTestItemAccess({ user: authResult.user, projectId: project?._id, permission: Permission.TEST_CASE_READ, mode: 'read' })
    if (accessDenied_GET) return accessDenied_GET

    return NextResponse.json({
      success: true,
      data: testCase
    })
  } catch (error) {
    console.error('Error fetching test case:', error)
    return NextResponse.json(
      { success: false, error: 'Failed to fetch test case' },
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
      title,
      description,
      preconditions,
      steps,
      expectedResult,
      testData,
      priority,
      category,
      automationStatus,
      requirements,
      estimatedExecutionTime,
      testSuiteId,
      isActive,
      tags,
      customFields
    } = await req.json()

    const testCase = await TestCase.findById(params.id)

    if (!testCase) {
      return NextResponse.json({ success: false, error: 'Test case not found' }, { status: 404 })
    }

    // Check if user has access to the project (safe ObjectId comparisons)
    const project = await Project.findById(testCase.project)
    const userIdStr = authResult.user.id?.toString?.() || String(authResult.user.id)
    const roleStr = (authResult.user.role || '').toString()
    // F21: role permission alone used to grant access to any project (and
    // any organisation); see checkTestItemAccess.
    const accessDenied = await checkTestItemAccess({ user: authResult.user, projectId: project?._id, permission: Permission.TEST_CASE_UPDATE, mode: 'write' })
    if (accessDenied) return accessDenied

    // Check if test suite exists and belongs to the same project
    if (testSuiteId && testSuiteId !== testCase.testSuite.toString()) {
      const testSuite = await TestSuite.findById(testSuiteId)
      if (!testSuite || testSuite.project.toString() !== testCase.project.toString()) {
        return NextResponse.json(
          { success: false, error: 'Invalid test suite' },
          { status: 400 }
        )
      }
    }

    // Update test case
    testCase.title = title || testCase.title
    testCase.description = description !== undefined ? description : testCase.description
    testCase.preconditions = preconditions !== undefined ? preconditions : testCase.preconditions
    testCase.steps = steps !== undefined ? steps : testCase.steps
    testCase.expectedResult = expectedResult !== undefined ? expectedResult : testCase.expectedResult
    testCase.testData = testData !== undefined ? testData : testCase.testData
    testCase.priority = priority || testCase.priority
    testCase.category = category || testCase.category
    testCase.automationStatus = automationStatus || testCase.automationStatus
    testCase.requirements = requirements !== undefined ? requirements : testCase.requirements
    testCase.estimatedExecutionTime = estimatedExecutionTime !== undefined ? estimatedExecutionTime : testCase.estimatedExecutionTime
    testCase.testSuite = testSuiteId || testCase.testSuite
    testCase.isActive = isActive !== undefined ? isActive : testCase.isActive
    testCase.tags = tags || testCase.tags
    testCase.customFields = customFields || testCase.customFields

    await testCase.save()
    await testCase.populate('createdBy', 'firstName lastName email')
    await testCase.populate('testSuite', 'name')
    await testCase.populate('project', 'name')

    return NextResponse.json({
      success: true,
      data: testCase
    })
  } catch (error) {
    console.error('Error updating test case:', error)
    return NextResponse.json(
      { success: false, error: 'Failed to update test case' },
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

    const testCase = await TestCase.findById(params.id)

    if (!testCase) {
      return NextResponse.json({ success: false, error: 'Test case not found' }, { status: 404 })
    }

    // Check if user has access to the project (safe ObjectId comparisons)
    const project = await Project.findById(testCase.project)
    const userIdStr_DEL = authResult.user.id?.toString?.() || String(authResult.user.id)
    const roleStr_DEL = (authResult.user.role || '').toString()
    // F21: role permission alone used to grant access to any project (and
    // any organisation); see checkTestItemAccess.
    const accessDenied_DEL = await checkTestItemAccess({ user: authResult.user, projectId: project?._id, permission: Permission.TEST_CASE_DELETE, mode: 'write' })
    if (accessDenied_DEL) return accessDenied_DEL

    await TestCase.findByIdAndDelete(params.id)

    return NextResponse.json({
      success: true,
      message: 'Test case deleted successfully'
    })
  } catch (error) {
    console.error('Error deleting test case:', error)
    return NextResponse.json(
      { success: false, error: 'Failed to delete test case' },
      { status: 500 }
    )
  }
}
