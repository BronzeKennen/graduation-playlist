// SvelteKit 3 only exposes environment variables declared here. Values come
// from .env (or the real environment); import them from '$app/env/private'.
import { defineEnvVars } from '@sveltejs/kit/env'

/** @param {string} name */
const required = (name) => (/** @type {string | undefined} */ value) => {
  if (!value?.trim()) throw new Error(`${name} is missing; set it in .env (see .env.example)`)
  return value.trim()
}

/** Optional secret; when set it must be at least `min` characters. */
const optionalSecret = (/** @type {string} */ name, /** @type {number} */ min) => (/** @type {string | undefined} */ value) => {
  const v = value?.trim()
  if (!v) return undefined
  if (v.length < min) throw new Error(`${name} must be at least ${min} characters`)
  return v
}

// A playlist link (open.spotify.com/playlist/<id>?si=..., optionally /intl-xx/), a
// spotify:playlist:<id> URI, or the bare 22-character ID.
const PLAYLIST = /^(?:https:\/\/open\.spotify\.com\/(?:intl-[a-z-]+\/)?playlist\/|spotify:playlist:)?([0-9A-Za-z]{22})(?:[?#].*)?$/

export const variables = defineEnvVars({
  SPOTIFY_CLIENT_ID: {
    description: 'Client ID of the Spotify app (developer.spotify.com/dashboard)',
    schema: required('SPOTIFY_CLIENT_ID'),
  },
  SPOTIFY_CLIENT_SECRET: {
    description: 'Client secret of the Spotify app; server-only, never sent to the browser',
    schema: required('SPOTIFY_CLIENT_SECRET'),
  },
  SPOTIFY_MARKET: {
    description: 'Optional ISO country code (e.g. GR) to limit results to tracks playable there',
    schema: (value) => {
      const v = value?.trim().toUpperCase()
      if (!v) return undefined
      if (!/^[A-Z]{2}$/.test(v)) throw new Error('SPOTIFY_MARKET must be a 2-letter country code, e.g. GR')
      return v
    },
  },

  // The rest are placeholders: until they are set, search works and adding is off.
  SPOTIFY_PLAYLIST_ID: {
    description: 'The party playlist: its link or ID. Must be public and owned by the party account',
    schema: (value) => {
      const v = value?.trim()
      if (!v) return undefined
      const match = PLAYLIST.exec(v)
      if (!match) throw new Error('SPOTIFY_PLAYLIST_ID must be a playlist link (https://open.spotify.com/playlist/...) or its 22-character ID')
      return match[1]
    },
  },
  SPOTIFY_REDIRECT_URI: {
    description: 'Where Spotify sends the one-time login back to; must match the dashboard exactly. Online: https://<your domain>/callback',
    schema: (value) => {
      const v = value?.trim() || 'http://127.0.0.1:5173/callback'
      let url
      try {
        url = new URL(v)
      } catch {
        throw new Error('SPOTIFY_REDIRECT_URI must be a full URL')
      }
      // Spotify takes https anywhere, and plain http only on a loopback address.
      const loopback = url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname)
      if ((!loopback && url.protocol !== 'https:') || url.pathname !== '/callback') {
        throw new Error('SPOTIFY_REDIRECT_URI must be https://<your domain>/callback, or http://127.0.0.1:<port>/callback')
      }
      return v
    },
  },
  ADMIN_PASSCODE: {
    description: 'Needed to connect or disconnect the party account at /connect',
    schema: optionalSecret('ADMIN_PASSCODE', 12),
  },
  PARTY_PASSCODE: {
    description: 'Optional: guests must enter this to add songs',
    schema: optionalSecret('PARTY_PASSCODE', 4),
  },
})
