// What guests did: which songs each one added (up to MAX_SONGS_PER_GUEST, and
// only those can they remove) and their votes on everyone else's songs.
// Saved to disk so a restart keeps it. Server-only.
import path from 'node:path'
import { nameLookup, setName } from './access.js'
import { hashGuest } from './guards.js'
import { createQueue, DATA_DIR, readJson, writeJson } from './json-file.js'
import { addTrack, getPlaylistSongs, removeTrack, UnavailableError } from './playlist.js'
import { getTrack } from './spotify.js'

export const MAX_SONGS_PER_GUEST = 5

const ADDED_FILE = path.join(DATA_DIR, 'guest-songs.json')
const VOTES_FILE = path.join(DATA_DIR, 'votes.json')

/** @typedef {1 | -1} Vote */
/**
 * @typedef {import('./playlist.js').Song & { mine: boolean, addedBy: string | null, votes: number, myVote: Vote | 0 }} PlaylistSong
 * addedBy: the name of the guest who added it, if they have one
 */
/** @typedef {{ songs: PlaylistSong[], mineCount: number, name: string | null }} View name: the one this guest goes by */
/**
 * @typedef {object} State
 * @property {Map<string, { guest: string, addedAt: string }>} added track ID → who added it
 * @property {Map<string, Map<string, Vote>>} votes track ID → guest → their vote
 */

/** @type {State | null} */
let state = null

async function load() {
  if (state) return state
  /** @type {State} */
  const loaded = { added: new Map(), votes: new Map() }
  for (const [id, record] of Object.entries(await readJson(ADDED_FILE))) {
    if (typeof record?.guest === 'string') loaded.added.set(id, { guest: record.guest, addedAt: String(record.addedAt ?? '') })
  }
  for (const [id, byGuest] of Object.entries(await readJson(VOTES_FILE))) {
    /** @type {Map<string, Vote>} */
    const ballots = new Map()
    for (const [guest, vote] of Object.entries(byGuest ?? {})) if (vote === 1 || vote === -1) ballots.set(guest, vote)
    if (ballots.size) loaded.votes.set(id, ballots)
  }
  state = loaded
  return state
}

const saveAdded = (/** @type {State} */ s) => writeJson(ADDED_FILE, Object.fromEntries(s.added))
const saveVotes = (/** @type {State} */ s) =>
  writeJson(VOTES_FILE, Object.fromEntries([...s.votes].map(([id, ballots]) => [id, Object.fromEntries(ballots)])))

/** Deletes the entries of songs that aren't in `keep`; true if there were any. @param {Map<string, unknown>} map @param {Set<string>} keep */
function forget(map, keep) {
  let changed = false
  for (const id of map.keys()) {
    if (!keep.has(id)) {
      map.delete(id)
      changed = true
    }
  }
  return changed
}

/**
 * The playlist as this guest sees it: which songs are theirs, who added each
 * song, each song's score (up votes minus down votes) and their own vote. Also
 * forgets songs that left the playlist (e.g. removed in the Spotify app), which
 * frees their owner's slot and drops their votes.
 * @param {State} s @param {string} guest
 * @returns {Promise<View>}
 */
async function view(s, guest) {
  const nameOf = await nameLookup()
  const name = nameOf(guest)
  let songs
  try {
    songs = await getPlaylistSongs()
  } catch (err) {
    if (err instanceof UnavailableError) return { songs: [], mineCount: 0, name }
    throw err
  }
  const onPlaylist = new Set(songs.map((song) => song.id))
  if (forget(s.added, onPlaylist)) await saveAdded(s)
  if (forget(s.votes, onPlaylist)) await saveVotes(s)

  const marked = songs.map((song) => {
    const adder = s.added.get(song.id)?.guest
    const ballots = s.votes.get(song.id)
    let votes = 0
    for (const vote of ballots?.values() ?? []) votes += vote
    return { ...song, mine: adder === guest, addedBy: adder ? nameOf(adder) : null, votes, myVote: ballots?.get(guest) ?? 0 }
  })
  return { songs: marked, mineCount: marked.filter((song) => song.mine).length, name }
}

// One guest action at a time, so two quick adds can't both take the last slot.
const serialize = createQueue()

/** The playlist, with this guest's own songs and votes marked. @param {string} guestId */
export function viewFor(guestId) {
  return serialize(async () => view(await load(), hashGuest(guestId)))
}

/** How many songs each guest has on the playlist, by hashed guest ID, as last seen. Doesn't ask Spotify. */
export function songCounts() {
  return serialize(async () => {
    /** @type {Map<string, number>} */
    const counts = new Map()
    for (const { guest } of (await load()).added.values()) counts.set(guest, (counts.get(guest) ?? 0) + 1)
    return counts
  })
}

/**
 * Adds a song for this guest if it isn't on the playlist yet, they haven't used
 * their MAX_SONGS_PER_GUEST, and they have a name to show under it.
 * @param {string} guestId @param {string} trackId
 * @param {string} [name] becomes the guest's name first; clean and check it beforehand (names.js)
 * @returns {Promise<View & { result: 'added' | 'duplicate' | 'full' | 'needsName' | 'unknown' }>}
 */
export function addFor(guestId, trackId, name) {
  return serialize(async () => {
    const s = await load()
    const guest = hashGuest(guestId)
    if (name) await setName(guestId, name)
    const before = await view(s, guest)
    // Already there: it stays credited to whoever added it, and costs this guest nothing.
    if (before.songs.some((song) => song.id === trackId)) return { result: 'duplicate', ...before }
    if (before.mineCount >= MAX_SONGS_PER_GUEST) return { result: 'full', ...before }
    if (!before.name) return { result: 'needsName', ...before }

    const track = await getTrack(trackId)
    if (!track) return { result: 'unknown', ...before }

    const { added } = await addTrack(track)
    if (added) {
      s.added.set(trackId, { guest, addedAt: new Date().toISOString() })
      await saveAdded(s)
    }
    return { result: added ? 'added' : 'duplicate', ...(await view(s, guest)) }
  })
}

/**
 * Removes a song from the playlist, only if this guest added it.
 * @param {string} guestId @param {string} trackId
 * @returns {Promise<View & { removed: boolean }>}
 */
export function removeFor(guestId, trackId) {
  return serialize(async () => {
    const s = await load()
    const guest = hashGuest(guestId)
    if (s.added.get(trackId)?.guest !== guest) return { removed: false, ...(await view(s, guest)) }

    await removeTrack(trackId)
    s.added.delete(trackId)
    await saveAdded(s)
    // view() drops the song's votes, now that it's off the playlist.
    return { removed: true, ...(await view(s, guest)) }
  })
}

/**
 * Sets this guest's vote on a song that's on the playlist and that they didn't add:
 * 1 (up), -1 (down) or 0 (take the vote back). One vote per guest per song.
 * @param {string} guestId @param {string} trackId @param {Vote | 0} vote
 * @returns {Promise<View & { result: 'voted' | 'missing' | 'own' }>}
 */
export function voteFor(guestId, trackId, vote) {
  return serialize(async () => {
    const s = await load()
    const guest = hashGuest(guestId)
    // Unlike view(), this throws UnavailableError when the playlist is off.
    const songs = await getPlaylistSongs()
    if (!songs.some((song) => song.id === trackId)) return { result: 'missing', ...(await view(s, guest)) }
    if (s.added.get(trackId)?.guest === guest) return { result: 'own', ...(await view(s, guest)) }

    const ballots = s.votes.get(trackId) ?? new Map()
    if ((ballots.get(guest) ?? 0) !== vote) {
      if (vote === 0) ballots.delete(guest)
      else ballots.set(guest, vote)
      if (ballots.size) s.votes.set(trackId, ballots)
      else s.votes.delete(trackId)
      await saveVotes(s)
    }
    return { result: 'voted', ...(await view(s, guest)) }
  })
}
