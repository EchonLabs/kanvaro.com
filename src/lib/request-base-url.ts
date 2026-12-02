/**
 * The absolute base URL to put in an outbound notification link.
 *
 * Notification emails carry a link back into the app, so a wrong answer here
 * is a dead link in somebody's inbox rather than a caught error. Set
 * NEXT_PUBLIC_APP_URL in every deployment: without it the link comes from the
 * forwarded host or Host header. (Origin / Referer were used before, but the
 * caller chooses those, so links could point at another site — F27.)
 *
 * Extracted from the task update route, which grew this logic inline and was
 * about to have it copied into the planning assignment route.
 */
export interface BaseUrlHeaders {
  get(name: string): string | null
}

export function resolveBaseUrl(request: { headers: BaseUrlHeaders }): string {
  // An explicit setting always wins — it is the only source that cannot be
  // spoofed by a request header, and is what production should be using.
  if (process.env.NEXT_PUBLIC_APP_URL) {
    return process.env.NEXT_PUBLIC_APP_URL.replace(/\/$/, '')
  }

  // F27: Origin and Referer are chosen by whoever sends the request, so an
  // API caller could point invitation and notification links at another site.
  // Without NEXT_PUBLIC_APP_URL, use what the server or its proxy received:
  // the forwarded host set by the proxy, else the Host header.
  const forwardedHost = request.headers.get('x-forwarded-host')
  const forwardedProto = request.headers.get('x-forwarded-proto')
  const hostHeader = request.headers.get('host')

  let host = forwardedHost ? forwardedHost.split(',')[0].trim() : hostHeader || ''
  let protocol: string
  if (forwardedProto) {
    // A proxy chain sends a comma-separated list; the first entry is the one
    // the client actually spoke.
    protocol = forwardedProto.split(',')[0].trim()
  } else if (host.includes('localhost') || host.includes('127.0.0.1')) {
    protocol = 'http'
  } else {
    protocol = 'https'
  }
  if (!host) {
    host = 'localhost:3000'
    protocol = 'http'
  }

  host = host
    .replace(/^https?:\/\//, '')
    .replace(/\/$/, '')
    // Default ports are noise in a link and break exact-match comparisons.
    .replace(/^(.+):80$/, '$1')
    .replace(/^(.+):443$/, '$1')

  return `${protocol}://${host}`
}
