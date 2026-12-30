/**
 * Lets a page with unsaved work hold navigation that happens in code, such as
 * the sidebar calling router.push. Links are handled by useLeaveGuard itself.
 */
type Guard = (proceed: () => void) => void

let guard: Guard | null = null

export function setLeaveGuard(next: Guard) {
  guard = next
  return () => {
    if (guard === next) guard = null
  }
}

export function requestLeave(proceed: () => void) {
  if (guard) guard(proceed)
  else proceed()
}
