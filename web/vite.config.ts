import { readFileSync } from 'node:fs'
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

/** The example plugin goes along as it is, so that it can be installed from the app itself. */
function examplePlugin(folder: string): Plugin {
  return {
    name: 'example-plugin',
    apply: 'build',
    generateBundle() {
      for (const file of ['plugin.json', 'plugin.js'])
        this.emitFile({ type: 'asset', fileName: `${folder}/${file}`, source: readFileSync(`${folder}/${file}`, 'utf8') })
    },
  }
}

/** For the odd host that refuses files it has never heard of: the beat network travels inside the code (MODEL_INSIDE=1). */
const MODEL_INSIDE = process.env.MODEL_INSIDE === '1'

export default defineConfig({
  define: { __VERSION__: JSON.stringify(JSON.parse(readFileSync('package.json', 'utf8')).version) },
  // The build runs from any folder of any site.
  base: './',
  build: {
    target: 'es2024',
    assetsInlineLimit: (file) => MODEL_INSIDE && file.endsWith('.onnx'),
    rolldownOptions: { input: ['index.html', 'connect.html', 'sumar.html'] },
  },
  plugins: [outsideIsolation('/connect.html'), examplePlugin('plugins/subsonic'), offline()],
  worker: { format: 'es' },
  server: { headers: isolation },
  preview: { headers: isolation },
  optimizeDeps: { exclude: ['onnxruntime-web'] },
})
