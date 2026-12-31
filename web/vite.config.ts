import { defineConfig, type Plugin, type PreviewServer, type ViteDevServer } from 'vite'
import { offline } from './tools/offline.ts'

/**
 * Isolating the page lets the beat network use several cores. `credentialless` does it without asking the hosts of covers
 * and songs for a special header. Whatever serves the build has to send the same two.
 */
const isolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'credentialless',
}

/** Google's login window cannot answer an isolated page, so this one goes without (see `connectors/drive/line.ts`). */
function outsideIsolation(page: string): Plugin {
  const serve = ({ middlewares }: ViteDevServer | PreviewServer) => {
    middlewares.use((request, response, next) => {
      if (request.url?.split('?')[0].endsWith(page)) {
        const set = response.setHeader.bind(response)
        response.setHeader = (name, value) => (name in isolation ? response : set(name, value))
      }
      next()
    })
  }
  return { name: 'outside-isolation', configureServer: serve, configurePreviewServer: serve }
}

export default defineConfig({
  // The build runs from any folder of any site.
  base: './',
  build: { target: 'es2024', assetsInlineLimit: 0, rolldownOptions: { input: ['index.html', 'connect.html'] } },
  plugins: [outsideIsolation('/connect.html'), offline()],
  worker: { format: 'es' },
  server: { headers: isolation },
  preview: { headers: isolation },
  optimizeDeps: { exclude: ['onnxruntime-web'] },
})
