// The names guests go by: shown under the songs they add. Nicknames, so
// anything goes as long as the length is right. Used by the page and the server.

export const NAME_MIN = 4
export const NAME_MAX = 20
/** The most UTF-16 units a name can take, however few characters that is (emoji, stacked accents). */
export const NAME_MAX_UNITS = 80

const graphemes = typeof Intl !== 'undefined' && 'Segmenter' in Intl ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null

/** Characters as people count them: an emoji, or a letter with its accents, is one. @param {string} text */
export function nameLength(text) {
  return graphemes ? [...graphemes.segment(text)].length : [...text].length
}

/**
 * Tidies a name: line breaks, control characters and text-direction overrides
 * become spaces, and runs of spaces become one.
 * @param {unknown} raw
 */
export function cleanName(raw) {
  if (typeof raw !== 'string') return ''
  return raw
    .normalize('NFC')
    .replace(/[\p{Cc}‪-‮⁦-⁩]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
}

/** What's wrong with a cleaned name, or null if it's fine. @param {string} name */
export function nameProblem(name) {
  const length = name.length > NAME_MAX_UNITS ? Infinity : nameLength(name)
  if (length < NAME_MIN) return `Your name needs at least ${NAME_MIN} characters.`
  if (length > NAME_MAX) return `Your name can have at most ${NAME_MAX} characters.`
  return null
}
