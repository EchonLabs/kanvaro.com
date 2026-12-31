import { NextRequest, NextResponse } from 'next/server'
import { connectDB } from '@/lib/db-config'
import { TestExecution, TestCase, Task, Project, User } from '@/models'
import { Counter } from '@/models/Counter'
import mongoose from 'mongoose'
// import { getServerSession } from 'next-auth'
import { authenticateUser } from '@/lib/auth-utils'
import { hasTestPermission } from '@/lib/permissions/test-permission-helper'
import { checkTestItemAccess } from '@/lib/test-management-scope'
import { Permission } from '@/lib/permissions/permission-definitions'

export async function POST(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    await connectDB()
    const authResult = await authenticateUser()
    
    if ('error' in authResult) {
      return NextResponse.json({ success: false, error: authResult.error }, { status: authResult.status })
    }

    const { title, description, priority, assignedTo, foundInVersion } = await req.json()

    if (!title) {
      return NextResponse.json(
        { success: false, error: 'Title is required' },
        { status: 400 }
      )
    }

    const testExecution = await TestExecution.findById(params.id)
      .populate('testCase', 'title description steps expectedResult preconditions testData')
      .populate('project', 'name')

    if (!testExecution) {
      return NextResponse.json({ success: false, error: 'Test execution not found' }, { status: 404 })
    }

    // Check if user has access to the project
    const project = await Project.findById(testExecution.project)
    const userIdStr = authResult.user.id?.toString?.() || String(authResult.user.id)
    const roleStr = (authResult.user.role || '').toString()
    // F21: role permission alone used to grant access to any project (and
    // any organisation); see checkTestItemAccess.
    const accessDenied = await checkTestItemAccess({ user: authResult.user, projectId: project?._id, permission: Permission.TEST_EXECUTION_CREATE, mode: 'write' })
    if (accessDenied) return accessDenied

    // Create enhanced bug description
    const testCase = testExecution.testCase as any
    const enhancedDescription = `
${description || ''}

--- Test Case Information ---
Test Case: ${testCase.title}
Test Case ID: ${testCase._id}

--- Test Execution Details ---
Executed By: ${testExecution.executedBy}
Execution Date: ${testExecution.executedAt}
Environment: ${testExecution.environment}
Version: ${testExecution.version}

--- Test Case Details ---
Preconditions: ${testCase.preconditions || 'None'}
Steps to Reproduce:
${testCase.steps.map((step: any, index: number) => `${index + 1}. ${step.step}`).join('\n')}

Expected Result: ${testCase.expectedResult}
Actual Result: ${testExecution.actualResult}

Test Data: ${testCase.testData || 'None'}

--- Additional Information ---
Comments: ${testExecution.comments || 'None'}
Execution Time: ${testExecution.executionTime} minutes
    `.trim()

    // Create bug task
    // The assignee, if any, must be a user in the caller's organisation.
    // assignedTo is a list of { user } entries; this route passed the bare id,
    // which Mongoose cannot cast.
    let bugAssignees: Array<{ user: string }> = []
    if (assignedTo) {
      const assignee = mongoose.Types.ObjectId.isValid(String(assignedTo))
        ? await User.exists({ _id: assignedTo, organization: authResult.user.organization })
        : null
      if (!assignee) {
        return NextResponse.json({ success: false, error: 'Assignee not found' }, { status: 400 })
      }
      bugAssignees = [{ user: String(assignedTo) }]
    }

    // Bug: every call returned 500 because the task had no taskNumber or
    // displayId (both required). Number it the way POST /api/tasks does: the
    // project's task counter, giving "<projectNumber>.<n>".
    const bugProject = await Project.findOne({ _id: testExecution.project, organization: authResult.user.organization })
      .select('projectNumber')
      .lean() as any
    if (!bugProject) {
      return NextResponse.json({ success: false, error: 'Project not found' }, { status: 404 })
    }
    const taskCounter = await Counter.findOneAndUpdate(
      { scope: 'task', project: bugProject._id },
      { $inc: { seq: 1 }, $setOnInsert: { updatedAt: new Date() } },
      { new: true, upsert: true }
    )
    const taskNumber = taskCounter.seq
    const displayId = `${bugProject.projectNumber}.${taskNumber}`

    const bugTask = new Task({
      title,
      description: enhancedDescription,
      type: 'bug',
      priority: priority || testCase.priority || 'medium',
      organization: authResult.user.organization,
      project: testExecution.project,
      taskNumber,
      displayId,
      createdBy: authResult.user.id,
      assignedTo: bugAssignees,
      foundInVersion: foundInVersion || testExecution.version,
      linkedTestCase: testCase._id,
      testExecutionId: testExecution._id,
      labels: ['bug', 'test-failure']
    })

    try {
      await bugTask.save()
    } catch (saveError) {
      // Give the number back so a failed save leaves no gap (as POST /api/tasks does).
      await Counter.updateOne({ scope: 'task', project: bugProject._id, seq: taskNumber }, { $inc: { seq: -1 } })
      throw saveError
    }

    // Link the bug to the test execution
    testExecution.bugs.push(bugTask._id)
    await testExecution.save()

    await bugTask.populate('assignedTo', 'firstName lastName email')
    await bugTask.populate('createdBy', 'firstName lastName email')

    return NextResponse.json({
      success: true,
      data: bugTask,
      message: 'Bug created successfully from test execution'
    })
  } catch (error) {
    console.error('Error creating bug from test execution:', error)
    return NextResponse.json(
      { success: false, error: 'Failed to create bug from test execution' },
      { status: 500 }
    )
  }
}
