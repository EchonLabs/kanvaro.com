/**
 * Shared plumbing for stand-up route handlers.
 *
 * Exists so that the module's endpoints cannot each invent their own auth,
 * permission and error handling. Three requirements make that non-negotiable:
 *
 * - **SEC-1** — every permission check is enforced server side on the route.
 *   Hiding a button is explicitly not sufficient.
 * - **§17.1/§17.2** — every failure returns the same `{ error: { code, message,
 *   details? } }` envelope with the catalogued status.
 * - **NFR-11** — the check happens before the handler runs, not inside it.
 */
import { NextRequest, NextResponse } from 'next/server'

import connectDB from '@/lib/db-config'
import { authenticateUser } from '@/lib/auth-utils'
import { PermissionService } from '@/lib/permissions/permission-service'
import type { Permission } from '@/lib/permissions/permission-definitions'

import { StandupError, toErrorResponse } from './errors'
import { storedSessionEstimationUnit } from './estimates'
import { STANDUP_VERSION_HEADER } from './version-header'

export interface StandupRouteContext {
  userId: string
  organizationId: string
  projectId?: string
  params: Record<string, string>
}

interface HandlerOptions {
  permission: Permission
  /** Route param holding the project id, when the permission is project-scoped. */
  projectIdParam?: string
  /**
   * Query param holding the project id, for routes with no dynamic segment.
   *
   * `/api/standup/health` is the case: it is one endpoint serving notices for
   * the whole module, and the caller narrows it with `?projectId=`. Without
   * this the check would fall back to the org-scoped one, which only a role
   * holding the permission organisation-wide can pass — so a team member, whose
   * stand-up permissions come from project membership, would be refused the
   * degradation banner on a project they are actually on.
   */
  projectIdQuery?: string
}

type Handler = (
  request: NextRequest,
  context: StandupRouteContext
) => Promise<NextResponse> | NextResponse

/**
 * Whether a path segment could name a record at all.
 *
 * `findById` casts, and a string that cannot be an ObjectId makes it *throw*
 * rather than return nothing — a 500 for what is only ever a stale link or a
 * typo'd client request. Every id-keyed helper below checks this first and
 * answers its own `missing` response instead.
 *
 * Deliberately not `mongoose.Types.ObjectId.isValid`, which accepts any
 * 12-character string (`'twelveChars!'`) and casts it from its bytes — so that
 * check would wave through an id that silently addresses a different record.
 * Only the 24-character hex form a real id is ever serialised as passes here.
 */
const OBJECT_ID = /^[0-9a-f]{24}$/i

export function isAddressableId(value: unknown): value is string {
  return typeof value === 'string' && OBJECT_ID.test(value)
}

/**
 * Wraps a route handler with connection setup, authentication, a server-side
 * permission check and catalogue-aware error mapping.
 */
export function withStandupPermission(options: HandlerOptions, handler: Handler) {
  return async (request: NextRequest, routeContext?: { params?: Record<string, string> }) => {
    try {
      await connectDB()

      const authResult = await authenticateUser()
      if ('error' in authResult) {
        return NextResponse.json({ error: authResult.error }, { status: authResult.status })
      }

      const params = routeContext?.params ?? {}
      const projectId = options.projectIdParam
        ? params[options.projectIdParam]
        : options.projectIdQuery
          ? (request.nextUrl.searchParams.get(options.projectIdQuery) ?? undefined)
          : undefined

      // A project id that cannot name a project is refused here rather than
      // cast against `Project` inside `PermissionService` (a 500). It must not
      // fall through to the org-wide check either: that check passes only for a
      // role holding the permission organisation-wide, so a typo'd id would
      // quietly answer a broader question than the caller asked.
      if (projectId !== undefined && !isAddressableId(projectId)) {
        throw new StandupError('VALIDATION_FAILED', 'That is not a project id.', { projectId })
      }

      const allowed = await PermissionService.hasPermission(
        authResult.user.id,
        options.permission,
        projectId
      )

      if (!allowed) {
        return NextResponse.json(
          { error: { code: 'FORBIDDEN', message: 'You do not have permission to do that.' } },
          { status: 403 }
        )
      }

      if (projectId) {
        await PermissionService.requireProjectAccess(authResult.user.id, projectId)
      }

      return await handler(request, {
        userId: authResult.user.id,
        organizationId: authResult.user.organization,
        projectId,
        params
      })
    } catch (error) {
      // StandupErrors carry their own catalogue code and status; anything else
      // collapses to a generic 500 without leaking internals to the client.
      const { status, body } = toErrorResponse(error)
      if (status === 500) {
        console.error('Stand-up route error:', error)
      }
      return NextResponse.json(body, { status })
    }
  }
}

/**
 * Like {@link withStandupPermission}, but for routes keyed by **sprint** id.
 *
 * The planning endpoints live under `/api/sprints/:sprintId/...`, so there is no
 * project id in the path. Falling back to an org-scoped permission check would
 * let a user act on a sprint in a project they cannot see — so the sprint is
 * loaded first and its project drives the check. SEC-1 is about the check being
 * real, not merely present.
 */
export function withSprintPermission(
  options: { permission: Permission; sprintIdParam?: string },
  handler: (
    request: NextRequest,
    context: StandupRouteContext & { sprintId: string; sprint: any }
  ) => Promise<NextResponse> | NextResponse
) {
  return async (request: NextRequest, routeContext?: { params?: Record<string, string> }) => {
    try {
      await connectDB()

      const authResult = await authenticateUser()
      if ('error' in authResult) {
        return NextResponse.json({ error: authResult.error }, { status: authResult.status })
      }

      const params = routeContext?.params ?? {}
      const sprintId = params[options.sprintIdParam ?? 'id']

      const absent = NextResponse.json(
        { error: { code: 'NOT_FOUND', message: 'That sprint no longer exists.' } },
        { status: 404 }
      )

      if (!isAddressableId(sprintId)) return absent

      const { Sprint } = await import('@/models/Sprint')
      const sprint = await Sprint.findById(sprintId).lean()

      if (!sprint) return absent

      // Org isolation before anything else: a sprint in another organisation
      // must look absent, not forbidden.
      if ((sprint as any).organization?.toString() !== authResult.user.organization?.toString()) {
        return NextResponse.json(
          { error: { code: 'NOT_FOUND', message: 'That sprint no longer exists.' } },
          { status: 404 }
        )
      }

      const projectId = (sprint as any).project?.toString()

      const allowed = await PermissionService.hasPermission(
        authResult.user.id,
        options.permission,
        projectId
      )

      if (!allowed) {
        return NextResponse.json(
          { error: { code: 'FORBIDDEN', message: 'You do not have permission to do that.' } },
          { status: 403 }
        )
      }

      return await handler(request, {
        userId: authResult.user.id,
        organizationId: authResult.user.organization,
        projectId,
        params,
        sprintId,
        sprint
      })
    } catch (error) {
      const { status, body } = toErrorResponse(error)
      if (status === 500) console.error('Stand-up sprint route error:', error)
      return NextResponse.json(body, { status })
    }
  }
}

/**
 * Stand-up-only fallback for a project member `PermissionService` fails to see.
 *
 * `PermissionService.getUserPermissions` still matches `Project.teamMembers`
 * as a bare array of user ids, but the schema stores `{ memberId, hourlyRate }`
 * entries — so a `team_member` added through the team list resolves to no
 * project role at all, and (holding no org-wide `standup:*` grant by design)
 * is refused every stand-up read, including their own My Stand-up screen.
 *
 * Fixing that inside `PermissionService` would change project-scoped
 * permissions app-wide, so the fallback lives here instead and is kept narrow:
 * only `standup:*` permissions, only those `PROJECT_MEMBER` is meant to hold,
 * and only for a user actually listed on the stand-up's own project.
 */
async function isProjectMemberStandupGrant(
  userId: string,
  permission: Permission,
  projectId: string | undefined
): Promise<boolean> {
  if (!projectId || !String(permission).startsWith('standup:')) return false

  const { PROJECT_ROLE_PERMISSIONS, ProjectRole } = await import(
    '@/lib/permissions/permission-definitions'
  )
  const memberGrants: Permission[] = PROJECT_ROLE_PERMISSIONS[ProjectRole.PROJECT_MEMBER] ?? []
  if (!memberGrants.includes(permission)) return false

  const { Project } = await import('@/models/Project')
  try {
    const onTeam = await Project.exists({ _id: projectId, 'teamMembers.memberId': userId })
    return Boolean(onTeam)
  } catch {
    // A malformed id casts badly rather than matching nothing. This is only
    // ever the *second* opinion on an access check the primary one already
    // refused, so it fails closed: a broken lookup denies, it does not 500.
    return false
  }
}

/**
 * Like {@link withSprintPermission}, but keyed by **stand-up** id.
 *
 * `/api/standups/:id` carries neither a project nor a sprint id, so the
 * stand-up is loaded first and its project drives the permission check. Falling
 * back to an org-scoped check here would let anyone in the organisation read a
 * stand-up for a project they cannot see — and a stand-up snapshot names every
 * member's capacity, which NFR-13 treats as private.
 */
export function withStandupIdPermission(
  options: { permission: Permission; standupIdParam?: string },
  handler: (
    request: NextRequest,
    context: StandupRouteContext & { standupId: string; standup: any }
  ) => Promise<NextResponse> | NextResponse
) {
  return async (request: NextRequest, routeContext?: { params?: Record<string, string> }) => {
    try {
      await connectDB()

      const authResult = await authenticateUser()
      if ('error' in authResult) {
        return NextResponse.json({ error: authResult.error }, { status: authResult.status })
      }

      const params = routeContext?.params ?? {}
      const standupId = params[options.standupIdParam ?? 'id']

      const missing = NextResponse.json(
        { error: { code: 'NOT_FOUND', message: 'That stand-up no longer exists.' } },
        { status: 404 }
      )

      if (!isAddressableId(standupId)) return missing

      const { Standup } = await import('@/models/Standup')
      const standup = await Standup.findById(standupId).lean()

      if (!standup) return missing

      // Org isolation before anything else: another organisation's stand-up
      // must look absent, not forbidden.
      if (
        (standup as any).organization?.toString() !== authResult.user.organization?.toString()
      ) {
        return missing
      }

      const projectId = (standup as any).project?.toString()

      const allowed =
        (await PermissionService.hasPermission(
          authResult.user.id,
          options.permission,
          projectId
        )) ||
        (await isProjectMemberStandupGrant(authResult.user.id, options.permission, projectId))

      if (!allowed) {
        return NextResponse.json(
          { error: { code: 'FORBIDDEN', message: 'You do not have permission to do that.' } },
          { status: 403 }
        )
      }

      return await handler(request, {
        userId: authResult.user.id,
        organizationId: authResult.user.organization,
        projectId,
        params,
        standupId,
        standup
      })
    } catch (error) {
      const { status, body } = toErrorResponse(error)
      if (status === 500) console.error('Stand-up route error:', error)
      return NextResponse.json(body, { status })
    }
  }
}


/**
 * Like {@link withSprintPermission}, but keyed by **poker session** id.
 *
 * Same reasoning: `/api/poker-sessions/:id/...` carries no project id, so the
 * session is loaded and its project drives the permission check. Without this a
 * participant in one project could vote in another project's session.
 */
export function withPokerPermission(
  options: { permission: Permission; sessionIdParam?: string },
  handler: (
    request: NextRequest,
    context: StandupRouteContext & { pokerSession: any }
  ) => Promise<NextResponse> | NextResponse
) {
  return async (request: NextRequest, routeContext?: { params?: Record<string, string> }) => {
    try {
      await connectDB()

      const authResult = await authenticateUser()
      if ('error' in authResult) {
        return NextResponse.json({ error: authResult.error }, { status: authResult.status })
      }

      const params = routeContext?.params ?? {}
      const sessionId = params[options.sessionIdParam ?? 'id']

      const missing = NextResponse.json(
        { error: { code: 'NOT_FOUND', message: 'That poker session no longer exists.' } },
        { status: 404 }
      )

      if (!isAddressableId(sessionId)) return missing

      const { PokerSession } = await import('@/models/PokerSession')
      const pokerSession = await PokerSession.findById(sessionId)

      if (!pokerSession) return missing

      // A session saved before `estimationUnit` existed has none stored; it
      // meant story points (or hours, on the hours deck). Fill that in for the
      // handlers, without marking it modified, so a read never writes and a
      // later save does not persist it as a side effect.
      if (!pokerSession.estimationUnit) {
        pokerSession.estimationUnit = storedSessionEstimationUnit(pokerSession)
        pokerSession.unmarkModified('estimationUnit')
      }
      if (pokerSession.organization?.toString() !== authResult.user.organization?.toString()) return missing

      const projectId = pokerSession.project?.toString()

      const allowed = await PermissionService.hasPermission(
        authResult.user.id,
        options.permission,
        projectId
      )

      if (!allowed) {
        return NextResponse.json(
          { error: { code: 'FORBIDDEN', message: 'You do not have permission to do that.' } },
          { status: 403 }
        )
      }

      return await handler(request, {
        userId: authResult.user.id,
        organizationId: authResult.user.organization,
        projectId,
        params,
        pokerSession
      })
    } catch (error) {
      const { status, body } = toErrorResponse(error)
      if (status === 500) console.error('Poker route error:', error)
      return NextResponse.json(body, { status })
    }
  }
}

/**
 * Like {@link withStandupIdPermission}, but keyed by **carry-forward item**
 * id (CFW-4, CFW-7). `/api/carry-forward/:itemId/...` carries neither a
 * project nor a standup id, so the item is loaded first — it denormalises its
 * own `project` and `organization` (§13.4), the same reasoning
 * `AllocationVariance` and `EstimateDebtLedger` rows use — and that drives
 * both the org-isolation check and the permission check.
 */
export function withCarryForwardItemPermission(
  options: { permission: Permission; itemIdParam?: string },
  handler: (
    request: NextRequest,
    context: StandupRouteContext & { itemId: string; item: any }
  ) => Promise<NextResponse> | NextResponse
) {
  return async (request: NextRequest, routeContext?: { params?: Record<string, string> }) => {
    try {
      await connectDB()

      const authResult = await authenticateUser()
      if ('error' in authResult) {
        return NextResponse.json({ error: authResult.error }, { status: authResult.status })
      }

      const params = routeContext?.params ?? {}
      const itemId = params[options.itemIdParam ?? 'itemId']

      const missing = NextResponse.json(
        { error: { code: 'NOT_FOUND', message: 'That carry-forward item no longer exists.' } },
        { status: 404 }
      )

      if (!isAddressableId(itemId)) return missing

      const { CarryForwardItem } = await import('@/models/CarryForwardItem')
      const item = await CarryForwardItem.findById(itemId).lean()

      if (!item) return missing

      if ((item as any).organization?.toString() !== authResult.user.organization?.toString()) {
        return missing
      }

      const projectId = (item as any).project?.toString()

      const allowed = await PermissionService.hasPermission(
        authResult.user.id,
        options.permission,
        projectId
      )

      if (!allowed) {
        return NextResponse.json(
          { error: { code: 'FORBIDDEN', message: 'You do not have permission to do that.' } },
          { status: 403 }
        )
      }

      return await handler(request, {
        userId: authResult.user.id,
        organizationId: authResult.user.organization,
        projectId,
        params,
        itemId,
        item
      })
    } catch (error) {
      const { status, body } = toErrorResponse(error)
      if (status === 500) console.error('Carry-forward route error:', error)
      return NextResponse.json(body, { status })
    }
  }
}

/**
 * Like {@link withCarryForwardItemPermission}, but keyed by **blocker** id
 * (RUN-14..18). `/api/blockers/:id` carries neither a project nor a standup
 * id, so the blocker is loaded first — it denormalises its own `project` and
 * `organization` the same way `CarryForwardItem` does — and that drives both
 * the org-isolation check and the permission check.
 */
export function withBlockerPermission(
  options: { permission: Permission; blockerIdParam?: string },
  handler: (
    request: NextRequest,
    context: StandupRouteContext & { blockerId: string; blocker: any }
  ) => Promise<NextResponse> | NextResponse
) {
  return async (request: NextRequest, routeContext?: { params?: Record<string, string> }) => {
    try {
      await connectDB()

      const authResult = await authenticateUser()
      if ('error' in authResult) {
        return NextResponse.json({ error: authResult.error }, { status: authResult.status })
      }

      const params = routeContext?.params ?? {}
      const blockerId = params[options.blockerIdParam ?? 'id']

      const missing = NextResponse.json(
        { error: { code: 'NOT_FOUND', message: 'That blocker no longer exists.' } },
        { status: 404 }
      )

      if (!isAddressableId(blockerId)) return missing

      const { StandupBlocker } = await import('@/models/StandupBlocker')
      const blocker = await StandupBlocker.findById(blockerId).lean()

      if (!blocker) return missing

      if ((blocker as any).organization?.toString() !== authResult.user.organization?.toString()) {
        return missing
      }

      const projectId = (blocker as any).project?.toString()

      const allowed = await PermissionService.hasPermission(
        authResult.user.id,
        options.permission,
        projectId
      )

      if (!allowed) {
        return NextResponse.json(
          { error: { code: 'FORBIDDEN', message: 'You do not have permission to do that.' } },
          { status: 403 }
        )
      }

      return await handler(request, {
        userId: authResult.user.id,
        organizationId: authResult.user.organization,
        projectId,
        params,
        blockerId,
        blocker
      })
    } catch (error) {
      const { status, body } = toErrorResponse(error)
      if (status === 500) console.error('Blocker route error:', error)
      return NextResponse.json(body, { status })
    }
  }
}

export { STANDUP_VERSION_HEADER }

/**
 * Reads and validates the caller's stand-up version.
 *
 * A missing or unparseable header is rejected rather than defaulted. Defaulting
 * to zero would let any client that has never read the stand-up win a race
 * against one that has, which inverts the guarantee RUN-23 exists to give.
 */
export function requireStandupVersion(request: NextRequest): number {
  const raw = request.headers.get(STANDUP_VERSION_HEADER)

  if (raw === null || raw.trim() === '') {
    throw new StandupError(
      'VALIDATION_FAILED',
      'This request is missing the stand-up version it was based on.',
      { header: STANDUP_VERSION_HEADER }
    )
  }

  const parsed = Number(raw)
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new StandupError(
      'VALIDATION_FAILED',
      'The stand-up version must be a whole number.',
      { header: STANDUP_VERSION_HEADER, received: raw }
    )
  }

  return parsed
}

/** Success envelope, matching the shape the rest of the app returns. */
export function ok<T>(data: T, init?: ResponseInit) {
  return NextResponse.json({ success: true, data }, init)
}

/** Parses a JSON body, returning `{}` rather than throwing on an empty body. */
export async function readJson<T>(request: NextRequest): Promise<Partial<T>> {
  try {
    return (await request.json()) as Partial<T>
  } catch {
    return {}
  }
}
