import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core'
import { build, createServer, preview, type PreviewServer, type ViteDevServer } from 'vite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Library } from '../../src/app/library.ts'
import type { LibraryExtras } from '../../src/sources/index.ts'
import { PASSWORD, startSubsonic, USER } from '../sources/plugins-subsonic-server.ts'

/**
 * What only a real browser can tell about the sources layer: its database, its private files, and the way out of the
 * isolation to talk to Google (here, somebody dressed up as Google).
 */
declare global {
  interface Window {
    library: Library & LibraryExtras
    /** Opens a song as the booth does and decodes it. */
    play: (id: string, audio?: string) => Promise<{ audio: string; source: string; notice?: string; seconds: number }>
    lastPick: Promise<string[]>
  }
}

const TOKEN = 'ya29.e2e-secret-token'
const fixture = (name: string) => join(import.meta.dirname, '../sources/files', name)

const LAB = `<!doctype html><title>lab</title><input id="files" type="file" multiple><button id="drive">Drive</button><script type="module">
import { openLibrary } from '/src/sources/index.ts'
const library = await openLibrary()
let decoder
window.play = async (id, audio) => {
  const deck = await library.openForDeck(id, { audio, neighbours: [], signal: new AbortController().signal })
  decoder ??= new OfflineAudioContext(2, 1, 44100)
  const { duration } = await decoder.decodeAudioData(library.unseal(deck))
  return { audio: deck.audio, source: deck.source, notice: deck.notice, seconds: duration }
}
document.getElementById('drive').onclick = () => { window.lastPick = library.pick('drive').then((t) => t.map((x) => x.id)) }
window.library = library
</script>`

let server: ViteDevServer
let browser: Browser
let url: string

beforeAll(async () => {
  Object.assign(process.env, { VITE_GOOGLE_CLIENT_ID: '4242-e2e.apps.googleusercontent.com', VITE_GOOGLE_API_KEY: 'e2e-key' })
  server = await createServer({
    logLevel: 'error',
    // Nobody reloads the page in the middle of a test because a file was saved.
    server: { port: 0, hmr: false, watch: null },
    optimizeDeps: { include: ['mediabunny'] },
    plugins: [
      {
        name: 'lab',
        configureServer: ({ middlewares, config, transformIndexHtml }) => {
          middlewares.use('/lab', (_, response) => {
            for (const [name, value] of Object.entries(config.server.headers)) if (value) response.setHeader(name, value)
            response.setHeader('content-type', 'text/html')
            void transformIndexHtml('/lab', LAB).then((html) => response.end(html))
          })
        },
      },
    ],
  })
  await server.listen()
  url = server.resolvedUrls!.local[0]
  browser = await chromium.launch()
})
afterAll(async () => {
  await browser?.close()
  await server?.close()
  delete process.env.VITE_GOOGLE_CLIENT_ID
  delete process.env.VITE_GOOGLE_API_KEY
})

async function lab(context: BrowserContext): Promise<{ page: Page; complaints: string[] }> {
  const page = await context.newPage()
  const complaints: string[] = []
  page.on('pageerror', (e) => complaints.push(e.message))
  await page.goto(`${url}lab`)
  await page.waitForFunction(() => window.library)
  return { page, complaints }
}

describe('the person’s own files, in a real browser', () => {
  it('are there after closing and opening again, covers and all, with the very same bytes', async () => {
    const context = await browser.newContext()
    const { page, complaints } = await lab(context)
    await page.setInputFiles('#files', ['tagged.mp3', 'clip.mp4', 'old.wma', 'bare.wav'].map(fixture))
    const added = await page.evaluate(async () => {
      const { tunes, refused } = await window.library.addFiles([...document.querySelector<HTMLInputElement>('#files')!.files!])
      const before = await Promise.all(tunes.map((t) => window.play(t.id)))
      // The heard measure and a choice, to find them again later.
      window.library.heard(tunes[0].id, { bpm: 95 })
      window.library.choose(tunes[0].id, 'artist', window.library.sources()[0].id)
      await window.library.settled()
      return { tunes, refused, before }
    })
    expect(added.tunes.map((t) => [t.title, t.version, t.artist])).toEqual([
      ['Bombón asesino', 'En vivo', 'Los Palmeras'],
      ['Clip', undefined, ''],
      ['bare', undefined, ''],
    ])
    expect(added.refused).toEqual([{ name: 'old.wma', why: 'este navegador no entiende WMA. Pasalo a MP3 y lo agarro' }])
    for (const b of added.before) expect(b.seconds).toBeGreaterThan(0.4)

    // The copies are written in the background; until they are, it says so.
    await page.waitForFunction(() => !window.library.sources()[0].detail?.includes('Copiando'))
    await page.close()
    const { page: later } = await lab(context)
    const again = await later.evaluate(
      async ({ ids, audios }) => {
        const cover = new Image()
        // It comes from the disk: nothing at first, and then the library says that something changed.
        while (!window.library.tune(ids[0])?.cover) await new Promise<void>((r) => window.library.onChange(r))
        cover.src = window.library.tune(ids[0])!.cover!
        await cover.decode()
        return {
          recent: window.library.recent(10).length,
          chosenFor: window.library.tune(ids[0])!.offers[0].chosenFor,
          cover: cover.naturalWidth,
          after: await Promise.all(ids.map((id, i) => window.play(id, audios[i]))),
        }
      },
      { ids: added.tunes.map((t) => t.id), audios: added.before.map((b) => b.audio) },
    )
    expect(again).toMatchObject({ recent: 3, chosenFor: 'artist', cover: 8 })
    expect(again.after.map((a) => a.audio)).toEqual(added.before.map((b) => b.audio))
    expect(complaints).toEqual([])
    await context.close()
  })

  it('are opened where they are when the browser remembers them, without a copy', async () => {
    const context = await browser.newContext()
    const { page } = await lab(context)
    const bytes = [...readFileSync(fixture('tagged.flac'))]
    const id = await page.evaluate(async (data) => {
      // A handle like the ones the system's dialog gives: a headless browser has no dialogs.
      const handle = await (await navigator.storage.getDirectory()).getFileHandle('Olvídala.flac', { create: true })
      const out = await handle.createWritable()
      await out.write(new Uint8Array(data))
      await out.close()
      Object.assign(window, { showOpenFilePicker: async () => [handle] })
      const [t] = await window.library.pick('local')
      await window.library.settled()
      return t.id
    }, bytes)
    await page.reload()
    await page.waitForFunction(() => window.library)
    const found = await page.evaluate(
      async (id) => ({
        ...(await window.play(id)),
        state: window.library.sources()[0].state,
        detail: window.library.sources()[0].detail,
      }),
      id,
    )
    expect(found).toMatchObject({ source: 'local', state: 'ready' })
    expect(found.detail).toBeUndefined()
    await context.close()
  })

  it('say so when the browser does not let them be written down', async () => {
    const context = await browser.newContext()
    const { page } = await lab(context)
    await page.setInputFiles('#files', fixture('bare.wav'))
    const trouble = await page.evaluate(async () => {
      IDBObjectStore.prototype.put = () => {
        throw new DOMException('full', 'QuotaExceededError')
      }
      const { tunes } = await window.library.addFiles([...document.querySelector<HTMLInputElement>('#files')!.files!])
      await window.library.settled()
      return { said: window.library.trouble(), plays: (await window.play(tunes[0].id)).seconds > 0 }
    })
    expect(trouble).toEqual({ said: expect.stringContaining('No pude guardar'), plays: true })
    await context.close()
  })
})

/** Google's two libraries, its login window and its file chooser, reduced to how they talk to the page that uses them. */
async function dressUpAsGoogle(context: BrowserContext): Promise<{ asked: string[] }> {
  const asked: string[] = []
  const html = (body: string) => ({ contentType: 'text/html', body })
  const script = (body: string) => ({ contentType: 'text/javascript', body })
  await context.route('https://accounts.google.com/gsi/client', (r) =>
    r.fulfill(
      script(`(window.google ??= {}).accounts = { oauth2: {
        hasGrantedAllScopes: (r, scope) => r.scope === scope,
        initTokenClient: (o) => ({ requestAccessToken: () => {
          addEventListener('message', (e) => e.origin === 'https://accounts.google.com' && o.callback({ access_token: e.data, expires_in: 3599, scope: o.scope }), { once: true })
          if (!open('https://accounts.google.com/login', 'g', 'popup')) o.error_callback({ type: 'popup_failed_to_open' })
        } }) } }`),
    ),
  )
  // The real one also answers whoever opened it. From an isolated page there would be nobody there.
  await context.route('https://accounts.google.com/login', (r) =>
    r.fulfill(html(`<button onclick="opener.postMessage('${TOKEN}', '*'); close()">Permitir</button>`)),
  )
  await context.route('https://apis.google.com/js/api.js', (r) =>
    r.fulfill(
      script(`window.gapi = { load: (_, o) => {
        class DocsView { setMimeTypes(t) { this.types = t; return this } setIncludeFolders() { return this } setMode() { return this } }
        class PickerBuilder {
          constructor() { this.o = {} }
          build() { const { o } = this; return { setVisible: () => {
            addEventListener('message', (e) => e.origin === 'https://docs.google.com' && o.setCallback({ action: 'picked', docs: e.data }))
            const f = document.createElement('iframe'); f.src = 'https://docs.google.com/picker?' + new URLSearchParams({ key: o.setDeveloperKey, app: o.setAppId }); document.body.append(f)
          } } }
        }
        for (const m of ['addView', 'enableFeature', 'setOAuthToken', 'setDeveloperKey', 'setAppId', 'setLocale', 'setCallback']) PickerBuilder.prototype[m] = function (v) { this.o[m] = v; return this }
        ;(window.google ??= {}).picker = { ViewId: { DOCS: 'all' }, DocsViewMode: { LIST: 'list' }, Feature: { MULTISELECT_ENABLED: 'multi' }, Action: { PICKED: 'picked', CANCEL: 'cancel' }, DocsView, PickerBuilder }
        o.callback()
      } }`),
    ),
  )
  await context.route('https://docs.google.com/picker?**', (r) => {
    asked.push(new URL(r.request().url()).search)
    return r.fulfill(
      html(
        `<script>parent.postMessage([{ id: 'file-1', name: 'x.mp3', mimeType: 'audio/mpeg', sizeBytes: '3738' }, { id: 'file-2', name: 'viejo.wma', mimeType: 'audio/x-ms-wma' }], '*')</script>`,
      ),
    )
  })
  await context.route('https://www.googleapis.com/drive/v3/files/**', (r) => {
    const { pathname, search } = new URL(r.request().url())
    const cors = { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'content-range, content-length' }
    asked.push(pathname + search)
    if (r.request().headers().authorization !== `Bearer ${TOKEN}`) return r.fulfill({ status: 401, headers: cors })
    const all = readFileSync(fixture(pathname.endsWith('file-1') ? 'tagged.mp3' : 'old.wma'))
    const range = /^bytes=(\d+)-(\d*)$/.exec(r.request().headers().range ?? '')
    if (!range) return r.fulfill({ body: all, contentType: 'audio/mpeg', headers: cors })
    const [from, to] = [Number(range[1]), Math.min(all.length - 1, Number(range[2] || all.length - 1))]
    return r.fulfill({
      status: 206,
      body: all.subarray(from, to + 1),
      contentType: 'audio/mpeg',
      headers: { ...cors, 'content-range': `bytes ${from}-${to}/${all.length}`, 'accept-ranges': 'bytes' },
    })
  })
  return { asked }
}

describe('Google Drive, from an isolated page', () => {
  it('goes over the bridge, comes back with the songs, and leaves the permission nowhere', async () => {
    const context = await browser.newContext()
    const { asked } = await dressUpAsGoogle(context)
    const { page, complaints } = await lab(context)
    const logs: string[] = []
    context.on('console', (m) => logs.push(m.text()))
    expect(await page.evaluate(() => [crossOriginIsolated, window.library.sources().find((s) => s.id === 'drive')!.state])).toEqual([
      true,
      'disconnected',
    ])

    const [bridge] = await Promise.all([context.waitForEvent('page'), page.click('#drive')])
    const button = bridge.getByRole('button', { name: 'Abrir mi Drive' })
    const [login] = await Promise.all([context.waitForEvent('page'), button.click()])
    await Promise.all([bridge.waitForEvent('close'), login.getByRole('button', { name: 'Permitir' }).click()])

    const result = await page.evaluate(async () => {
      const [id] = await window.lastPick
      const played = await window.play(id)
      await window.library.settled()
      const drive = window.library.sources().find((s) => s.id === 'drive')!
      return { tune: window.library.tune(id)!, played, state: drive.state, refused: window.library.refusals() }
    })
    // From its tags, read at a distance.
    expect(result.tune).toMatchObject({ title: 'Bombón asesino', version: 'En vivo', artist: 'Los Palmeras', album: 'Un sentimiento' })
    expect(result.played).toMatchObject({ source: 'drive' })
    expect(result.played.seconds).toBeGreaterThan(0.9)
    expect(result.state).toBe('ready')
    expect(result.refused).toEqual([{ name: 'viejo.wma', why: expect.stringContaining('WMA') }])
    expect(asked[0]).toBe('?key=e2e-key&app=4242')

    // Everything the browser keeps, read back whole.
    const kept = await page.evaluate(async () => {
      const out: unknown[] = [{ ...localStorage }, { ...sessionStorage }, document.cookie]
      for (const { name } of await indexedDB.databases()) {
        const db = await new Promise<IDBDatabase>(
          (r) => (indexedDB.open(name!).onsuccess = (e) => r((e.target as IDBOpenDBRequest).result)),
        )
        for (const s of db.objectStoreNames)
          out.push(
            name,
            s,
            await new Promise((r) => (db.transaction(s).objectStore(s).getAll().onsuccess = (e) => r((e.target as IDBRequest).result))),
          )
      }
      return JSON.stringify(out)
    })
    expect(kept).toContain('file-1')
    for (const place of [kept, logs.join('\n'), asked.join('\n'), page.url()]) expect(place).not.toContain(TOKEN)
    expect(complaints).toEqual([])
    await context.close()
  })

  it('closing the bridge without choosing brings nothing and breaks nothing', async () => {
    const context = await browser.newContext()
    await dressUpAsGoogle(context)
    const { page } = await lab(context)
    const [bridge] = await Promise.all([context.waitForEvent('page'), page.click('#drive')])
    await bridge.getByRole('button', { name: 'Abrir mi Drive' }).waitFor()
    await bridge.close({ runBeforeUnload: true })
    expect(await page.evaluate(async () => [await window.lastPick, window.library.sources().find((s) => s.id === 'drive')!.state])).toEqual(
      [[], 'disconnected'],
    )
    await context.close()
  })
})

describe('a source of the person’s own, from its address to the deck', () => {
  it('is installed, read whole, played, still there another day, and leaves without taking the catalogue with it', async () => {
    const server = await startSubsonic(12, readFileSync(fixture('bare.wav')))
    const context = await browser.newContext()
    try {
      const { page, complaints } = await lab(context)
      const plugin = {
        address: `${url}plugins/subsonic/plugin.json`,
        settings: { server: server.url + '/musica', user: USER, password: PASSWORD },
      }
      const first = await page.evaluate(async ({ address, settings }) => {
        const { library } = window
        const offer = await library.inspectPlugin(address)
        await library.installPlugin(offer, { mix: true, settings })
        const it = library.sources().find((s) => s.plugin)!
        library.scan(it.id, true)
        while (library.sources().find((s) => s.id === it.id)!.scan!.running) await new Promise<void>((r) => library.onChange(r))
        const songs = library.recent(50)
        const played = await window.play(songs[0].id)
        await library.settled()
        return {
          offer,
          it,
          scan: library.sources().find((s) => s.id === it.id)!.scan,
          songs: songs.length,
          id: songs[0].id,
          played,
        }
      }, plugin)
      expect(first.offer).toMatchObject({ id: 'subsonic', wantsToMix: true })
      expect(first.it).toMatchObject({ name: 'Servidor Subsonic', state: 'ready', mixes: true, scans: true })
      expect(first).toMatchObject({ scan: { found: 12, running: false }, songs: 12, played: { source: first.it.id } })
      await page.close()

      const { page: later } = await lab(context)
      const second = await later.evaluate(
        async ({ id, audio }) => {
          const { library } = window
          const it = library.sources().find((s) => s.plugin)!
          const played = await window.play(id, audio)
          await library.removePlugin(it.id)
          const alone = library.tune(id)!
          const why = await library.openForDeck(id, { neighbours: [], signal: new AbortController().signal }).catch((e: Error) => e.message)
          return {
            mixes: it.mixes,
            played,
            sources: library.sources().filter((s) => s.plugin).length,
            title: alone.title,
            offers: alone.offers,
            why,
            songs: library.recent(50).length,
          }
        },
        { id: first.id, audio: first.played.audio },
      )
      expect(second).toMatchObject({
        mixes: true,
        played: { audio: first.played.audio },
        sources: 0,
        offers: [],
        songs: 12,
        why: expect.stringContaining('sin fuentes'),
      })
      // The password goes to the plugin and to its server; never to the page's log or to the addresses the app shows.
      expect(server.asked.some((u) => u.href.includes(encodeURIComponent(PASSWORD)))).toBe(false)
      expect(complaints).toEqual([])
    } finally {
      server.close()
      await context.close()
    }
  })

  it('without permission to mix can be listened to, and nothing more', async () => {
    const server = await startSubsonic(3, readFileSync(fixture('bare.wav')))
    const context = await browser.newContext()
    try {
      const { page } = await lab(context)
      const result = await page.evaluate(
        async ({ address, settings }) => {
          const { library } = window
          await library.installPlugin(await library.inspectPlugin(address), { mix: false, settings })
          let ids: string[] = []
          await library.search('cumbia', new AbortController().signal, (f) => (ids = f.tunes.map((t) => t.id)))
          const heard = await library.openToListen(ids[0], new AbortController().signal)
          const audio = new Audio(heard.url)
          await new Promise((ok, no) => ((audio.onloadedmetadata = ok), (audio.onerror = no)))
          const deck = await library
            .openForDeck(ids[0], { neighbours: [], signal: new AbortController().signal })
            .catch((e: Error) => e.message)
          return { offer: library.tune(ids[0])!.offers[0], seconds: audio.duration, deck }
        },
        {
          address: `${url}plugins/subsonic/plugin.json`,
          settings: { server: server.url + '/musica', user: USER, password: PASSWORD },
        },
      )
      expect(result.offer).toMatchObject({ available: true, mixable: false })
      expect(result.seconds).toBeGreaterThan(0.4)
      expect(result.deck).toContain('no deja mezclar, solo escuchar')
    } finally {
      server.close()
      await context.close()
    }
  })
})

describe('how the two pages are served', () => {
  it('the app isolated and the bridge not, both while developing and once built', async () => {
    const isolated = async (address: string) => {
      const { status, headers } = await fetch(address)
      return [status, headers.get('cross-origin-opener-policy'), headers.get('cross-origin-embedder-policy')]
    }
    const outDir = await mkdtemp(join(tmpdir(), 'bagracho-build-'))
    let built: PreviewServer | undefined
    try {
      await build({ logLevel: 'error', build: { outDir } })
      built = await preview({ logLevel: 'error', build: { outDir }, preview: { port: 0 } })
      for (const base of [url, built.resolvedUrls!.local[0]]) {
        expect(await isolated(base)).toEqual([200, 'same-origin', 'credentialless'])
        expect(await isolated(`${base}connect.html`)).toEqual([200, null, null])
      }
      // The built bridge stands on its own: opened by nobody, it says what it is for.
      const page = await browser.newPage()
      await page.route(/^https:/, (r) => r.abort())
      await page.goto(`${built.resolvedUrls!.local[0]}connect.html`)
      await page.getByText('No pude hablar con Google').waitFor()
    } finally {
      await built?.close()
      await rm(outDir, { recursive: true, force: true })
    }
  })
})
