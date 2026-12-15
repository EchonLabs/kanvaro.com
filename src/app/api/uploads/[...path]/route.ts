import { NextRequest, NextResponse } from 'next/server'
import { readFile } from 'fs/promises'
import { join } from 'path'
import { existsSync } from 'fs'
import { getUploadDirectory } from '@/lib/file-utils'
import {
  checkUploadAccess,
  isOrgScopedUploadPath,
  resolveInsideDir,
  uploadCacheControl,
} from '@/lib/uploads/upload-access'

/**
 * API route to serve uploaded files when they're stored outside the public directory
 * This is necessary for containerized environments where /app/public may not be writable
 * 
 * Usage: /api/uploads/{type}/{filename}
 * Example: /api/uploads/logos/my-logo.png
 */
export async function GET(
  request: NextRequest,
  { params }: { params: { path: string[] } }
) {
  try {
    const download = request.nextUrl.searchParams.get('download') === '1'
    const requestedFilename = request.nextUrl.searchParams.get('filename')

    // Extract type and filename from path
    // path = ['logos', 'filename.png'] or ['avatars', 'filename.jpg']
    // or org-scoped: ['{orgId}', '{entityType}', '{entityId}', '{filename}']
    if (params.path.length < 2) {
      return NextResponse.json(
        { error: 'Invalid path. Expected format: /api/uploads/{type}/{filename}' },
        { status: 400 }
      )
    }

    const uploadsBase = process.env.UPLOADS_DIR || join(process.cwd(), 'uploads')

    // Detect org-scoped paths: first segment is a 24-hex MongoDB ObjectId
    const isOrgScoped = isOrgScopedUploadPath(params.path)

    let filePath: string | null

    if (isOrgScoped) {
      // /api/uploads/{orgId}/{entityType}/{entityId}/{filename}
      const entityType = params.path[1]
      const allowedEntityTypes = ['projects', 'epics', 'sprints', 'stories', 'tasks', 'organizations']
      if (!allowedEntityTypes.includes(entityType)) {
        return NextResponse.json({ error: 'Invalid entity type' }, { status: 400 })
      }
      filePath = resolveInsideDir(uploadsBase, ...params.path)
    } else {
      const [type, ...filenameParts] = params.path

      // Validate type (only allow known upload types)
      const allowedTypes = ['logos', 'avatars', 'attachments', 'documents', 'task']
      if (!allowedTypes.includes(type)) {
        return NextResponse.json(
          { error: 'Invalid upload type' },
          { status: 400 }
        )
      }

      // Get the file path using the same logic as file uploads
      filePath = resolveInsideDir(getUploadDirectory(type), ...filenameParts)
    }

    if (!filePath) {
      return NextResponse.json({ error: 'Invalid path' }, { status: 400 })
    }

    // Only logos are public; everything else needs a sign-in (and the caller's org)
    const denied = await checkUploadAccess(params.path)
    if (denied) return denied

    // Check if file exists
    if (!existsSync(filePath)) {
      return NextResponse.json(
        { error: 'File not found' },
        { status: 404 }
      )
    }

    // Read file
    const fileBuffer = await readFile(filePath)

    // Determine content type based on file extension
    const extension = filePath.split('.').pop()?.toLowerCase()
    const contentTypeMap: Record<string, string> = {
      'jpg': 'image/jpeg',
      'jpeg': 'image/jpeg',
      'png': 'image/png',
      'gif': 'image/gif',
      'webp': 'image/webp',
      'svg': 'image/svg+xml',
      'pdf': 'application/pdf',
      'txt': 'text/plain',
      'csv': 'text/csv',
      'md': 'text/markdown',
      'doc': 'application/msword',
      'docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'xls': 'application/vnd.ms-excel',
      'xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'ppt': 'application/vnd.ms-powerpoint',
      'pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      'zip': 'application/zip',
      'rar': 'application/x-rar-compressed',
      '7z': 'application/x-7z-compressed'
    }

    const contentType = contentTypeMap[extension || ''] || 'application/octet-stream'

    // Convert Buffer to Uint8Array for proper TypeScript compatibility
    // This ensures the buffer is compatible with NextResponse's BodyInit type
    const uint8Array = new Uint8Array(fileBuffer)

    // Best-effort filename for download prompt
    const fallbackFilename = filePath.split(/[\\/]/).pop() || 'download'
    const safeRequestedFilename = (requestedFilename || '')
      .replace(/[\r\n"\\]/g, '')
      .trim()
      .slice(0, 180)
    const safeFilename = safeRequestedFilename || fallbackFilename

    const contentDisposition = `${download ? 'attachment' : 'inline'}; filename="${safeFilename}"`

    return new NextResponse(uint8Array, {
      headers: {
        'Content-Type': contentType,
        'Content-Disposition': contentDisposition,
        'Cache-Control': uploadCacheControl(params.path),
        'X-Content-Type-Options': 'nosniff'
      },
    })
  } catch (error) {
    console.error('Error serving uploaded file:', error)
    return NextResponse.json(
      { error: 'Failed to serve file' },
      { status: 500 }
    )
  }
}

