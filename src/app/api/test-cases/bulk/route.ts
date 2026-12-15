import { NextRequest, NextResponse } from 'next/server'
import { connectDB } from '@/lib/db-config'
import { TestCase, TestSuite, Project } from '@/models'
// import { getServerSession } from 'next-auth'
import { authenticateUser } from '@/lib/auth-utils'
import { checkTestItemAccess } from '@/lib/test-management-scope'
import { Permission } from '@/lib/permissions/permission-definitions'

export async function POST(req: NextRequest) {
  try {
    await connectDB()
    const authResult = await authenticateUser()
    
    if ('error' in authResult) {
      return NextResponse.json({ success: false, error: authResult.error }, { status: authResult.status })
    }

    const { action, testCaseIds, updates } = await req.json()

    if (!action || !testCaseIds || !Array.isArray(testCaseIds)) {
      return NextResponse.json(
        { success: false, error: 'Action and testCaseIds are required' },
        { status: 400 }
      )
    }

    // Check access to every test case's project. F21: holding
    // test_case:update used to skip the check entirely, so the role alone
    // reached any project in any organisation (and the membership check
    // compared team member subdocuments to the user id, which never matched).
    const testCases = await TestCase.find({ _id: { $in: testCaseIds }, organization: authResult.user.organization })
    if (testCases.length !== new Set(testCaseIds.map(String)).size) {
      return NextResponse.json({ success: false, error: 'Access denied to one or more test cases' }, { status: 403 })
    }
    for (const projectId of Array.from(new Set(testCases.map((tc: any) => String(tc.project))))) {
      const accessDenied = await checkTestItemAccess({ user: authResult.user, projectId, permission: Permission.TEST_CASE_UPDATE, mode: 'write' })
      if (accessDenied) {
        return NextResponse.json({ success: false, error: 'Access denied to one or more test cases' }, { status: 403 })
      }
    }

    let result

    switch (action) {
      case 'update':
        if (!updates) {
          return NextResponse.json(
            { success: false, error: 'Updates are required for update action' },
            { status: 400 }
          )
        }

        // Validate test suite if being updated
        if (updates.testSuite) {
          const testSuite = await TestSuite.findById(updates.testSuite)
          if (!testSuite) {
            return NextResponse.json(
              { success: false, error: 'Invalid test suite' },
              { status: 400 }
            )
          }
        }

        result = await TestCase.updateMany(
          { _id: { $in: testCaseIds } },
          { $set: updates }
        )
        break

      case 'delete':
        result = await TestCase.deleteMany({ _id: { $in: testCaseIds } })
        break

      case 'activate':
        result = await TestCase.updateMany(
          { _id: { $in: testCaseIds } },
          { $set: { isActive: true } }
        )
        break

      case 'deactivate':
        result = await TestCase.updateMany(
          { _id: { $in: testCaseIds } },
          { $set: { isActive: false } }
        )
        break

      default:
        return NextResponse.json(
          { success: false, error: 'Invalid action' },
          { status: 400 }
        )
    }

    return NextResponse.json({
      success: true,
      data: result,
      message: `Bulk ${action} completed successfully`
    })
  } catch (error) {
    console.error('Error performing bulk operation:', error)
    return NextResponse.json(
      { success: false, error: 'Failed to perform bulk operation' },
      { status: 500 }
    )
  }
}
