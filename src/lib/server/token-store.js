// Keeps the party account's refresh token on disk. Server-only.
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

// Outside the project folder on purpose: the dev server serves files from the
// project, so the token must never live there.
export const TOKEN_FILE = path.join(os.homedir(), '.graduation-playlist', 'spotify-token.json')

/**
 * @typedef {{ refresh_token: string, account_id: string, scope: string, saved_at: string }} StoredToken
 */

/** @returns {Promise<StoredToken | null>} */
export async function loadToken() {
  let text
  try {
    text = await readFile(TOKEN_FILE, 'utf8')
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') return null
    throw err
  }
  try {
    const data = JSON.parse(text)
    if (typeof data?.refresh_token === 'string' && typeof data?.account_id === 'string') return data
  } catch {
    // fall through: treat a damaged file as "not connected"
  }
  console.warn(`[token-store] ignoring unreadable ${TOKEN_FILE}; reconnect at /connect`)
  return null
}

/** Writes the token readable by this user only (folder 700, file 600). @param {StoredToken} data */
export async function saveToken(data) {
  const dir = path.dirname(TOKEN_FILE)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await chmod(dir, 0o700)
  // Write then rename, so a crash never leaves half a file.
  const tmp = `${TOKEN_FILE}.${process.pid}.tmp`
  await writeFile(tmp, JSON.stringify(data), { mode: 0o600 })
  await rename(tmp, TOKEN_FILE)
}

export async function deleteToken() {
  await rm(TOKEN_FILE, { force: true })
}
