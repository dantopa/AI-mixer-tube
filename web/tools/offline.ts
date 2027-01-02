import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import type { Plugin } from 'vite'

/** Built files that only some people need: they are kept the first time they are used, not up front. */
const LATER = [/latin-ext/, /tape\.worker/, /(connect|sumar)\.html$/, /^plugins\//, /^\.well-known\//]

/**
 * Writes the service worker (`src/offline/worker.js`) with the names of everything this build is made of, so that the app
 * opens and mixes without a connection. A new build has a new list, and so is a new version.
 */
export function offline(): Plugin {
  return {
    name: 'offline',
    apply: 'build',
    enforce: 'post',
    generateBundle(_, bundle) {
      const own = readdirSync('public', { recursive: true, withFileTypes: true })
        .filter((f) => f.isFile())
        .map((f) => `${f.parentPath}/${f.name}`.replace(/^public\//, ''))
      const files = [...Object.keys(bundle), ...own].filter((f) => !f.endsWith('.map') && !LATER.some((r) => r.test(f))).sort()
      const page = bundle['index.html']
      const seen = createHash('sha256')
        .update(files.join('\n'))
        .update(page?.type === 'asset' ? page.source : '')
      // The names of what the build makes change with what is inside; those of the files in public/ do not.
      for (const f of own) seen.update(readFileSync(`public/${f}`))
      const version = seen.digest('hex').slice(0, 12)
      const source = readFileSync('src/offline/worker.js', 'utf8')
        .replace("'__VERSION__'", JSON.stringify(version))
        .replace("['__FILES__']", JSON.stringify(files.map((f) => (f === 'index.html' ? './' : `./${f}`))))
      this.emitFile({ type: 'asset', fileName: 'sw.js', source })
    },
  }
}
