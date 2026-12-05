// Server-only (src/lib/server): SvelteKit refuses to bundle this into browser code,
// so the client secret never leaves the server.
// Declared and checked at startup in src/env.js.
import { SPOTIFY_CLIENT_ID, SPOTIFY_CLIENT_SECRET, SPOTIFY_MARKET } from '$app/env/private'

const TOKEN_URL = 'https://accounts.spotify.com/api/token'
const SEARCH_URL = 'https://api.spotify.com/v1/search'

/** @type {{ value: string, expiresAt: number } | null} */
let cached = null
/** @type {Promise<string> | null} */
let pending = null

export class SpotifyError extends Error {
  /** @param {number} status @param {string} message @param {string | null} [retryAfter] */
  constructor(status, message, retryAfter = null) {
    super(message)
    this.status = status
    this.retryAfter = retryAfter
  }
}

// Client Credentials token, cached until a minute before it expires.
// Concurrent callers share one in-flight request.
async function getToken() {
  if (cached && Date.now() < cached.expiresAt) return cached.value
  if (pending) return pending

  const credentials = `${SPOTIFY_CLIENT_ID}:${SPOTIFY_CLIENT_SECRET}`
  pending = (async () => {
    const res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: {
        Authorization: 'Basic ' + Buffer.from(credentials).toString('base64'),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ grant_type: 'client_credentials' }),
    })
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

/**
 * Searches Spotify for tracks and returns only the fields the UI needs.
 * @param {string} query
 * @param {number} limit
 * @param {AbortSignal} [signal]
 */
export async function searchTracks(query, limit, signal) {
  const url = new URL(SEARCH_URL)
  url.search = new URLSearchParams({ q: query, type: 'track', limit: String(limit) }).toString()
  if (SPOTIFY_MARKET) url.searchParams.set('market', SPOTIFY_MARKET)
  const data = await appGet(url, signal)
  return data.tracks.items.map(toTrack)
}

/**
 * Looks up one track by its (already validated) ID; null if Spotify has none.
 * Unlike search results it includes the ISRC, which finds the song's preview.
 * @param {string} id
 */
export async function getTrack(id) {
  const url = new URL(`https://api.spotify.com/v1/tracks/${id}`)
  if (SPOTIFY_MARKET) url.searchParams.set('market', SPOTIFY_MARKET)
  try {
    const t = await appGet(url)
    return { ...toTrack(t), isrc: isrcOf(t) }
  } catch (err) {
    if (err instanceof SpotifyError && err.status === 404) return null
    throw err
  }
}

/** @param {any} t */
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

/** GET with the app token; retries once with a fresh token on 401. @param {URL} url @param {AbortSignal} [signal] */
async function appGet(url, signal) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${await getToken()}` },
      signal: signal ?? AbortSignal.timeout(10_000),
    })

    if (res.status === 401 && attempt === 0) {
      cached = null
      continue
    }
    if (res.status === 429) {
      throw new SpotifyError(429, 'Rate limited by Spotify', res.headers.get('Retry-After'))
    }
    if (res.status === 404) throw new SpotifyError(404, 'Spotify has no such item')
    if (!res.ok) throw new SpotifyError(502, `Spotify request failed (${res.status})`)
    return res.json()
  }
  throw new SpotifyError(502, 'Spotify rejected a fresh token')
}
