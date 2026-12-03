import { NextRequest, NextResponse } from 'next/server'
import { connectDB } from '@/lib/db-config'
import { ProjectTemplate } from '@/models/ProjectTemplate'
import '@/models/User' // Ensure User model is registered for populate('createdBy')
import { authenticateUser } from '@/lib/auth-utils'
import { escapeRegex } from '@/lib/text/escape-regex'
import { hasPermission } from '@/lib/permissions/permission-utils'
import { Permission } from '@/lib/permissions/permission-definitions'

/**
 * F12: these routes only checked sign-in and trusted the organizationId sent
 * by the client, so anyone could list another organisation's private
 * templates or create templates inside it. The organisation now always comes
 * from the session; a different organizationId is refused.
 */
function callerOrganization(user: { organization: string }, requested: unknown): string | null {
  if (requested && String(requested) !== String(user.organization)) return null
  return String(user.organization)
}

export async function GET(req: NextRequest) {
  try {
    const authResult = await authenticateUser()
    if ('error' in authResult) {
      return NextResponse.json({ error: authResult.error }, { status: authResult.status })
    }

    const { searchParams } = new URL(req.url)
    const organizationId = callerOrganization(authResult.user, searchParams.get('organizationId'))
    const category = searchParams.get('category')
    const isPublic = searchParams.get('isPublic')
    const search = searchParams.get('search')
    // Used as a regex below: escaped so the text is matched literally.
    const searchPattern = escapeRegex(search || '')

    if (!organizationId) {
      return NextResponse.json({ error: 'Insufficient permissions' }, { status: 403 })
    }

    await connectDB()

    const query: any = {
      $or: [
        { organization: organizationId },
        { isPublic: true }
      ]
    }

    if (category) {
      query.category = category
    }

    if (isPublic !== null) {
      query.isPublic = isPublic === 'true'
    }

    if (search) {
      // Added with $and: assigning query.$or here used to replace the
      // organisation condition above, so a search returned matching templates
      // from every organisation.
      query.$and = [{
        $or: [
          { name: { $regex: searchPattern, $options: 'i' } },
          { description: { $regex: searchPattern, $options: 'i' } },
          { tags: { $in: [new RegExp(searchPattern, 'i')] } }
        ]
      }]
    }

    const templates = await ProjectTemplate.find(query)
      .populate('createdBy', 'name email')
      .sort({ usageCount: -1, createdAt: -1 })

    return NextResponse.json(templates)
  } catch (error) {
    console.error('Get project templates error:', error)
    return NextResponse.json({ error: 'Failed to get templates' }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  try {
    const authResult = await authenticateUser()
    if ('error' in authResult) {
      return NextResponse.json({ error: authResult.error }, { status: authResult.status })
    }

    if (!(await hasPermission(authResult.user.id, Permission.PROJECT_CREATE))) {
      return NextResponse.json({ error: 'Insufficient permissions' }, { status: 403 })
    }

    const body = await req.json()
    const { name, description, isPublic, category, tags, template } = body

    const organizationId = callerOrganization(authResult.user, body.organizationId)
    if (!organizationId) {
      return NextResponse.json({ error: 'Insufficient permissions' }, { status: 403 })
    }

    if (!name || !category || !template) {
      return NextResponse.json({ error: 'Missing required fields' }, { status: 400 })
    }

    await connectDB()

    const projectTemplate = new ProjectTemplate({
      name,
      description,
      organization: organizationId,
      createdBy: authResult.user.id,
      isPublic: isPublic || false,
      category,
      tags: tags || [],
      template
    })

    await projectTemplate.save()

    return NextResponse.json(projectTemplate)
  } catch (error) {
    console.error('Create project template error:', error)
    return NextResponse.json({ error: 'Failed to create template' }, { status: 500 })
  }
}
