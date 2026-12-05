// The 30-second previews behind the ▶ buttons. Spotify no longer gives apps like
// this one preview links (its API marks preview_url as deprecated), so they come
// from Deezer's free public API, looked up by ISRC: the code of the recording
// itself, so a preview is never a different song that happens to share the name.
// Server-only.
import { findPlaylistSong } from './playlist.js'
import { getTrack } from './spotify.js'

const DEEZER_API = 'https://api.deezer.com'
const TIMEOUT_MS = 8_000
// Deezer's error code for "no such track".
const DEEZER_NO_DATA = 800
// A song Deezer has no preview of is looked up again after an hour.
const NO_PREVIEW_TTL_MS = 60 * 60_000
// A preview link stops working about 15 minutes after Deezer hands it out. It's
// reused until this long before then, so a 30-second play always has time to finish.
const LINK_MARGIN_MS = 2 * 60_000
const MAX_CACHED = 5000

/** Deezer couldn't be asked right now. Nothing is remembered, so the next tap tries again. */
export class PreviewError extends Error {}

/** @type {Map<string, { url: string | null, expiresAt: number }>} track ID → its preview link (null: it has none) */
const cache = new Map()
/** @type {Map<string, Promise<string | null>>} lookups in progress, shared by everyone asking at once */
const lookups = new Map()

/**
 * The link to a 30-second MP3 of a song on the playlist; null if the song isn't
 * on the playlist or Deezer has no preview of it.
 * @param {string} trackId
 * @returns {Promise<string | null>}
 */
export async function previewFor(trackId) {
  const song = await findPlaylistSong(trackId)
  if (!song) return null
  const cached = cache.get(trackId)
  if (cached && Date.now() < cached.expiresAt) return cached.url

  let lookup = lookups.get(trackId)
  if (!lookup) {
    lookup = lookUp(trackId, song.isrc).finally(() => lookups.delete(trackId))
    lookups.set(trackId, lookup)
  }
  return lookup
}

/** @param {string} trackId @param {string | null} isrc */
async function lookUp(trackId, isrc) {
  // A song added in the last few seconds may not have its ISRC here yet.
  isrc ??= (await getTrack(trackId))?.isrc ?? null
  const preview = isrc ? await fromDeezer(isrc) : null
  const now = Date.now()
  if (cache.size >= MAX_CACHED) for (const [id, entry] of cache) if (entry.expiresAt <= now) cache.delete(id)
  cache.set(trackId, preview ? { url: preview.url, expiresAt: preview.expiresAt - LINK_MARGIN_MS } : { url: null, expiresAt: now + NO_PREVIEW_TTL_MS })
  return preview?.url ?? null
}

/**
 * Deezer's preview of the recording with this ISRC; null if it has none.
 * @param {string} isrc 12 letters and digits (isrcOf checks)
 * @returns {Promise<{ url: string, expiresAt: number } | null>}
 */
async function fromDeezer(isrc) {
  let res
  try {
    res = await fetch(`${DEEZER_API}/track/isrc:${encodeURIComponent(isrc)}`, { signal: AbortSignal.timeout(TIMEOUT_MS) })
  } catch (err) {
    throw new PreviewError(`Deezer is not reachable (${err instanceof Error ? err.name : err})`)
  }
  const data = await res.json().catch(() => null)
  if (!res.ok || !data) throw new PreviewError(`Deezer lookup failed (${res.status})`)
  if (data.error) {
    if (data.error.code === DEEZER_NO_DATA) return null
    // For example code 4: this server asked too often in the last few seconds.
    throw new PreviewError(`Deezer lookup failed (${data.error.code}: ${data.error.message})`)
  }
  return previewLink(data.preview)
}

/**
 * Accepts only https links to Deezer's own servers; anything else counts as no preview.
 * @param {unknown} value
 */
function previewLink(value) {
  // An empty string means Deezer has the song but no preview of it.
  if (typeof value !== 'string' || !value) return null
  let url
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || !/(^|\.)dzcdn\.net$/.test(url.hostname)) return null
  // The link is signed with its expiry time: hdnea=exp=<unix seconds>~acl=…~hmac=…
  const exp = Number(/(?:^|~)exp=(\d+)/.exec(url.searchParams.get('hdnea') ?? '')?.[1])
  return { url: url.href, expiresAt: exp ? exp * 1000 : Date.now() + 10 * 60_000 }
}
