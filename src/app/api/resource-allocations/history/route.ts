import { Permission } from '@/lib/permissions/permission-definitions'
import { ok, pageParams, queryParam, withRaPermission } from '@/lib/resource-allocation/route-helpers'
import { loadHistory } from '@/lib/resource-allocation/sheet-service'

export const dynamic = 'force-dynamic'

/** Applied changes for every holder; rejected requests only the caller's own unless they can approve. */
export const GET = withRaPermission({ anyOf: [Permission.RESOURCE_ALLOCATION_VIEW_HISTORY] }, async (request, ctx) => {
  const canApprove = ctx.permissions.has(Permission.RESOURCE_ALLOCATION_APPROVE)
  return ok(
    await loadHistory(ctx.organizationId, {
      q: queryParam(request, 'q'),
      ...pageParams(request),
      rejectedRequestedBy: canApprove ? undefined : ctx.userId
    })
  )
})
