import { NextRequest, NextResponse } from 'next/server'
import mongoose from 'mongoose'
import connectDB from '@/lib/db-config'
import '@/models/registry'
import { Lesson } from '@/models/Lesson'
import { Project } from '@/models/Project'
import { authenticateUser } from '@/lib/auth-utils'
import { PermissionService } from '@/lib/permissions/permission-service'
import { Permission } from '@/lib/permissions/permission-definitions'

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0

export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    await connectDB()
    const authResult = await authenticateUser()
    if ('error' in authResult) {
      return NextResponse.json({ error: authResult.error }, { status: authResult.status })
    }

    const { id } = params
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return NextResponse.json({ error: 'Invalid lesson ID' }, { status: 400 })
    }
    const existing = await Lesson.findOne({
      _id: id,
      organization: authResult.user.organization
    })
      .select('project')
      .lean() as { project?: unknown } | null

    if (!existing) {
      return NextResponse.json({ error: 'Lesson not found' }, { status: 404 })
    }

    const canManage = await PermissionService.hasPermission(
      authResult.user.id,
      Permission.PROJECT_UPDATE,
      String(existing.project)
    )
    if (!canManage) {
      return NextResponse.json(
        { error: 'Only project managers and admins can edit lessons' },
        { status: 403 }
      )
    }

    const project = await Project.findOne({
      _id: existing.project,
      organization: authResult.user.organization,
      is_deleted: { $ne: true }
    })
      .select('_id settings.taskCategories')
      .lean() as {
      _id: unknown
      settings?: { taskCategories?: Array<{ key?: string }> }
    } | null
    if (!project) {
      return NextResponse.json({ error: 'Project not found' }, { status: 404 })
    }

    const body = await req.json().catch(() => null)
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })
    }
    const { category, impactLevel, context, rootCause, actionRecommendation } = body

    for (const field of ['category', 'context', 'actionRecommendation'] as const) {
      if (body[field] !== undefined && !isNonEmptyString(body[field])) {
        return NextResponse.json({ error: `${field} must be a non-empty string` }, { status: 400 })
      }
    }

    if (rootCause != null && typeof rootCause !== 'string') {
      return NextResponse.json({ error: 'rootCause must be a string' }, { status: 400 })
    }

    if (category !== undefined) {
      const taskCategories = project.settings?.taskCategories || []
      if (taskCategories.length > 0 && !taskCategories.some((c) => c.key === category.trim())) {
        return NextResponse.json({ error: 'Select a valid task category for this project' }, { status: 400 })
      }
    }

    const updateData: any = {
      modifiedBy: authResult.user.id
    }
    if (category !== undefined) updateData.category = category
    if (impactLevel !== undefined) updateData.impactLevel = impactLevel
    if (context !== undefined) updateData.context = context
    if (rootCause !== undefined) updateData.rootCause = rootCause
    if (actionRecommendation !== undefined) updateData.actionRecommendation = actionRecommendation

    const updated = await Lesson.findOneAndUpdate(
      { _id: id, organization: authResult.user.organization },
      { $set: updateData },
      { new: true, runValidators: true }
    )
      .populate('modifiedBy', 'firstName lastName email avatar role')
      .lean()

    if (!updated) {
      return NextResponse.json({ error: 'Lesson not found' }, { status: 404 })
    }

    return NextResponse.json({ lesson: updated })
  } catch (error) {
    if (error instanceof mongoose.Error.ValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 })
    }
    console.error('Error updating lesson:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    await connectDB()
    const authResult = await authenticateUser()
    if ('error' in authResult) {
      return NextResponse.json({ error: authResult.error }, { status: authResult.status })
    }

    const { id } = params
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return NextResponse.json({ error: 'Invalid lesson ID' }, { status: 400 })
    }
    const existing = await Lesson.findOne({
      _id: id,
      organization: authResult.user.organization
    })
      .select('project')
      .lean() as { project?: unknown } | null

    if (!existing) {
      return NextResponse.json({ error: 'Lesson not found' }, { status: 404 })
    }

    const canManage = await PermissionService.hasPermission(
      authResult.user.id,
      Permission.PROJECT_UPDATE,
      String(existing.project)
    )
    if (!canManage) {
      return NextResponse.json(
        { error: 'Only project managers and admins can delete lessons' },
        { status: 403 }
      )
    }

    const project = await Project.findOne({
      _id: existing.project,
      organization: authResult.user.organization,
      is_deleted: { $ne: true }
    }).select('_id').lean()
    if (!project) {
      return NextResponse.json({ error: 'Project not found' }, { status: 404 })
    }

    const deleted = await Lesson.findOneAndDelete({
      _id: id,
      organization: authResult.user.organization
    })

    if (!deleted) {
      return NextResponse.json({ error: 'Lesson not found' }, { status: 404 })
    }

    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('Error deleting lesson:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
