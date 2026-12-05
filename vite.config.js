import adapter from '@sveltejs/adapter-node'
import { sveltekit } from '@sveltejs/kit/vite'
import { defineConfig } from 'vite'

export default defineConfig({
  // SvelteKit 3 takes its config here; svelte.config.js is no longer read.
  // `npm run build` makes a standalone Node server in build/; `npm start` runs it.
  plugins: [sveltekit({ adapter: adapter() })],
  // Only for `npm run dev`; the built server takes HOST and PORT from .env.
  server: {
    // Listen on all interfaces so other machines on the LAN can reach it.
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
    fs: {
      deny: [
        // Vite's defaults (setting `deny` replaces them).
        '.env',
        '.env.*',
        '*.{crt,pem}',
        '**/.git/**',
        // In dev, SvelteKit writes the env values (client secret, passcodes) to
        // these files. Only server code reads them; never serve them to browsers.
        '**/.svelte-kit/generated/*/env/config.js',
        '**/.svelte-kit/generated/*/env/private/**',
        '**/.svelte-kit/generated/*/env/public/server.js',
      ],
    },
  },
})
