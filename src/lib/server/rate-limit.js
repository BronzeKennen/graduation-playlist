/**
 * In-memory sliding-window limiter, keyed by guest (limitKey() in guards.js) or
 * by client address. It forgets everything on restart, which is fine for one party.
 * @param {{ windowMs: number, max: number, maxKeys?: number }} options
 */
export function createRateLimiter({ windowMs, max, maxKeys = 1000 }) {
  /** @type {Map<string, number[]>} */
  const hits = new Map()

  /** @param {string} key @param {number} now */
  function recent(key, now) {
    const list = (hits.get(key) ?? []).filter((t) => now - t < windowMs)
    if (list.length) hits.set(key, list)
    else hits.delete(key)
    return list
  }

  return {
    /** Seconds until `key` may act again; 0 when it may act now. @param {string} key */
    blocked(key) {
      const now = Date.now()
      const list = recent(key, now)
      return list.length < max ? 0 : Math.ceil((list[0] + windowMs - now) / 1000)
    },
    /** Records one action by `key`. @param {string} key */
    hit(key) {
      const now = Date.now()
      const list = recent(key, now)
      list.push(now)
      hits.delete(key)
      hits.set(key, list)
      if (hits.size > maxKeys) hits.delete(/** @type {string} */ (hits.keys().next().value))
    },
  }
}
