// Acting as the party Spotify account: the one-time login, the saved refresh
// token, and adding songs to the one configured playlist. Server-only.
import { createHash, randomBytes } from 'node:crypto'
import { SPOTIFY_CLIENT_ID, SPOTIFY_PLAYLIST_ID, SPOTIFY_REDIRECT_URI } from '$app/env/private'
import { checkPause, isrcOf, pauseFor, SpotifyError, SpotifyPaused, spotifyPause } from './spotify.js'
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
// How often the playlist is checked with Spotify: one small request.
const RECHECK_MS = 60_000
// After an add or remove here, the songs are taken as they are then, not fetched
// again. A change made in the Spotify app at the same moment would be missed,
// so this long after that, all the songs are fetched again anyway.
const FULL_REFRESH_MS = 10 * 60_000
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
  const playlist = await fetchPlaylist((path) => callApi(path, tokens.access_token))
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
  playlistCheck = { checkedAt: Date.now(), name: playlist.name, problem: null, snapshot: snapshotOf(playlist) }
  songCache = null
  return { accountId: me.id, playlistName: playlist.name }
}

/** Deletes the saved token. Spotify still lists the app until it's removed at spotify.com/account/apps. */
export async function disconnect() {
  await deleteToken()
  session = null
  playlistCheck = { checkedAt: 0, name: null, problem: null, snapshot: null }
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

// Both wait while Spotify is paused (see spotify.js), and a 429 pauses it.

/** @param {Record<string, string>} params */
async function requestToken(params) {
  await checkPause()
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  if (res.status === 429) throw await pauseFor(res, 'POST /api/token')
  const body = await res.json().catch(() => ({}))
  // The error never includes `params`: they hold the login code or refresh token.
  if (!res.ok) throw new TokenError(res.status, typeof body.error === 'string' ? body.error : undefined)
  return body
}

/** @param {string} path @param {string} accessToken @param {RequestInit} [init] */
async function callApi(path, accessToken, init = {}) {
  await checkPause()
  const res = await fetch(API_URL + path, {
    ...init,
    headers: { Authorization: `Bearer ${accessToken}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  if (res.ok) return res.status === 204 ? null : res.json()
  const what = `${init.method ?? 'GET'} ${path.split('?')[0]}`
  if (res.status === 429) throw await pauseFor(res, what)
  const body = await res.json().catch(() => null)
  const detail = typeof body?.error?.message === 'string' ? `: ${body.error.message}` : ''
  throw new SpotifyError(res.status, `Spotify ${what} failed (${res.status}${detail})`)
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

// Its details, and its version (snapshot_id), which changes whenever its songs do.
const PLAYLIST_FIELDS = encodeURIComponent('id,name,public,collaborative,owner(id),snapshot_id')

/** The playlist, or null if Spotify has no such playlist. @param {(path: string) => Promise<any>} get */
async function fetchPlaylist(get) {
  try {
    return await get(`/playlists/${SPOTIFY_PLAYLIST_ID}?fields=${PLAYLIST_FIELDS}`)
  } catch (err) {
    if (err instanceof SpotifyError && err.status === 404) return null
    throw err
  }
}

/** @param {any} reply a playlist, or Spotify's reply to a change @returns {string | null} */
const snapshotOf = (reply) => (typeof reply?.snapshot_id === 'string' ? reply.snapshot_id : null)

/** @param {any} playlist @param {string} accountId */
function playlistProblem(playlist, accountId) {
  if (playlist.owner?.id !== accountId) return 'the playlist belongs to a different Spotify account'
  if (playlist.public !== true) return 'the playlist is not public'
  if (playlist.collaborative) return 'the playlist is collaborative'
  return null
}

/** @type {{ checkedAt: number, name: string | null, problem: string | null, snapshot: string | null }} */
let playlistCheck = { checkedAt: 0, name: null, problem: null, snapshot: null }
/** @type {Promise<void> | null} the check in progress, shared by everyone asking at once */
let checking = null

/**
 * Checks the playlist with Spotify at most once a minute (or now, if `force`), in
 * one small request: whether it's still the party account's and public (making
 * it private switches adding off), and its version, which tells whether its songs
 * changed. While Spotify is paused, the last check stands.
 */
async function ensurePlaylist(force = false) {
  if (!SPOTIFY_PLAYLIST_ID) throw new UnavailableError('no playlist is set up yet')
  if (force || Date.now() - playlistCheck.checkedAt >= RECHECK_MS) {
    checking ??= checkPlaylist().finally(() => {
      checking = null
    })
    try {
      await checking
    } catch (err) {
      if (!(err instanceof SpotifyPaused && playlistCheck.checkedAt)) throw err
    }
  }
  if (playlistCheck.problem) throw new UnavailableError(playlistCheck.problem)
}

async function checkPlaylist() {
  const playlist = await fetchPlaylist(userApi)
  const { accountId } = await getSession()
  playlistCheck = {
    checkedAt: Date.now(),
    name: playlist?.name ?? null,
    problem: playlist ? playlistProblem(playlist, accountId) : 'the playlist was not found',
    snapshot: snapshotOf(playlist),
  }
}

/** @typedef {{ id: string, name: string, artists: string, image: string | null, url: string }} Song */

/**
 * @typedef {object} SongCache
 * @property {Song[]} songs
 * @property {Set<string>} ids
 * @property {Map<string, string>} isrcs track ID → ISRC, for finding previews; kept apart so it's never sent to guests
 * @property {string | null} snapshot the playlist version the songs are; after an add or remove here, the version Spotify gave that change
 * @property {Set<string>} older the versions that adds and removes here replaced
 * @property {number} fetchedAt when all the songs were last fetched
 * @property {number} patchedAt when an add or remove here first changed them since; 0 if none did
 */

/** @type {SongCache | null} */
let songCache = null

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
 * The playlist's songs in playlist order. All of them are fetched (50 per
 * request, so 20 requests for 1000 songs) only when the minute's check finds a
 * new version of the playlist; adds and removes here change them directly.
 * While Spotify is paused, the songs it sent last are used.
 */
async function playlistSongs() {
  const due = Boolean(songCache?.patchedAt && Date.now() - songCache.patchedAt >= FULL_REFRESH_MS)
  await ensurePlaylist(due)
  if (songCache && !due && isCurrent(songCache, playlistCheck.snapshot)) return songCache
  try {
    songCache = await fetchSongs(playlistCheck.snapshot)
  } catch (err) {
    if (err instanceof SpotifyPaused && songCache) return songCache
    throw err
  }
  return songCache
}

/** Whether the songs are the version Spotify last reported. @param {SongCache} cache @param {string | null} snapshot */
function isCurrent(cache, snapshot) {
  // Spotify didn't say: then they're fetched again every minute.
  if (!snapshot) return Date.now() - cache.fetchedAt < RECHECK_MS
  // Right after an add or remove here, Spotify may still report the version from before it.
  return snapshot === cache.snapshot || cache.older.has(snapshot)
}

/** All the songs, as they are now. @param {string | null} snapshot the version Spotify just reported @returns {Promise<SongCache>} */
async function fetchSongs(snapshot) {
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
  return { songs, ids: new Set(songs.map((s) => s.id)), isrcs, snapshot, older: new Set(), fetchedAt: Date.now(), patchedAt: 0 }
}

/**
 * After an add or remove here: takes the playlist version Spotify gave the
 * change, so the change isn't fetched back. @param {any} reply
 */
function adoptVersion(reply) {
  const snapshot = snapshotOf(reply)
  if (!songCache || !snapshot) return
  if (songCache.snapshot) songCache.older.add(songCache.snapshot)
  songCache.snapshot = snapshot
  songCache.patchedAt ||= Date.now()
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
    const cache = await playlistSongs()
    if (cache.ids.has(track.id)) return { added: false }
    const reply = await userApi(itemsPath(), {
      method: 'POST',
      // Position 0 is the top; without it Spotify adds to the end.
      body: JSON.stringify({ uris: [`spotify:track:${track.id}`], position: 0 }),
    })
    const { id, name, artists, image, url, isrc } = track
    cache.songs.unshift({ id, name, artists, image, url })
    cache.ids.add(id)
    if (isrc) cache.isrcs.set(id, isrc)
    adoptVersion(reply)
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
    const reply = await userApi(itemsPath(), {
      method: 'DELETE',
      body: JSON.stringify({ items: [{ uri: `spotify:track:${trackId}` }] }),
    })
    if (songCache) {
      songCache.songs = songCache.songs.filter((s) => s.id !== trackId)
      songCache.ids.delete(trackId)
      songCache.isrcs.delete(trackId)
    }
    adoptVersion(reply)
  })
}

/** The playlist's songs, in playlist order (checked with Spotify once a minute). */
export function getPlaylistSongs() {
  return serialize(async () => [...(await playlistSongs()).songs])
}

/**
 * Whether a song is on the playlist and, if so, its ISRC (null if Spotify didn't
 * send one), for finding its preview.
 * @param {string} trackId
 * @returns {Promise<{ isrc: string | null } | null>} null if it isn't on the playlist
 */
export function findPlaylistSong(trackId) {
  return serialize(async () => {
    const cache = await playlistSongs()
    return cache.ids.has(trackId) ? { isrc: cache.isrcs.get(trackId) ?? null } : null
  })
}

/* ---------- Status ---------- */

/**
 * What guests see: whether adding works and, if not, a reason that's safe to
 * show. `paused`: Spotify asked this app to wait; the playlist as it was still
 * shows, and votes still count.
 */
export async function getStatus() {
  try {
    await ensurePlaylist()
    const pause = await spotifyPause()
    return pause ? { ready: false, reason: pause.message, paused: true } : { ready: true, reason: null, paused: false }
  } catch (err) {
    if (err instanceof UnavailableError) return { ready: false, reason: err.message, paused: false }
    if (err instanceof SpotifyPaused) return { ready: false, reason: err.message, paused: true }
    console.error('[playlist] status check failed:', err instanceof Error ? err.message : err)
    return { ready: false, reason: 'Spotify is not reachable right now', paused: false }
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
