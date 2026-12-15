import { NextRequest, NextResponse } from 'next/server'
import { connectDB } from '@/lib/db-config'
import { Project } from '@/models'
import { Permission } from '@/lib/permissions/permission-definitions'
import { authenticateUser } from '@/lib/auth-utils'
import { checkProjectAccess } from '@/lib/permissions/project-access'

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

    const projectId = params.id
    const project = await Project.findOne({ _id: projectId, organization: authResult.user.organization, is_deleted: { $ne: true } })

    if (!project) {
      return NextResponse.json({ success: false, error: 'Project not found' }, { status: 404 })
    }

    // Shared access rule (custom roles and the project's client included).
    const access = await checkProjectAccess({ user: authResult.user, projectId })
    if (!access.ok) return access.response

    return NextResponse.json({
      success: true,
      data: project.versions || []
    })
  } catch (error) {
    console.error('Error fetching project versions:', error)
    return NextResponse.json(
      { success: false, error: 'Failed to fetch project versions' },
      { status: 500 }
    )
  }
}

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

    const projectId = params.id
    const { name, version, description, releaseDate, isReleased } = await req.json()

    if (!name || !version) {
      return NextResponse.json(
        { success: false, error: 'Name and version are required' },
        { status: 400 }
      )
    }

    const project = await Project.findOne({ _id: projectId, organization: authResult.user.organization, is_deleted: { $ne: true } })

    if (!project) {
      return NextResponse.json({ success: false, error: 'Project not found' }, { status: 404 })
    }

    // F18: versions only checked membership, so viewers and clients could add,
    // edit and delete them (and roles with project:view_all could reach other
    // organisations: the project was loaded without an organisation filter).
    // Now needs project:update on this project.
    const access = await checkProjectAccess({ user: authResult.user, projectId, permission: Permission.PROJECT_UPDATE })
    if (!access.ok) return access.response

    // Check if version already exists
    const existingVersion = project.versions.find((v: any) => v.version === version)
    if (existingVersion) {
      return NextResponse.json(
        { success: false, error: 'Version already exists' },
        { status: 400 }
      )
    }

    const newVersion = {
      name,
      version,
      description,
      releaseDate: releaseDate ? new Date(releaseDate) : undefined,
      isReleased: isReleased || false,
      createdBy: authResult.user.id,
      createdAt: new Date()
    }

    project.versions.push(newVersion)
    await project.save()

    return NextResponse.json({
      success: true,
      data: newVersion
    })
  } catch (error) {
    console.error('Error creating project version:', error)
    return NextResponse.json(
      { success: false, error: 'Failed to create project version' },
      { status: 500 }
    )
  }
}
