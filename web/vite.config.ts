import { defineConfig } from 'vite'

/**
 * Isolating the page lets the beat network use several cores. `credentialless` does it without asking the hosts of covers
 * and songs for a special header. Whatever serves the build has to send the same two.
 */
const isolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'credentialless',
}

export default defineConfig({
  // The build runs from any folder of any site.
  base: './',
  build: { target: 'es2024', assetsInlineLimit: 0 },
  worker: { format: 'es' },
  server: { headers: isolation },
  preview: { headers: isolation },
  optimizeDeps: { exclude: ['onnxruntime-web'] },
})
