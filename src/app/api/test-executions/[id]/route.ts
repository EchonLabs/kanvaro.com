import { NextRequest, NextResponse } from 'next/server'
import { connectDB } from '@/lib/db-config'
import { TestExecution, Project } from '@/models'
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

    const testExecution = await TestExecution.findById(params.id)
      .populate('executedBy', 'firstName lastName email')
      .populate('testCase', 'title priority category')
      .populate('testPlan', 'name version')
      .populate('project', 'name')
      .populate('bugs', 'title status priority')

    if (!testExecution) {
      return NextResponse.json({ success: false, error: 'Test execution not found' }, { status: 404 })
    }

    const project = await Project.findById(testExecution.project)
    const userIdStr = (authResult as any)?.user?.id?.toString?.() || String((authResult as any)?.user?.id)
    const isExecutor = (testExecution as any)?.executedBy?.toString?.() === userIdStr
    const roleStr = (((authResult as any)?.user?.role ?? (authResult as any)?.role) || '').toString()
    // F21: role permission alone used to grant access to any project (and
    // any organisation); see checkTestItemAccess.
    const accessDenied = await checkTestItemAccess({ user: authResult.user, projectId: project?._id, permission: Permission.TEST_EXECUTION_READ, mode: 'read' })
    if (accessDenied) return accessDenied

    return NextResponse.json({ success: true, data: testExecution })
  } catch (error) {
    console.error('Error fetching test execution:', error)
    return NextResponse.json({ success: false, error: 'Failed to fetch test execution' }, { status: 500 })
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
      status,
      actualResult,
      comments,
      executionTime,
      environment,
      version,
      attachments
    } = await req.json()

    const testExecution = await TestExecution.findById(params.id)
    if (!testExecution) {
      return NextResponse.json({ success: false, error: 'Test execution not found' }, { status: 404 })
    }

    const project = await Project.findById(testExecution.project)
    const userIdStr = (authResult as any)?.user?.id?.toString?.() || String((authResult as any)?.user?.id)
    const isExecutor = (testExecution as any)?.executedBy?.toString?.() === userIdStr
    const roleStr = (((authResult as any)?.user?.role ?? (authResult as any)?.role) || '').toString()
    // F21: role permission alone used to grant access to any project (and
    // any organisation); see checkTestItemAccess.
    const accessDenied = await checkTestItemAccess({ user: authResult.user, projectId: project?._id, permission: Permission.TEST_EXECUTION_UPDATE, mode: 'write' })
    if (accessDenied) return accessDenied

    // Update fields
    if (status !== undefined) testExecution.status = status
    if (actualResult !== undefined) testExecution.actualResult = actualResult
    if (comments !== undefined) testExecution.comments = comments
    if (executionTime !== undefined) testExecution.executionTime = executionTime
    if (environment !== undefined) testExecution.environment = environment
    if (version !== undefined) testExecution.version = version
    if (attachments !== undefined) testExecution.attachments = attachments

    await testExecution.save()
    await testExecution.populate('executedBy', 'firstName lastName email')
    await testExecution.populate('testCase', 'title priority category')
    await testExecution.populate('testPlan', 'name version')
    await testExecution.populate('project', 'name')

    return NextResponse.json({ success: true, data: testExecution })
  } catch (error) {
    console.error('Error updating test execution:', error)
    return NextResponse.json({ success: false, error: 'Failed to update test execution' }, { status: 500 })
  }
}

// DELETE /api/test-executions/[id]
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

    const testExecution = await TestExecution.findById(params.id)
    if (!testExecution) {
      return NextResponse.json({ success: false, error: 'Test execution not found' }, { status: 404 })
    }

    const project = await Project.findById(testExecution.project)
    const userIdStr = (authResult as any)?.user?.id?.toString?.() || String((authResult as any)?.user?.id)
    const isExecutor = (testExecution as any)?.executedBy?.toString?.() === userIdStr
    const roleStr = (((authResult as any)?.user?.role ?? (authResult as any)?.role) || '').toString()
    // F21: role permission alone used to grant access to any project (and
    // any organisation); see checkTestItemAccess.
    const accessDenied = await checkTestItemAccess({ user: authResult.user, projectId: project?._id, permission: Permission.TEST_EXECUTION_UPDATE, mode: 'write' })
    if (accessDenied) return accessDenied

    await TestExecution.findByIdAndDelete(params.id)
    return NextResponse.json({ success: true, message: 'Test execution deleted successfully' })
  } catch (error) {
    console.error('Error deleting test execution:', error)
    return NextResponse.json({ success: false, error: 'Failed to delete test execution' }, { status: 500 })
  }
}
