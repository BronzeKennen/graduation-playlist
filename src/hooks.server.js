const ADMIN_ROUTES = new Set(['/connect', '/connect/start', '/callback', '/disconnect'])

/** Adds security headers. The admin routes check the passcode themselves. */
export async function handle({ event, resolve }) {
  const response = await resolve(event)
  response.headers.set('X-Frame-Options', 'DENY')
  response.headers.set('X-Content-Type-Options', 'nosniff')
  if (event.route.id && ADMIN_ROUTES.has(event.route.id)) {
    // The callback URL carries a one-time login code: keep it out of caches, and
    // out of the Referer sent to other sites. Not 'no-referrer': that makes the
    // browser send `Origin: null` on our own forms, which requireSameOrigin refuses.
    response.headers.set('Cache-Control', 'no-store')
    response.headers.set('Referrer-Policy', 'same-origin')
  }
  return response
}
