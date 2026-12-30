'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { setLeaveGuard } from '@/lib/leave-guard'

/**
 * Asks before unsaved work is lost. Covers reload and tab close (the browser's
 * own prompt), links, code that calls requestLeave, the page's Back button and
 * the browser's back button. The page renders the question itself.
 */
export function useLeaveGuard(dirty: boolean) {
  const router = useRouter()
  const [pending, setPending] = useState<(() => void) | null>(null)
  const dirtyRef = useRef(dirty)
  dirtyRef.current = dirty
  // An extra history entry for this page, so the first Back press stays here
  const sentinelRef = useRef(false)
  const leavingRef = useRef(false)

  const leave = useCallback((proceed: () => void) => {
    if (dirtyRef.current) setPending(() => proceed)
    else proceed()
  }, [])

  const back = useCallback(() => {
    leavingRef.current = true
    if (!sentinelRef.current) router.back()
    else if (window.history.length > 2) window.history.go(-2)
    else router.push('/projects')
  }, [router])

  const goBack = useCallback(() => leave(back), [leave, back])

  useEffect(() => {
    if (!dirty || sentinelRef.current) return
    window.history.pushState(window.history.state, '', window.location.href)
    sentinelRef.current = true
  }, [dirty])

  useEffect(() => {
    const onPopState = () => {
      if (!sentinelRef.current || leavingRef.current) return
      if (!dirtyRef.current) {
        // Nothing to lose any more: finish the Back the user asked for
        leavingRef.current = true
        window.history.back()
        return
      }
      window.history.pushState(window.history.state, '', window.location.href)
      setPending(() => back)
    }

    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!dirtyRef.current || leavingRef.current) return
      event.preventDefault()
      event.returnValue = ''
    }

    // Capture phase, so this runs before the link's own handler
    const onClick = (event: MouseEvent) => {
      if (!dirtyRef.current || event.defaultPrevented || event.button !== 0) return
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      const link = (event.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null
      if (!link || link.target === '_blank' || link.hasAttribute('download')) return
      const url = new URL(link.href, window.location.href)
      // Another site unloads the page, which the browser prompt covers
      if (url.origin !== window.location.origin) return
      if (url.pathname === window.location.pathname && url.search === window.location.search) return
      event.preventDefault()
      event.stopPropagation()
      setPending(() => () => router.push(url.pathname + url.search + url.hash))
    }

    window.addEventListener('popstate', onPopState)
    window.addEventListener('beforeunload', onBeforeUnload)
    document.addEventListener('click', onClick, true)
    const release = setLeaveGuard(leave)
    return () => {
      window.removeEventListener('popstate', onPopState)
      window.removeEventListener('beforeunload', onBeforeUnload)
      document.removeEventListener('click', onClick, true)
      release()
    }
  }, [router, leave, back])

  const confirmLeave = useCallback(() => {
    setPending(null)
    pending?.()
  }, [pending])
  const cancelLeave = useCallback(() => setPending(null), [])

  return { asking: pending !== null, confirmLeave, cancelLeave, goBack }
}
