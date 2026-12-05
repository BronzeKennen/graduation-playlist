// Acting as the party Spotify account: the one-time login, the saved refresh
// token, and adding songs to the one configured playlist. Server-only.
import { createHash, randomBytes } from 'node:crypto'
import { SPOTIFY_CLIENT_ID, SPOTIFY_PLAYLIST_ID, SPOTIFY_REDIRECT_URI } from '$app/env/private'
import { isrcOf, SpotifyError } from './spotify.js'
import { deleteToken, loadToken, saveToken } from './token-store.js'

const AUTHORIZE_URL = 'https://accounts.spotify.com/authorize'
const TOKEN_URL = 'https://accounts.spotify.com/api/token'
const API_URL = 'https://api.spotify.com/v1'
const TIMEOUT_MS = 10_000

// The only permission ever requested or accepted, fixed in code so nothing can
// widen it: edit this account's public playlists. Nothing else.
export const SCOPE = 'playlist-modify-public'

export const TRACK_ID = /^[0-9A-Za-z]{22}$/

const LOGIN_TTL_MS = 10 * 60_000
const MAX_PENDING_LOGINS = 5
const RECHECK_MS = 60_000
const PAGE_SIZE = 50 // the most Spotify returns per page
const MAX_PAGES = 50

/** A problem the admin must fix; the message is shown on /connect. */
export class LoginError extends Error {}
/** Adding is off until the admin fixes this; the message is safe to show guests. */
export class UnavailableError extends Error {}

class TokenError extends SpotifyError {
  /** @param {number} status @param {string | undefined} oauthError */
  constructor(status, oauthError) {
    super(status, `Spotify token request failed (${status}${oauthError ? `: ${oauthError}` : ''})`)
    this.oauthError = oauthError
  }
}

/* ---------- One-time login (PKCE) ---------- */

/** @type {Map<string, { verifier: string, expiresAt: number }>} */
const pendingLogins = new Map()

/** Returns the Spotify login URL; its `state` is single-use and expires in 10 minutes. */
export function startLogin() {
  const now = Date.now()
  for (const [state, login] of pendingLogins) if (login.expiresAt <= now) pendingLogins.delete(state)
  while (pendingLogins.size >= MAX_PENDING_LOGINS) pendingLogins.delete(/** @type {string} */ (pendingLogins.keys().next().value))

  const state = randomBytes(32).toString('base64url')
  const verifier = randomBytes(64).toString('base64url')
  pendingLogins.set(state, { verifier, expiresAt: now + LOGIN_TTL_MS })

  const url = new URL(AUTHORIZE_URL)
  url.search = new URLSearchParams({
    client_id: SPOTIFY_CLIENT_ID,
    response_type: 'code',
    redirect_uri: SPOTIFY_REDIRECT_URI,
    scope: SCOPE,
    state,
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    // Always show Spotify's screen, so you can see which account is logged in.
    show_dialog: 'true',
  }).toString()
  return url.toString()
}

/**
 * Finishes the login. The token is saved only if Spotify granted exactly SCOPE
 * and the account owns the configured playlist, which is public.
 * @param {string} code @param {string} state
 */
export async function finishLogin(code, state) {
  const login = pendingLogins.get(state)
  pendingLogins.delete(state)
  if (!login || login.expiresAt <= Date.now()) {
    throw new LoginError('That login expired or was already used. Start again.')
  }
  if (!SPOTIFY_PLAYLIST_ID) throw new LoginError('Set SPOTIFY_PLAYLIST_ID in .env first.')

  const tokens = await requestToken({
    grant_type: 'authorization_code',
    code,
    redirect_uri: SPOTIFY_REDIRECT_URI,
    client_id: SPOTIFY_CLIENT_ID,
    code_verifier: login.verifier,
  })
  assertScope(tokens.scope)
  if (typeof tokens.refresh_token !== 'string') throw new LoginError('Spotify sent no refresh token. Try again.')

  const me = await callApi('/me', tokens.access_token)
  const playlist = await fetchPlaylist(tokens.access_token)
  const problem = playlist ? playlistProblem(playlist, me.id) : 'the playlist was not found'
  if (problem) {
    const fix =
      playlist && playlist.owner?.id !== me.id
        ? ` Log in as the party account instead. The account you used (${me.id}) has now approved this app, so remove it at spotify.com/account/apps.`
        : ' Fix the playlist, then connect again.'
    throw new LoginError(`Not connected: ${problem}.${fix}`)
  }

  await saveToken({ refresh_token: tokens.refresh_token, account_id: me.id, scope: SCOPE, saved_at: new Date().toISOString() })
  session = { accessToken: tokens.access_token, expiresAt: expiry(tokens.expires_in), accountId: me.id }
  playlistCheck = { checkedAt: Date.now(), name: playlist.name, problem: null }
  songCache = null
  return { accountId: me.id, playlistName: playlist.name }
}

/** Deletes the saved token. Spotify still lists the app until it's removed at spotify.com/account/apps. */
export async function disconnect() {
  await deleteToken()
  session = null
  playlistCheck = { checkedAt: 0, name: null, problem: null }
  songCache = null
}

/** @param {unknown} granted */
function assertScope(granted) {
  const scopes = String(granted ?? '').split(' ').filter(Boolean)
  if (scopes.length !== 1 || scopes[0] !== SCOPE) {
    throw new LoginError(
      `Spotify granted "${scopes.join(' ') || 'nothing'}" instead of only ${SCOPE}. Remove the app at spotify.com/account/apps, then connect again.`,
    )
  }
}

/* ---------- Tokens and API calls ---------- */

/** @param {Record<string, string>} params */
async function requestToken(params) {
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  const body = await res.json().catch(() => ({}))
  // The error never includes `params`: they hold the login code or refresh token.
  if (!res.ok) throw new TokenError(res.status, typeof body.error === 'string' ? body.error : undefined)
  return body
}

/** @param {string} path @param {string} accessToken @param {RequestInit} [init] */
async function callApi(path, accessToken, init = {}) {
  const res = await fetch(API_URL + path, {
    ...init,
    headers: { Authorization: `Bearer ${accessToken}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  if (res.ok) return res.status === 204 ? null : res.json()
  const body = await res.json().catch(() => null)
  const detail = typeof body?.error?.message === 'string' ? `: ${body.error.message}` : ''
  throw new SpotifyError(res.status, `Spotify ${init.method ?? 'GET'} ${path.split('?')[0]} failed (${res.status}${detail})`, res.headers.get('Retry-After'))
}

/** @type {{ accessToken: string, expiresAt: number, accountId: string } | null} */
let session = null
/** @type {Promise<{ accessToken: string, expiresAt: number, accountId: string }> | null} */
let refreshing = null

const expiry = (/** @type {number} */ seconds) => Date.now() + (Number(seconds) - 60) * 1000

function getSession() {
  if (session && Date.now() < session.expiresAt) return Promise.resolve(session)
  refreshing ??= refreshSession().finally(() => {
    refreshing = null
  })
  return refreshing
}

async function refreshSession() {
  const stored = await loadToken()
  if (!stored) throw new UnavailableError('the Spotify account is not connected yet')

  let tokens
  try {
    tokens = await requestToken({ grant_type: 'refresh_token', refresh_token: stored.refresh_token, client_id: SPOTIFY_CLIENT_ID })
  } catch (err) {
    if (err instanceof TokenError && err.oauthError === 'invalid_grant') {
      // Revoked at spotify.com/account/apps (or expired): forget it.
      await disconnect()
      throw new UnavailableError('Spotify access was revoked; reconnect the account')
    }
    throw err
  }
  if (tokens.scope !== undefined) {
    try {
      assertScope(tokens.scope)
    } catch {
      await disconnect()
      throw new UnavailableError('Spotify granted more than editing public playlists; reconnect the account')
    }
  }
  // Spotify may replace the refresh token; the old one then stops working.
  if (typeof tokens.refresh_token === 'string' && tokens.refresh_token !== stored.refresh_token) {
    await saveToken({ ...stored, refresh_token: tokens.refresh_token })
  }
  session = { accessToken: tokens.access_token, expiresAt: expiry(tokens.expires_in), accountId: stored.account_id }
  return session
}

/** Calls the API as the party account; retries once with a fresh token on 401. @param {string} path @param {RequestInit} [init] */
async function userApi(path, init) {
  for (let attempt = 0; ; attempt++) {
    const { accessToken } = await getSession()
    try {
      return await callApi(path, accessToken, init)
    } catch (err) {
      if (err instanceof SpotifyError && err.status === 401 && attempt === 0) {
        session = null
        continue
      }
      throw err
    }
  }
}

/* ---------- The playlist ---------- */

/** @param {string} accessToken */
async function fetchPlaylist(accessToken) {
  const fields = encodeURIComponent('id,name,public,collaborative,owner(id)')
  try {
    return await callApi(`/playlists/${SPOTIFY_PLAYLIST_ID}?fields=${fields}`, accessToken)
  } catch (err) {
    if (err instanceof SpotifyError && err.status === 404) return null
    throw err
  }
}

/** @param {any} playlist @param {string} accountId */
function playlistProblem(playlist, accountId) {
  if (playlist.owner?.id !== accountId) return 'the playlist belongs to a different Spotify account'
  if (playlist.public !== true) return 'the playlist is not public'
  if (playlist.collaborative) return 'the playlist is collaborative'
  return null
}

/** @type {{ checkedAt: number, name: string | null, problem: string | null }} */
let playlistCheck = { checkedAt: 0, name: null, problem: null }

// Checked again every minute, so making the playlist private switches adding off.
async function ensurePlaylist() {
  if (!SPOTIFY_PLAYLIST_ID) throw new UnavailableError('no playlist is set up yet')
  if (Date.now() - playlistCheck.checkedAt > RECHECK_MS) {
    const { accessToken, accountId } = await getSession()
    const playlist = await fetchPlaylist(accessToken)
    playlistCheck = {
      checkedAt: Date.now(),
      name: playlist?.name ?? null,
      problem: playlist ? playlistProblem(playlist, accountId) : 'the playlist was not found',
    }
  }
  if (playlistCheck.problem) throw new UnavailableError(playlistCheck.problem)
}

/** @typedef {{ id: string, name: string, artists: string, image: string | null, url: string }} Song */

/**
 * isrcs: track ID → ISRC, for finding previews; kept apart so it's never sent to guests.
 * @type {{ songs: Song[], ids: Set<string>, isrcs: Map<string, string>, snapshot: string | null, checkedAt: number } | null}
 */
let songCache = null
const SONGS_TTL_MS = 15_000

/** @param {any} t @returns {Song} */
const toSong = (t) => ({
  id: t.id,
  name: String(t.name ?? ''),
  artists: (t.artists ?? []).map((/** @type {any} */ a) => a.name).join(', '),
  // Spotify lists images largest first; the last is the smallest.
  image: t.album?.images?.at(-1)?.url ?? null,
  url: t.external_urls?.spotify ?? `https://open.spotify.com/track/${t.id}`,
})

// The playlist endpoints are /items: Spotify removed the old /tracks ones for
// development-mode apps in March 2026 (see its February 2026 migration guide).
const itemsPath = () => `/playlists/${SPOTIFY_PLAYLIST_ID}/items`

/**
 * The playlist's songs in playlist order. Every 15 seconds one small request
 * asks Spotify for the playlist's version (snapshot_id); all the songs (50 per
 * request, so 20 requests for 1000 songs) are fetched again only when it changed.
 */
async function playlistSongs() {
  if (songCache && Date.now() - songCache.checkedAt < SONGS_TTL_MS) return songCache
  const meta = await userApi(`/playlists/${SPOTIFY_PLAYLIST_ID}?fields=snapshot_id`)
  const snapshot = typeof meta?.snapshot_id === 'string' ? meta.snapshot_id : null
  if (songCache && snapshot && snapshot === songCache.snapshot) {
    songCache.checkedAt = Date.now()
    return songCache
  }
  // If the playlist changes while this runs, the version saved below is already
  // out of date, so the next check simply fetches again.
  /** @type {Song[]} */
  const songs = []
  const seen = new Set()
  /** @type {Map<string, string>} */
  const isrcs = new Map()
  /** @type {string | null} */
  let path = `${itemsPath()}?limit=${PAGE_SIZE}`
  for (let page = 0; path && page < MAX_PAGES; page++) {
    const data = await userApi(path)
    // Never read a malformed reply as an empty playlist: that would wipe the guests' songs and votes.
    if (!Array.isArray(data?.items)) throw new SpotifyError(502, 'Spotify sent a playlist page without items')
    for (const entry of data.items) {
      // `item` is the current field; `track` is its deprecated old name.
      const t = entry.item ?? entry.track
      // Skips local files, podcast episodes and songs Spotify no longer has.
      if (!t?.id || (t.type ?? 'track') !== 'track') continue
      // A song can be on a Spotify playlist twice (added again in the Spotify app);
      // list it once, where it first appears, so votes and ✕ belong to one row.
      if (seen.has(t.id)) continue
      seen.add(t.id)
      songs.push(toSong(t))
      const isrc = isrcOf(t)
      if (isrc) isrcs.set(t.id, isrc)
    }
    // Only follow links back to the API, so the token never goes anywhere else.
    path = typeof data.next === 'string' && data.next.startsWith(`${API_URL}/`) ? data.next.slice(API_URL.length) : null
  }
  songCache = { songs, ids: new Set(songs.map((s) => s.id)), isrcs, snapshot, checkedAt: Date.now() }
  return songCache
}

let queue = Promise.resolve()

/** Runs tasks one at a time, so two guests can't add the same song at once. @template T @param {() => Promise<T>} task */
function serialize(task) {
  const run = queue.then(task, task)
  queue = run.then(
    () => {},
    () => {},
  )
  return run
}

/**
 * Adds one track to the top of the party playlist unless it's already there.
 * @param {Song & { isrc: string | null }} track the track as getTrack returns it
 * @returns {Promise<{ added: boolean }>}
 */
export function addTrack(track) {
  if (!TRACK_ID.test(track?.id)) throw new Error('invalid track id')
  return serialize(async () => {
    await ensurePlaylist()
    const cache = await playlistSongs()
    if (cache.ids.has(track.id)) return { added: false }
    await userApi(itemsPath(), {
      method: 'POST',
      // Position 0 is the top; without it Spotify adds to the end.
      body: JSON.stringify({ uris: [`spotify:track:${track.id}`], position: 0 }),
    })
    const { id, name, artists, image, url, isrc } = track
    cache.songs.unshift({ id, name, artists, image, url })
    cache.ids.add(id)
    if (isrc) cache.isrcs.set(id, isrc)
    return { added: true }
  })
}

/**
 * Removes a track from the party playlist.
 * @param {string} trackId
 */
export function removeTrack(trackId) {
  if (!TRACK_ID.test(trackId)) throw new Error('invalid track id')
  return serialize(async () => {
    await ensurePlaylist()
    await userApi(itemsPath(), {
      method: 'DELETE',
      body: JSON.stringify({ items: [{ uri: `spotify:track:${trackId}` }] }),
    })
    if (songCache) {
      songCache.songs = songCache.songs.filter((s) => s.id !== trackId)
      songCache.ids.delete(trackId)
      songCache.isrcs.delete(trackId)
    }
  })
}

/** The playlist's songs, in playlist order (refreshed every 15 seconds). */
export function getPlaylistSongs() {
  return serialize(async () => {
    await ensurePlaylist()
    return [...(await playlistSongs()).songs]
  })
}

/**
 * Whether a song is on the playlist and, if so, its ISRC (null if Spotify didn't
 * send one), for finding its preview.
 * @param {string} trackId
 * @returns {Promise<{ isrc: string | null } | null>} null if it isn't on the playlist
 */
export function findPlaylistSong(trackId) {
  return serialize(async () => {
    await ensurePlaylist()
    const cache = await playlistSongs()
    return cache.ids.has(trackId) ? { isrc: cache.isrcs.get(trackId) ?? null } : null
  })
}

/* ---------- Status ---------- */

/** What guests see: whether adding works and, if not, a reason that's safe to show. */
export async function getStatus() {
  try {
    await ensurePlaylist()
    return { ready: true, reason: null }
  } catch (err) {
    if (err instanceof UnavailableError) return { ready: false, reason: err.message }
    console.error('[playlist] status check failed:', err instanceof Error ? err.message : err)
    return { ready: false, reason: 'Spotify is not reachable right now' }
  }
}

/** What /connect shows the admin. */
export async function getAdminStatus() {
  const [stored, status] = await Promise.all([loadToken(), getStatus()])
  return {
    ...status,
    playlistConfigured: Boolean(SPOTIFY_PLAYLIST_ID),
    connectedAs: stored?.account_id ?? null,
    playlistName: playlistCheck.name,
  }
}

/** @type {{ ok: boolean, message: string } | null} */
let loginResult = null

/** Remembers the outcome of the last login step to show once on /connect. @param {{ ok: boolean, message: string }} result */
export function setLoginResult(result) {
  loginResult = result
}

export function takeLoginResult() {
  const result = loginResult
  loginResult = null
  return result
}
