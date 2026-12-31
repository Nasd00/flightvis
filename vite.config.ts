import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  optimizeDeps: {
    // MapLibre resolves its tile-parsing worker relative to its own module URL.
    // Pre-bundling rewrites that URL and the worker fails to start, so the
    // globe renders with no imagery. Serving it unbundled keeps the worker
    // resolvable in dev; the production build is unaffected.
    exclude: ['maplibre-gl'],
  },
})
