// Server-only (src/lib/server): SvelteKit refuses to bundle this into browser code,
// so the client secret never leaves the server.
// Declared and checked at startup in src/env.js.
import path from 'node:path'
import { SPOTIFY_CLIENT_ID, SPOTIFY_CLIENT_SECRET, SPOTIFY_MARKET } from '$app/env/private'
import { DATA_DIR, readJson, writeJson } from './json-file.js'

const TOKEN_URL = 'https://accounts.spotify.com/api/token'
const SEARCH_URL = 'https://api.spotify.com/v1/search'
const TIMEOUT_MS = 10_000

export class SpotifyError extends Error {
  /** @param {number} status @param {string} message */
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

/* ---------- Waiting after a 429 ---------- */

// When Spotify answers 429 (too many requests), its Retry-After header says how
// long to wait. Until then no request at all goes to Spotify, from here or from
// playlist.js: asking anyway only gets refused again. Saved to disk, so a restart
// doesn't ask early either.
const PAUSE_FILE = path.join(DATA_DIR, 'spotify-pause.json')
// For a 429 without a usable Retry-After. Spotify's limit counts the last 30 seconds.
const DEFAULT_PAUSE_S = 60
// A longer Retry-After is cut to this, so a garbled one can't switch Spotify off for days.
const MAX_PAUSE_S = 24 * 60 * 60

// In the server's time zone: the computer at the party.
const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' })

/** Spotify asked this app to wait. The message is safe to show guests. */
export class SpotifyPaused extends SpotifyError {
  /** @param {number} until when Spotify may be asked again (ms since 1970) */
  constructor(until) {
    // Rounded up to the minute, so the pause is surely over at the time shown.
    super(429, `Spotify is paused until ${clock.format(Math.ceil(until / 60_000) * 60_000)}`)
    this.until = until
  }

  /** Seconds until the pause ends, for a Retry-After header. */
  get seconds() {
    return Math.max(1, Math.ceil((this.until - Date.now()) / 1000))
  }
}

let pausedUntil = 0
/** @type {Promise<void> | null} */
let pauseLoaded = null

// A saved pause counts only for the Spotify app it came from: another app has its own limit.
function loadPause() {
  pauseLoaded ??= readJson(PAUSE_FILE).then((saved) => {
    const until = Number(saved.until)
    if (saved.client === SPOTIFY_CLIENT_ID && until > pausedUntil) pausedUntil = Math.min(until, Date.now() + MAX_PAUSE_S * 1000)
  })
  return pauseLoaded
}

/** The pause in force, or null if Spotify may be asked now. */
export async function spotifyPause() {
  await loadPause()
  return Date.now() < pausedUntil ? new SpotifyPaused(pausedUntil) : null
}

/** Call right before every request to Spotify: throws SpotifyPaused while it has asked to wait. */
export async function checkPause() {
  const pause = await spotifyPause()
  if (pause) throw pause
}

/** @param {string | null} header seconds, or (HTTP allows it, though Spotify sends seconds) a date */
function retryAfterSeconds(header) {
  const value = header?.trim() ?? ''
  const seconds = /^\d+$/.test(value) ? Number(value) : (Date.parse(value) - Date.now()) / 1000
  if (Number.isNaN(seconds)) return DEFAULT_PAUSE_S
  return Math.min(Math.max(Math.ceil(seconds), 1), MAX_PAUSE_S)
}

/**
 * For a 429 from Spotify: stops every request to it until its Retry-After has
 * passed. Returns the error to throw.
 * @param {Response} res @param {string} what the request, for the log
 */
export async function pauseFor(res, what) {
  const seconds = retryAfterSeconds(res.headers.get('Retry-After'))
  const until = Date.now() + seconds * 1000
  await loadPause()
  const before = pausedUntil
  if (until > before) pausedUntil = until
  // Why, e.g. QUOTA_EXCEEDED. The reply holds no secrets.
  const body = await res.json().catch(() => null)
  // Requests that were already on their way get a 429 too: only a new or longer pause is reported.
  if (before <= Date.now() || until - before > 60_000) {
    const why = body?.error?.reason ?? body?.error?.message
    console.warn(
      `[spotify] ${what} got 429${typeof why === 'string' ? ` (${why.slice(0, 80)})` : ''}: ` +
        `no requests to Spotify until ${new Date(until).toLocaleString('en-GB')} (Retry-After ${seconds} s)`,
    )
    await writeJson(PAUSE_FILE, { client: SPOTIFY_CLIENT_ID, until }).catch((err) =>
      console.error('[spotify] could not save the pause:', err instanceof Error ? err.message : err),
    )
  }
  return new SpotifyPaused(pausedUntil)
}

/* ---------- The app's own token ---------- */

/** @type {{ value: string, expiresAt: number } | null} */
let cached = null
/** @type {Promise<string> | null} */
let pending = null

// Client Credentials token, cached until a minute before it expires.
// Concurrent callers share one in-flight request.
async function getToken() {
  if (cached && Date.now() < cached.expiresAt) return cached.value
  if (pending) return pending

  const credentials = `${SPOTIFY_CLIENT_ID}:${SPOTIFY_CLIENT_SECRET}`
  pending = (async () => {
    await checkPause()
    const res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: {
        Authorization: 'Basic ' + Buffer.from(credentials).toString('base64'),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ grant_type: 'client_credentials' }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (res.status === 429) throw await pauseFor(res, 'POST /api/token')
    if (!res.ok) throw new SpotifyError(502, `Spotify token request failed (${res.status})`)
    const data = await res.json()
    cached = { value: data.access_token, expiresAt: Date.now() + (data.expires_in - 60) * 1000 }
    return cached.value
  })()

  try {
    return await pending
  } finally {
    pending = null
  }
}

/** GET with the app token; retries once with a fresh token on 401. @param {URL} url */
async function appGet(url) {
  for (let attempt = 0; attempt < 2; attempt++) {
    await checkPause()
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${await getToken()}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })

    if (res.status === 401 && attempt === 0) {
      cached = null
      continue
    }
    if (res.status === 429) throw await pauseFor(res, `GET ${url.pathname}`)
    if (res.status === 404) throw new SpotifyError(404, 'Spotify has no such item')
    if (!res.ok) throw new SpotifyError(502, `Spotify request failed (${res.status})`)
    return res.json()
  }
  throw new SpotifyError(502, 'Spotify rejected a fresh token')
}

/* ---------- Search and tracks ---------- */

/** @typedef {{ id: string, name: string, artists: string, album: string, image: string | null, url: string, uri: string }} Track */

// The same search (the same words, whatever the capitals) within 10 minutes gets
// the same results without asking Spotify again, and guests who type the same
// thing at the same time share one request.
const SEARCH_TTL_MS = 10 * 60_000
const MAX_SEARCHES = 1000
/** @type {Map<string, { at: number, tracks: Promise<Track[]> }>} oldest first */
const searches = new Map()

// Tracks from search results, so adding one doesn't have to look it up again.
const TRACK_TTL_MS = 60 * 60_000
const MAX_TRACKS = 5000
/** @type {Map<string, { at: number, track: Track & { isrc: string | null } }>} oldest first */
const tracks = new Map()

/** Drops the entries older than `ttl`, and the oldest beyond `max`. @param {Map<string, { at: number }>} map @param {number} ttl @param {number} max */
function prune(map, ttl, max) {
  const now = Date.now()
  for (const [key, entry] of map) {
    if (map.size <= max && now - entry.at < ttl) break
    map.delete(key)
  }
}

/**
 * Searches Spotify for tracks and returns only the fields the UI needs.
 * @param {string} query
 * @param {number} limit
 * @returns {Promise<Track[]>}
 */
export function searchTracks(query, limit) {
  const key = `${limit} ${query.toLowerCase().replace(/\s+/g, ' ').trim()}`
  const now = Date.now()
  const hit = searches.get(key)
  if (hit && now - hit.at < SEARCH_TTL_MS) return hit.tracks

  const found = search(query, limit)
  searches.delete(key)
  searches.set(key, { at: now, tracks: found })
  // A failed search isn't kept, so the next one asks again.
  found.catch(() => searches.get(key)?.tracks === found && searches.delete(key))
  prune(searches, SEARCH_TTL_MS, MAX_SEARCHES)
  return found
}

/** @param {string} query @param {number} limit */
async function search(query, limit) {
  const url = new URL(SEARCH_URL)
  url.search = new URLSearchParams({ q: query, type: 'track', limit: String(limit) }).toString()
  if (SPOTIFY_MARKET) url.searchParams.set('market', SPOTIFY_MARKET)
  const data = await appGet(url)
  return data.tracks.items.map((/** @type {any} */ t) => {
    remember(t)
    return toTrack(t)
  })
}

/**
 * Looks up one track by its (already validated) ID; null if Spotify has none.
 * Unlike search results it includes the ISRC, which finds the song's preview.
 * @param {string} id
 * @returns {Promise<(Track & { isrc: string | null }) | null>}
 */
export async function getTrack(id) {
  const known = tracks.get(id)
  if (known && Date.now() - known.at < TRACK_TTL_MS) return known.track

  const url = new URL(`https://api.spotify.com/v1/tracks/${id}`)
  if (SPOTIFY_MARKET) url.searchParams.set('market', SPOTIFY_MARKET)
  try {
    return remember(await appGet(url))
  } catch (err) {
    if (err instanceof SpotifyError && err.status === 404) return null
    throw err
  }
}

/** Keeps a track from Spotify for getTrack. @param {any} t */
function remember(t) {
  const track = { ...toTrack(t), isrc: isrcOf(t) }
  tracks.delete(track.id)
  tracks.set(track.id, { at: Date.now(), track })
  prune(tracks, TRACK_TTL_MS, MAX_TRACKS)
  return track
}

/** @param {any} t @returns {Track} */
function toTrack(t) {
  return {
    id: t.id,
    name: t.name,
    artists: t.artists.map((/** @type {any} */ a) => a.name).join(', '),
    album: t.album.name,
    // Spotify lists images largest first; the last is the smallest thumbnail.
    image: t.album.images.at(-1)?.url ?? null,
    url: t.external_urls.spotify,
    uri: t.uri,
  }
}

/**
 * The track's ISRC: the code of the recording itself, the same on every music
 * service. Null if Spotify didn't send one. Never sent to guests.
 * @param {any} t
 * @returns {string | null}
 */
export function isrcOf(t) {
  const isrc = t?.external_ids?.isrc
  return typeof isrc === 'string' && /^[A-Z0-9]{12}$/i.test(isrc) ? isrc.toUpperCase() : null
}
