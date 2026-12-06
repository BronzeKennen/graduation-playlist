import { json } from '@sveltejs/kit'
import { accessOf } from '#lib/server/access.js'

// Routes with a secret in the address (a login code, an invite code) or that
// handle the admin's login.
const PRIVATE_ROUTES = new Set([
  '/connect',
  '/connect/start',
  '/connect/login',
  '/connect/logout',
  '/connect/invites',
  '/connect/invites/[id]',
  '/connect/people/[id]',
  '/callback',
  '/disconnect',
  '/join',
  '/join/[code]',
])

const REFUSED = {
  none: 'This playlist is invite-only: open your invite link first.',
  removed: 'The host removed you from this playlist.',
}

/**
 * Lets only members (browsers that joined with an invite link, and that the
 * admin hasn't removed) use /api, and adds security headers. Pages check for
 * themselves: / shows everyone else how to get in, /join/<code> lets them join,
 * and /connect wants the admin's login.
 */
export async function handle({ event, resolve }) {
  const access = event.route.id?.startsWith('/api/') ? await accessOf(event) : 'member'
  // `invite` makes the page reload, to show why.
  const response = access === 'member' ? await resolve(event) : json({ error: REFUSED[access], invite: true }, { status: 403 })
  response.headers.set('X-Frame-Options', 'DENY')
  response.headers.set('X-Content-Type-Options', 'nosniff')
  if (event.route.id && PRIVATE_ROUTES.has(event.route.id)) {
    // Keep them out of caches, and their address out of the Referer sent to
    // other sites. Not 'no-referrer': that makes the browser send `Origin: null`
    // on our own forms, which requireSameOrigin refuses.
    response.headers.set('Cache-Control', 'no-store')
    response.headers.set('Referrer-Policy', 'same-origin')
  }
  return response
}
