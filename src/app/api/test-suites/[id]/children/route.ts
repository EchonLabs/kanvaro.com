import { NextRequest, NextResponse } from 'next/server'
import { connectDB } from '@/lib/db-config'
import { TestSuite, Project } from '@/models'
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

    const testSuite = await TestSuite.findById(params.id)

    if (!testSuite) {
      return NextResponse.json({ success: false, error: 'Test suite not found' }, { status: 404 })
    }

    // Check if user has access to the project
    const project = await Project.findById(testSuite.project)
    const userIdStr = authResult.user.id?.toString?.() || String(authResult.user.id)
    const roleStr = (authResult.user.role || '').toString()
    // F21: role permission alone used to grant access to any project (and
    // any organisation); see checkTestItemAccess.
    const accessDenied = await checkTestItemAccess({ user: authResult.user, projectId: project?._id, permission: Permission.TEST_SUITE_READ, mode: 'read' })
    if (accessDenied) return accessDenied

    const childSuites = await TestSuite.find({ parentSuite: params.id })
      .populate('createdBy', 'firstName lastName email')
      .sort({ order: 1, createdAt: 1 })

    return NextResponse.json({
      success: true,
      data: childSuites
    })
  } catch (error) {
    console.error('Error fetching child test suites:', error)
    return NextResponse.json(
      { success: false, error: 'Failed to fetch child test suites' },
      { status: 500 }
    )
  }
}
