import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { gzipSync } from 'node:zlib'
import type { Browser, Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Booth } from '../../src/app/booth.ts'
import { playSong } from '../fixtures/band.ts'
import { serve, Stage, wavFile } from './stage.ts'

declare global {
  interface Window {
    booth: Booth
  }
}

const TYPES: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.json': 'application/json',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
}

/** The plainest static host there is: files and their type, no other header but how long to keep them. */
async function host(folder: () => string, { maxAge = 0, gzip = false } = {}) {
  /** How many times each file has been asked for. */
  const asked = new Map<string, number>()
  const server = http.createServer((q, r) => {
    const path = decodeURIComponent(q.url!.split('?')[0])
    asked.set(path, (asked.get(path) ?? 0) + 1)
    const file = join(folder(), path.endsWith('/') ? `${path}index.html` : path)
    if (!existsSync(file) || !statSync(file).isFile()) return void r.writeHead(404).end()
    r.writeHead(200, {
      'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
      'cache-control': maxAge ? `max-age=${maxAge}` : 'no-cache',
      ...(gzip && { 'content-encoding': 'gzip' }),
    }).end(gzip ? gzipSync(readFileSync(file), { level: 1 }) : readFileSync(file))
  })
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening))
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    asked,
    close: () => {
      server.closeAllConnections()
      server.close()
    },
  }
}

/** Until the browser has kept the whole app. */
const kept = (page: Page) =>
  page.evaluate(async () => {
    const { active, waiting, installing } = await navigator.serviceWorker.ready
    const worker = active ?? waiting ?? installing!
    if (worker.state !== 'activated')
      await new Promise<void>((done) => worker.addEventListener('statechange', () => worker.state === 'activated' && done()))
  })

let app: { url: string; browser: Browser; stop: () => Promise<void> }
beforeAll(async () => {
  // Builds it, too.
  app = await serve()
})
afterAll(() => app?.stop())

describe('on any host', () => {
  it('works on the first visit and on the next ones without a single special header', async () => {
    const plain = await host(() => 'dist')
    try {
      const stage = await Stage.open(app.browser, plain.url)
      const { page } = stage
      const song = wavFile(
        'sola.wav',
        playSong({
          bpm: 95,
          seed: 9,
          arrangement: [
            ['intro', 8],
            ['chorus', 8],
          ],
        }),
      )
      const plays = async () => {
        await stage.choose([song])
        await page.getByRole('button', { name: 'Play', exact: true }).click()
        await page.waitForFunction(() => window.booth.heard() > 44_100 && window.booth.analysisOf(window.booth.songs.value[0].id), null, {
          timeout: 45_000,
        })
      }
      expect(await page.evaluate(() => crossOriginIsolated)).toBe(false)
      await plays()
      await kept(page)
      // From now on it is the kept copy that opens, isolated by itself: its threads have to start as well.
      await page.evaluate(() => window.booth.clear())
      await page.waitForTimeout(600)
      await page.reload()
      expect(await page.evaluate(() => crossOriginIsolated)).toBe(true)
      await plays()
      expect(stage.complaints).toEqual([])
      await stage.close()
    } finally {
      plain.close()
    }
  }, 90_000)

  it('downloads nothing twice: what the page has brought is kept for the days without a connection', async () => {
    // Squeezed, as every real host does: a browser does not keep a file as big as the network's engine is without it.
    const theirs = await host(() => 'dist', { maxAge: 600, gzip: true })
    try {
      const stage = await Stage.open(app.browser, theirs.url)
      const { page } = stage
      // It listens while the app is still being kept, so that both want the beat network at once.
      await stage.choose([wavFile('corta.wav', playSong({ bpm: 95, seed: 9, arrangement: [['chorus', 8]] }))])
      await page.waitForFunction(() => window.booth.songs.value.some((s) => window.booth.analysisOf(s.id)), null, { timeout: 45_000 })
      await kept(page)
      const heavy = [...theirs.asked].filter(([path]) => path.startsWith('/assets/'))
      expect(heavy.length).toBeGreaterThan(10)
      expect(heavy.filter(([, times]) => times > 1)).toEqual([])
      await stage.close()
    } finally {
      theirs.close()
    }
  }, 60_000)

  it('takes whoever comes to add a source to the app of today, whatever copy the browser keeps', async () => {
    const before = mkdtempSync(join(tmpdir(), 'bagracho-v0-'))
    cpSync('dist', before, { recursive: true })
    // One from before those links existed.
    writeFileSync(
      join(before, 'index.html'),
      `<!doctype html><title>La de antes</title><script>navigator.serviceWorker.register('./sw.js')</script>`,
    )
    writeFileSync(join(before, 'sw.js'), readFileSync('dist/sw.js', 'utf8').replace(/VERSION = "[^"]+"/, 'VERSION = "the one before"'))
    let folder = before
    const theirs = await host(() => folder)
    try {
      const context = await app.browser.newContext()
      const page = await context.newPage()
      await page.goto(theirs.url)
      await kept(page)
      folder = 'dist'
      const link = '#sumar=http%3A%2F%2F127.0.0.1%3A1%2Fclave%2Fplugin.json'
      await page.goto(`${theirs.url}${link}`)
      expect(await page.title()).toBe('La de antes')
      await page.goto(`${theirs.url}sumar.html${link}`)
      await page.getByRole('heading', { name: 'Una fuente nueva' }).waitFor()
      expect(page.url()).toBe(theirs.url)
      await context.close()
    } finally {
      theirs.close()
    }
  })

  it('opens after an update, even if the browser still holds the page of the old one', async () => {
    const [one, two] = [mkdtempSync(join(tmpdir(), 'bagracho-v1-')), mkdtempSync(join(tmpdir(), 'bagracho-v2-'))]
    for (const folder of [one, two]) cpSync('dist', folder, { recursive: true })
    // The second is the same app with another name for its main script, as any change in the code gives it.
    const main = readdirSync(join(two, 'assets')).find((f) => /^index-.*\.js$/.test(f))!
    const renamed = main.replace(/-[^-]{8}\.js$/, '-NEWNEW22.js')
    renameSync(join(two, 'assets', main), join(two, 'assets', renamed))
    for (const file of ['index.html', 'sw.js']) {
      const text = readFileSync(join(two, file), 'utf8').replaceAll(main, renamed)
      writeFileSync(join(two, file), text.replace(/VERSION = "[^"]+"/, 'VERSION = "the next one"'))
    }
    let folder = one
    const slow = await host(() => folder, { maxAge: 600 })
    try {
      const context = await app.browser.newContext()
      let page = await context.newPage()
      await page.goto(slow.url)
      await page.waitForFunction(() => window.booth)
      await kept(page)
      folder = two
      await page.reload()
      await page.waitForFunction(() => window.booth)
      // With nothing going on, the new one takes its place by itself.
      await expect
        .poll(
          () =>
            page
              .locator('script[type=module]')
              .getAttribute('src')
              .catch(() => ''),
          { timeout: 20_000 },
        )
        .toContain(renamed)
      await page.waitForFunction(() => window.booth)
      await page.close()
      // By the next visit the browser's own cache has expired.
      page = await context.newPage()
      const devtools = await context.newCDPSession(page)
      await devtools.send('Network.clearBrowserCache')
      const missing: string[] = []
      page.on('response', (r) => r.status() >= 400 && missing.push(r.url()))
      await page.goto(slow.url)
      await page.waitForFunction(() => window.booth, null, { timeout: 8000 })
      expect(await page.locator('script[type=module]').getAttribute('src')).toContain(renamed)
      expect(missing).toEqual([])
      await context.close()
    } finally {
      slow.close()
    }
  })
})
