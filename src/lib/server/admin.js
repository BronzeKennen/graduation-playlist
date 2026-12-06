// The admin's login: the admin passcode once, then a cookie keeps this browser
// logged in for 12 hours. Kept in memory only, so restarting the server logs
// the admin out. Server-only.
import { createHash, randomBytes } from 'node:crypto'

const COOKIE = 'admin'
const TOKEN = /^[A-Za-z0-9_-]{43}$/
const LIFETIME_MS = 12 * 60 * 60_000
const MAX_SESSIONS = 20

/** @type {Map<string, number>} hash of each login's cookie value → when it ends */
const sessions = new Map()

const hash = (/** @type {string} */ token) => createHash('sha256').update(token).digest('hex')

/**
 * Logs this browser in as the admin. Check the passcode first.
 * @param {{ cookies: import('@sveltejs/kit').Cookies, url: URL }} event
 */
export function startAdminSession({ cookies, url }) {
  const now = Date.now()
  for (const [key, end] of sessions) if (end <= now) sessions.delete(key)
  if (sessions.size >= MAX_SESSIONS) sessions.delete(/** @type {string} */ (sessions.keys().next().value))
  const token = randomBytes(32).toString('base64url')
  sessions.set(hash(token), now + LIFETIME_MS)
  cookies.set(COOKIE, token, {
    path: '/',
    httpOnly: true,
    // Not 'strict': the browser must still send it after Spotify's login sends it back here.
    sameSite: 'lax',
    secure: url.protocol === 'https:',
    maxAge: LIFETIME_MS / 1000,
  })
}

/** Whether this browser is logged in as the admin. @param {{ cookies: import('@sveltejs/kit').Cookies }} event */
export function isAdmin({ cookies }) {
  const token = cookies.get(COOKIE)
  if (!token || !TOKEN.test(token)) return false
  const key = hash(token)
  const end = sessions.get(key)
  if (end === undefined) return false
  if (end > Date.now()) return true
  sessions.delete(key)
  return false
}

/** @param {{ cookies: import('@sveltejs/kit').Cookies }} event */
export function endAdminSession({ cookies }) {
  const token = cookies.get(COOKIE)
  if (token) sessions.delete(hash(token))
  cookies.delete(COOKIE, { path: '/' })
}
