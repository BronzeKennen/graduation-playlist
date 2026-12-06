// Who may use the site. Guests get in only with an invite link (or its QR code).
// An invite lets a set number of people join, or any number, optionally until
// it expires, and the admin can disable it. Each browser that joins becomes a
// member, with its own songs and name, for as long as it keeps its guest cookie:
// disabling or expiring an invite only stops new people joining with it.
// Saved to disk so a restart keeps it. Server-only.
import { randomBytes, randomInt } from 'node:crypto'
import path from 'node:path'
import { existingGuestId, hashGuest } from './guards.js'
import { createQueue, DATA_DIR, readJson, writeJson } from './json-file.js'

const FILE = path.join(DATA_DIR, 'access.json')

/** The most people one invite can be for, short of no limit. */
export const MAX_INVITE_USES = 500
// For the whole party: stops a script that joins over and over with an
// unlimited invite from growing the file without end.
const MAX_MEMBERS = 1000

// Letters and digits that can't be mistaken for each other. 12 of them make
// about 59 bits: far too many to guess.
const CODE_CHARS = 'abcdefghjkmnpqrstuvwxyz23456789'
const CODE_LENGTH = 12
export const INVITE_CODE = /^[a-hjkmnp-z2-9]{12}$/

/**
 * @typedef {object} Invite
 * @property {string} id
 * @property {string} code the secret in its link: /join/<code>
 * @property {string} label what the admin calls it; guests never see it
 * @property {number | null} maxUses how many people can join with it; null for no limit
 * @property {string | null} expiresAt when it stops working (ISO time); null for never
 * @property {boolean} disabled
 * @property {string} createdAt
 */
/** @typedef {{ invite: string | null, joinedAt: string, name?: string }} Member invite is null for the admin's browser */
/** @typedef {'open' | 'disabled' | 'expired' | 'full'} InviteState */
/** @typedef {{ invites: Invite[], members: Map<string, Member> }} State members by hashed guest ID */

/** @type {State | null} */
let state = null

async function load() {
  if (state) return state
  const data = await readJson(FILE)
  /** @type {State} */
  const loaded = { invites: [], members: new Map() }
  for (const i of Array.isArray(data.invites) ? data.invites : []) {
    if (typeof i?.id !== 'string' || typeof i.code !== 'string') continue
    loaded.invites.push({
      id: i.id,
      code: i.code,
      label: typeof i.label === 'string' ? i.label : '',
      // Anything unreadable counts as full or expired, never as unlimited.
      maxUses: i.maxUses === null ? null : Number.isInteger(i.maxUses) && i.maxUses > 0 ? i.maxUses : 0,
      expiresAt: i.expiresAt === null ? null : String(i.expiresAt),
      disabled: i.disabled === true,
      createdAt: String(i.createdAt ?? ''),
    })
  }
  for (const [guest, m] of Object.entries(data.members ?? {})) {
    if (!/^[0-9a-f]{64}$/.test(guest) || !m || typeof m !== 'object') continue
    /** @type {Member} */
    const member = { invite: typeof m.invite === 'string' ? m.invite : null, joinedAt: String(m.joinedAt ?? '') }
    if (typeof m.name === 'string' && m.name) member.name = m.name
    loaded.members.set(guest, member)
  }
  state = loaded
  return state
}

const save = (/** @type {State} */ s) => writeJson(FILE, { invites: s.invites, members: Object.fromEntries(s.members) })
const serialize = createQueue()

/** @param {State} s @param {string} inviteId */
function usesOf(s, inviteId) {
  let uses = 0
  for (const member of s.members.values()) if (member.invite === inviteId) uses++
  return uses
}

/** @param {State} s @param {Invite} invite @returns {InviteState} */
function stateOf(s, invite) {
  if (invite.disabled) return 'disabled'
  if (invite.expiresAt !== null && !(Date.parse(invite.expiresAt) > Date.now())) return 'expired'
  if (invite.maxUses !== null && usesOf(s, invite.id) >= invite.maxUses) return 'full'
  if (s.members.size >= MAX_MEMBERS) return 'full'
  return 'open'
}

/** @param {State} s @param {string} code */
const findByCode = (s, code) => (INVITE_CODE.test(code) ? s.invites.find((invite) => invite.code === code) : undefined)

/**
 * Whether this browser has joined (or is the admin's). Never hands out a guest cookie.
 * @param {{ cookies: import('@sveltejs/kit').Cookies }} event
 */
export async function isMember({ cookies }) {
  const id = existingGuestId(cookies)
  return id !== null && (await load()).members.has(hashGuest(id))
}

/** What the invite link with this code would do right now. @param {string} code @returns {Promise<InviteState | 'unknown'>} */
export async function inviteState(code) {
  const s = await load()
  const invite = findByCode(s, code)
  return invite ? stateOf(s, invite) : 'unknown'
}

/**
 * Joins this browser to the party with an invite, if the invite still works.
 * @param {string} code @param {string} guestId
 * @returns {Promise<'joined' | 'member' | 'unknown' | Exclude<InviteState, 'open'>>} 'member' if it had joined already
 */
export function join(code, guestId) {
  return serialize(async () => {
    const s = await load()
    const guest = hashGuest(guestId)
    if (s.members.has(guest)) return 'member'
    const invite = findByCode(s, code)
    if (!invite) return 'unknown'
    const now = stateOf(s, invite)
    if (now !== 'open') return now
    s.members.set(guest, { invite: invite.id, joinedAt: new Date().toISOString() })
    await save(s)
    return 'joined'
  })
}

/** Lets the admin's browser use the playlist too, without an invite. @param {string} guestId */
export function addAdminMember(guestId) {
  return serialize(async () => {
    const s = await load()
    const guest = hashGuest(guestId)
    if (s.members.has(guest)) return
    s.members.set(guest, { invite: null, joinedAt: new Date().toISOString() })
    await save(s)
  })
}

/** The name this guest goes by, or null if they haven't picked one. @param {string} guestId */
export async function nameOf(guestId) {
  return (await load()).members.get(hashGuest(guestId))?.name ?? null
}

/** Looks up names by hashed guest ID (the way guest-songs.js records who added what). */
export async function nameLookup() {
  const { members } = await load()
  return (/** @type {string} */ guest) => members.get(guest)?.name ?? null
}

/**
 * Sets the name shown under a member's songs. Clean and check it first (names.js).
 * @param {string} guestId @param {string} name
 * @returns {Promise<boolean>} false if this browser isn't a member
 */
export function setName(guestId, name) {
  return serialize(async () => {
    const s = await load()
    const member = s.members.get(hashGuest(guestId))
    if (!member) return false
    if (member.name !== name) {
      member.name = name
      await save(s)
    }
    return true
  })
}

/** Every invite, newest first, with how many people joined with it and whether it still works. */
export async function listInvites() {
  const s = await load()
  return s.invites.map((invite) => ({ ...invite, uses: usesOf(s, invite.id), state: stateOf(s, invite) })).reverse()
}

/** @param {{ label: string, maxUses: number | null, expiresAt: string | null }} options */
export function createInvite({ label, maxUses, expiresAt }) {
  return serialize(async () => {
    const s = await load()
    let code
    do {
      code = ''
      for (let i = 0; i < CODE_LENGTH; i++) code += CODE_CHARS[randomInt(CODE_CHARS.length)]
    } while (s.invites.some((invite) => invite.code === code))
    /** @type {Invite} */
    const invite = { id: randomBytes(6).toString('hex'), code, label, maxUses, expiresAt, disabled: false, createdAt: new Date().toISOString() }
    s.invites.push(invite)
    await save(s)
    return invite
  })
}

/**
 * Disables an invite (nobody new can join with it) or enables it again.
 * @param {string} id @param {boolean} disabled @returns {Promise<Invite | null>} null if there's no such invite
 */
export function setInviteDisabled(id, disabled) {
  return serialize(async () => {
    const s = await load()
    const invite = s.invites.find((i) => i.id === id)
    if (!invite) return null
    if (invite.disabled !== disabled) {
      invite.disabled = disabled
      await save(s)
    }
    return invite
  })
}
