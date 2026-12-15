import { NextRequest, NextResponse } from 'next/server'
import { connectDB } from '@/lib/db-config'
import { TestSuite, Project } from '@/models'
// import { getServerSession } from 'next-auth'
import { authenticateUser } from '@/lib/auth-utils'
import { checkTestItemAccess } from '@/lib/test-management-scope'
import { checkProjectAccess } from '@/lib/permissions/project-access'
import { Permission } from '@/lib/permissions/permission-definitions'
import { PermissionService } from '@/lib/permissions/permission-service'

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

    const testSuite = await TestSuite.findById(params.id)
      .populate('createdBy', 'firstName lastName email')
      .populate('parentSuite', 'name')
      .populate('project', 'name')

    if (!testSuite) {
      return NextResponse.json({ success: false, error: 'Test suite not found' }, { status: 404 })
    }

    // Check if user has access to the project (compare as strings)
    const project = await Project.findById(testSuite.project)
    const userIdStr = authResult.user.id?.toString?.() || String(authResult.user.id)
    const roleStr = (authResult.user.role || '').toString()
    // F21: role permission alone used to grant access to any project (and
    // any organisation); see checkTestItemAccess.
    const accessDenied = await checkTestItemAccess({ user: authResult.user, projectId: project?._id, permission: Permission.TEST_SUITE_READ, mode: 'read' })
    if (accessDenied) return accessDenied

    return NextResponse.json({
      success: true,
      data: testSuite
    })
  } catch (error) {
    console.error('Error fetching test suite:', error)
    return NextResponse.json(
      { success: false, error: 'Failed to fetch test suite' },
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

    const { name, description, parentSuiteId, order, isActive, tags, customFields } = await req.json()

    const testSuite = await TestSuite.findById(params.id)

    if (!testSuite) {
      return NextResponse.json({ success: false, error: 'Test suite not found' }, { status: 404 })
    }

    // Check if user has access to the project (compare as strings)
    const project = await Project.findById(testSuite.project)
    const userIdStr = authResult.user.id?.toString?.() || String(authResult.user.id)
    const roleStr = (authResult.user.role || '').toString()
    // F21: role permission alone used to grant access to any project (and
    // any organisation); see checkTestItemAccess.
    const accessDenied = await checkTestItemAccess({ user: authResult.user, projectId: project?._id, permission: Permission.TEST_SUITE_UPDATE, mode: 'write' })
    if (accessDenied) return accessDenied

    // Check if parent suite exists and belongs to the same project
    if (parentSuiteId && parentSuiteId !== testSuite.parentSuite?.toString?.()) {
      const parentSuite = await TestSuite.findById(parentSuiteId)
      if (!parentSuite || parentSuite.project?.toString?.() !== testSuite.project?.toString?.()) {
        return NextResponse.json(
          { success: false, error: 'Invalid parent suite' },
          { status: 400 }
        )
      }
    }

    // Update test suite
    testSuite.name = name || testSuite.name
    testSuite.description = description !== undefined ? description : testSuite.description
    testSuite.parentSuite = parentSuiteId || testSuite.parentSuite
    testSuite.order = order !== undefined ? order : testSuite.order
    testSuite.isActive = isActive !== undefined ? isActive : testSuite.isActive
    testSuite.tags = tags || testSuite.tags
    testSuite.customFields = customFields || testSuite.customFields

    await testSuite.save()
    await testSuite.populate('createdBy', 'firstName lastName email')
    await testSuite.populate('parentSuite', 'name')

    return NextResponse.json({
      success: true,
      data: testSuite
    })
  } catch (error) {
    console.error('Error updating test suite:', error)
    return NextResponse.json(
      { success: false, error: 'Failed to update test suite' },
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

    const testSuite = await TestSuite.findById(params.id)

    if (!testSuite) {
      return NextResponse.json({ success: false, error: 'Test suite not found' }, { status: 404 })
    }

    // Authorize deletion using the unified permission system with project context.
    // This supports both project-role permissions and role/custom-role permissions
    // while keeping organization boundaries enforced.
    const userIdStr = authResult.user.id?.toString?.() || String(authResult.user.id)
    const projectIdStr = testSuite.project?.toString?.() || String(testSuite.project)

    // F21: hasPermission is true for a global grant without looking at the
    // project (or its organisation), so this let QA engineers delete suites in
    // projects they are not on. Now also needs access to the project.
    const accessDenied = await checkProjectAccess({
      user: authResult.user,
      projectId: projectIdStr,
      permission: Permission.TEST_SUITE_DELETE
    })
    if (!accessDenied.ok) {
      return accessDenied.response.status === 404
        ? NextResponse.json({ success: false, error: 'Test suite not found' }, { status: 404 })
        : NextResponse.json(
            { success: false, error: 'Access denied. You do not have permission to delete test suites' },
            { status: 403 }
          )
    }

    // Check if test suite has child suites
    const childSuites = await TestSuite.find({ parentSuite: params.id })
    if (childSuites.length > 0) {
      return NextResponse.json(
        { success: false, error: 'Cannot delete test suite with child suites' },
        { status: 400 }
      )
    }

    await TestSuite.findByIdAndDelete(params.id)

    return NextResponse.json({
      success: true,
      message: 'Test suite deleted successfully'
    })
  } catch (error) {
    console.error('Error deleting test suite:', error)
    return NextResponse.json(
      { success: false, error: 'Failed to delete test suite' },
      { status: 500 }
    )
  }
}
