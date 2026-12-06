// Small checks shared by the server routes. Server-only.
import { error } from '@sveltejs/kit'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { ADMIN_PASSCODE, PARTY_PASSCODE } from '$app/env/private'
import { createRateLimiter } from './rate-limit.js'

/**
 * Requests that change something must come from this app's own pages.
 * SvelteKit checks this only in production builds, so we always do it here.
 * Browsers set Sec-Fetch-Site themselves (pages can't fake it); without it,
 * fall back to comparing Origin.
 * @param {{ request: Request, url: URL }} event
 */
export function requireSameOrigin(event) {
  const site = event.request.headers.get('sec-fetch-site')
  const sameOrigin = site ? site === 'same-origin' : event.request.headers.get('origin') === event.url.origin
  if (!sameOrigin) error(403, 'Cross-site request refused')
}

const GUEST_COOKIE = 'guest'
const GUEST_ID = /^[A-Za-z0-9_-]{43}$/

/** This browser's guest ID if it has one already; unlike guestId(), never makes one. @param {import('@sveltejs/kit').Cookies} cookies */
export function existingGuestId(cookies) {
  const id = cookies.get(GUEST_COOKIE)
  return id && GUEST_ID.test(id) ? id : null
}

/**
 * This browser's random guest ID, from its cookie or newly made. It decides
 * whose slots are whose, so it's httpOnly (page scripts can't read it).
 * @param {{ cookies: import('@sveltejs/kit').Cookies, url: URL }} event
 */
export function guestId({ cookies, url }) {
  const existing = existingGuestId(cookies)
  if (existing) return existing
  const id = randomBytes(32).toString('base64url')
  cookies.set(GUEST_COOKIE, id, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    // Plain http on the home network would drop a `secure` cookie.
    secure: url.protocol === 'https:',
    maxAge: 60 * 60 * 24 * 30,
  })
  return id
}

// The cookie value works like a password for the guest's songs; only its hash is stored.
export const hashGuest = (/** @type {string} */ guestId) => createHash('sha256').update(guestId).digest('hex')

/**
 * What per-guest limits count by: the guest, not their address. Only members get
 * through to /api, so each key is a person who joined with an invite, even when
 * every request arrives from one address (as it does through Tailscale Funnel).
 * @param {{ cookies: import('@sveltejs/kit').Cookies, url: URL }} event
 */
export const limitKey = (event) => hashGuest(guestId(event))

const digest = (/** @type {string} */ s) => createHash('sha256').update(s).digest()

/** Constant-time passcode check; hashing first makes both sides the same length. */
export function passcodeMatches(/** @type {unknown} */ given, /** @type {string | undefined} */ expected) {
  if (typeof given !== 'string' || !expected) return false
  return timingSafeEqual(digest(given), digest(expected))
}

// One limit shared by every admin form and every visitor, so guessing from
// many addresses doesn't help. Wrong guesses can lock the admin out for 10 min.
const wrongAdminPasscodes = createRateLimiter({ windowMs: 10 * 60_000, max: 5 })

/**
 * Checks the admin passcode sent with a form.
 * @param {unknown} given
 * @returns {string | null} what to show when it fails, or null when it's right
 */
export function adminPasscodeProblem(given) {
  if (!ADMIN_PASSCODE) return 'Set ADMIN_PASSCODE in .env and restart the server first.'
  const wait = wrongAdminPasscodes.blocked('admin')
  if (wait) return `Too many wrong passcodes. Try again in ${Math.ceil(wait / 60)} min.`
  if (!passcodeMatches(given, ADMIN_PASSCODE)) {
    wrongAdminPasscodes.hit('admin')
    return 'Wrong admin passcode.'
  }
  return null
}

// Per guest, shared by adding and voting: 5 wrong guesses lock them out for 10 min.
const wrongPartyPasscodes = createRateLimiter({ windowMs: 10 * 60_000, max: 5 })

/**
 * Checks the party passcode guests send, if one is set.
 * @param {unknown} given @param {string} client the guest's limitKey()
 * @returns {{ status: number, error: string, retryAfter?: number } | null} null when it's fine
 */
export function partyPasscodeProblem(given, client) {
  if (!PARTY_PASSCODE) return null
  const wait = wrongPartyPasscodes.blocked(client)
  if (wait) return { status: 429, error: `Too many wrong passcodes. Try again in ${Math.ceil(wait / 60)} min.`, retryAfter: wait }
  if (!passcodeMatches(given, PARTY_PASSCODE)) {
    wrongPartyPasscodes.hit(client)
    return { status: 403, error: 'Wrong party passcode' }
  }
  return null
}
