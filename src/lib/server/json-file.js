// Small JSON files in the app's data folder, next to the Spotify token:
// readable only by this user, and never half-written. Server-only.
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { TOKEN_FILE } from './token-store.js'

export const DATA_DIR = path.dirname(TOKEN_FILE)

/** The object saved in `file`: {} if there's none yet, or if it can't be read. @param {string} file @returns {Promise<Record<string, any>>} */
export async function readJson(file) {
  try {
    const data = JSON.parse(await readFile(file, 'utf8'))
    if (data && typeof data === 'object' && !Array.isArray(data)) return data
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') return {}
  }
  console.warn(`[data] ignoring unreadable ${file}`)
  return {}
}

/** Writes a file only this user can read, all at once. @param {string} file @param {unknown} data */
export async function writeJson(file, data) {
  await mkdir(DATA_DIR, { recursive: true, mode: 0o700 })
  await chmod(DATA_DIR, 0o700)
  const tmp = `${file}.${process.pid}.tmp`
  await writeFile(tmp, JSON.stringify(data), { mode: 0o600 })
  // On Windows a virus scanner or the search indexer can hold the old file open
  // for a moment, and then replacing it fails; trying again shortly works.
  for (let attempt = 1; ; attempt++) {
    try {
      return await rename(tmp, file)
    } catch (err) {
      const code = /** @type {NodeJS.ErrnoException} */ (err).code
      if (attempt === 5 || !(code === 'EPERM' || code === 'EACCES' || code === 'EBUSY')) throw err
      await new Promise((resolve) => setTimeout(resolve, 100 * attempt))
    }
  }
}

/**
 * Runs tasks one at a time, in the order they came, so each sees what the one
 * before it saved. A task that fails doesn't stop the ones after it.
 */
export function createQueue() {
  let last = Promise.resolve()
  /** @template T @param {() => Promise<T>} task @returns {Promise<T>} */
  return (task) => {
    const run = last.then(task, task)
    last = run.then(
      () => {},
      () => {},
    )
    return run
  }
}
