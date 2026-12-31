import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'

import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

const require = createRequire(import.meta.url)

/**
 * Ship MapLibre's tile-parsing worker with the production build.
 *
 * MapLibre resolves its worker as `new URL('./maplibre-gl-worker.mjs',
 * import.meta.url)`. Vite rewrites `import.meta.url` to the emitting chunk's
 * own URL, so a bundled app asks for `/assets/maplibre-gl-worker.mjs` — a file
 * Vite has no reason to emit, because nothing imports it statically.
 *
 * The failure is quiet in the worst way: a dev server and a static host both
 * answer that path with the SPA fallback, so the request returns 200 with
 * `Content-Type: text/html`. Nothing 404s. The worker simply fails to parse,
 * and because every GeoJSON source and vector tile is parsed in that worker,
 * the basemap still renders while the route silently does not.
 *
 * The worker is self-contained in v6 (no top-level imports), so copying it
 * beside the entry chunk is the whole fix.
 */
function maplibreWorker(): Plugin {
  const workerPath = require.resolve('maplibre-gl/dist/maplibre-gl-worker.mjs')
  return {
    name: 'flightvis:maplibre-worker',
    apply: 'build',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'assets/maplibre-gl-worker.mjs',
        source: readFileSync(workerPath),
      })
    },
  }
}

export default defineConfig({
  plugins: [react(), maplibreWorker()],
  optimizeDeps: {
    // In dev, pre-bundling rewrites the same worker URL and the worker fails to
    // start, so the globe renders with no imagery. Serving MapLibre unbundled
    // keeps the worker resolvable. This covers dev only — the production build
    // is handled by the plugin above.
    exclude: ['maplibre-gl'],
  },
})
