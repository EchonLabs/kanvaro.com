import { NextRequest, NextResponse } from 'next/server'
import connectDB from '@/lib/db-config'
import { Organization } from '@/models/Organization'
import { authenticateUser } from '@/lib/auth-utils'
import { writeFile } from 'fs/promises'
import { join } from 'path'
import { ensureDirectoryExists, getUploadDirectory, getUploadUrl } from '@/lib/file-utils'
import { toPublicOrganization } from '@/lib/organization/public-profile'

// Admins and super admins only. Not a permission check: HR also holds
// organization:update, and this page has always been admin-only.
const ORGANIZATION_SETTINGS_ROLES = ['admin', 'super_admin']

export async function GET(request: NextRequest) {
  try {
    await connectDB()

    const authResult = await authenticateUser()
    if ('error' in authResult) {
      return NextResponse.json(
        { error: authResult.error },
        { status: authResult.status }
      )
    }

    const { user } = authResult
    const organizationId = user.organization

    // F32: this returned the whole organisation record, secrets included, to
    // anyone signed in. The settings page using it is admin-only, like PUT.
    if (!ORGANIZATION_SETTINGS_ROLES.includes(user.role)) {
      return NextResponse.json(
        { error: 'Insufficient permissions' },
        { status: 403 }
      )
    }

    const organization = await Organization.findById(organizationId)
    if (!organization) {
      return NextResponse.json(
        { error: 'Organization not found' },
        { status: 404 }
      )
    }

    // Never the whole document: it holds email, database and holiday API secrets.
    const responseData = toPublicOrganization(organization)

    return NextResponse.json({
      success: true,
      data: responseData
    })

  } catch (error) {
    console.error('Get organization error:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}

export async function PUT(request: NextRequest) {
  try {
    await connectDB()

    const authResult = await authenticateUser()
    if ('error' in authResult) {
      return NextResponse.json(
        { error: authResult.error },
        { status: authResult.status }
      )
    }

    const { user } = authResult
    const organizationId = user.organization

    // Check if user has permission to update organization
    if (!ORGANIZATION_SETTINGS_ROLES.includes(user.role)) {
      return NextResponse.json(
        { error: 'Insufficient permissions' },
        { status: 403 }
      )
    }

    const formData = await request.formData()
    
    // F33: only fields that were sent. Every field not in the form used to be
    // saved as null.
    const updateData: any = {}
    for (const field of ['name', 'domain', 'timezone', 'currency', 'language', 'industry', 'size', 'logoMode']) {
      const value = formData.get(field)
      if (typeof value === 'string') updateData[field] = value
    }
    // findByIdAndUpdate skips the schema enum check.
    if (updateData.logoMode !== undefined && !['single', 'dual', 'both', 'light', 'dark'].includes(updateData.logoMode)) {
      return NextResponse.json({ error: 'Unknown logo mode' }, { status: 400 })
    }

    // Handle logo uploads
    const logoFile = formData.get('logo') as File
    const darkLogoFile = formData.get('darkLogo') as File

    if (logoFile && logoFile.size > 0) {
      const logoUrl = await saveLogoFile(logoFile, organizationId, 'light')
      updateData.logo = logoUrl
    }

    if (darkLogoFile && darkLogoFile.size > 0) {
      const darkLogoUrl = await saveLogoFile(darkLogoFile, organizationId, 'dark')
      updateData.darkLogo = darkLogoUrl
    }

    const organization = await Organization.findByIdAndUpdate(
      organizationId,
      updateData,
      { new: true }
    )

    if (!organization) {
      return NextResponse.json(
        { error: 'Organization not found' },
        { status: 404 }
      )
    }

    // Never the whole document: it holds email, database and holiday API secrets.
    const responseData = toPublicOrganization(organization)

    return NextResponse.json({
      success: true,
      message: 'Organization updated successfully',
      data: responseData
    })

  } catch (error) {
    console.error('Update organization error:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}

async function saveLogoFile(file: File, organizationId: string, type: 'light' | 'dark'): Promise<string> {
  const bytes = await file.arrayBuffer()
  const buffer = Buffer.from(bytes)
  
  // Ensure uploads directory exists with proper permissions
  const uploadsDir = getUploadDirectory('logos')
  await ensureDirectoryExists(uploadsDir)
  
  // Generate unique filename
  const timestamp = Date.now()
  const extension = file.name.split('.').pop()
  const filename = `${organizationId}-${type}-${timestamp}.${extension}`
  const filepath = join(uploadsDir, filename)
  
  // Save file
  await writeFile(filepath, buffer)
  
  // Return public URL (uses API route if files are stored outside public directory)
  return getUploadUrl('logos', filename)
}
