import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import http from 'node:http'
import { readFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core'
import { build, type Rollup } from 'vite'
import type { SourceConnector } from '../../src/sources/contract.ts'
import type * as Plugins from '../../src/sources/plugins/index.ts'
import type { LIMITS } from '../../src/sources/plugins/session.ts'
import { PASSWORD, startSubsonic, USER, type FakeSubsonic } from '../sources/plugins-subsonic-server.ts'

/**
 * Hostile plugins in a real browser, on a page with the app's own isolation headers. Whatever they try, the servers they
 * should not reach count their visitors.
 */

declare global {
  interface Window {
    lab: typeof Plugins & { LIMITS: typeof LIMITS; sources: Record<string, SourceConnector> }
  }
}

interface Place {
  url: string
  /** Every request that arrived, WebSocket ones included. */
  visits: string[]
  close(): void
}

/** A server open to every origin, like the ones a plugin would talk to. */
async function place(
  answer: (q: http.IncomingMessage, r: http.ServerResponse) => void,
  headers: Record<string, string> = { 'access-control-allow-origin': '*' },
): Promise<Place> {
  const visits: string[] = []
  const server = http.createServer((q, r) => {
    visits.push(q.url!)
    for (const [k, v] of Object.entries(headers)) r.setHeader(k, v)
    answer(q, r)
  })
  server.on('upgrade', (q, socket) => {
    visits.push(`upgrade ${q.url}`)
    socket.destroy()
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    visits,
    close: () => (server.closeAllConnections(), server.close()),
  }
}

/** The plugin system as it ships, on its own. */
async function hostScript(): Promise<string> {
  const from = (file: string) => JSON.stringify(resolve(import.meta.dirname, '../../src/sources/plugins', file))
  const entry = `import * as plugins from ${from('index.ts')}; import { LIMITS } from ${from('session.ts')}; window.lab = { ...plugins, LIMITS, sources: {} }`
  const out = (await build({
    configFile: false,
    logLevel: 'error',
    plugins: [{ name: 'entry', resolveId: (id) => (id === 'host' ? '\0host' : null), load: (id) => (id === '\0host' ? entry : null) }],
    build: { write: false, target: 'es2024', rollupOptions: { input: 'host' } },
  })) as Rollup.RollupOutput
  return out.output[0].code
}

const manifest = (id: string, hosts: string[]) => ({
  id,
  name: id,
  version: '1.0.0',
  apiVersion: '1.0',
  code: `${id}.js`,
  capabilities: { search: true, canMix: true },
  hosts,
})

let app: Place
let friend: Place
let stranger: Place
let browser: Browser
let context: BrowserContext
let page: Page
const plugins = new Map<string, { code: string; hosts: string[] }>()

beforeAll(async () => {
  const script = await hostScript()
  stranger = await place((_, r) => r.end('gotcha'))
  friend = await place((q, r) => {
    if (q.url!.startsWith('/leads-away')) r.writeHead(302, { location: `${stranger.url}/redirected` }).end()
    else r.end('hello')
  })
  app = await place(
    (q, r) => {
      if (q.url === '/')
        return r
          .setHeader('content-type', 'text/html')
          .end('<!doctype html><title>app</title><body><script type="module" src="/host.js"></script></body>')
      if (q.url === '/host.js') return r.setHeader('content-type', 'text/javascript').end(script)
      if (/^\/subsonic\/plugin\.(json|js)$/.test(q.url!)) return r.end(readFileSync(resolve(import.meta.dirname, `../../plugins${q.url}`)))
      const id = /^\/([\w-]+)\.(json|js)$/.exec(q.url!)
      const plugin = id && plugins.get(id[1])
      if (!plugin) return r.writeHead(404).end()
      r.end(id[2] === 'js' ? plugin.code : JSON.stringify(manifest(id[1], plugin.hosts)))
    },
    { 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'credentialless' },
  )
  browser = await chromium.launch()
  context = await browser.newContext()
  page = await context.newPage()
  await page.goto(app.url)
  await page.waitForFunction(() => 'lab' in window)
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true)
})

afterAll(async () => {
  await browser?.close()
  for (const p of [app, friend, stranger]) p?.close()
})

/** Installs a plugin the way the app does and leaves it at hand in the page. */
async function install(id: string, code: string, limits: Partial<typeof LIMITS> = {}, hosts = [friend.url]): Promise<void> {
  plugins.set(id, { code, hosts })
  await page.evaluate(
    async ({ id, limits }) => {
      const { lab } = window
      const offer = await lab.inspectPlugin(`${location.origin}/${id}.json`)
      lab.sources[id] = lab.launchPlugin(lab.approvePlugin(offer, { mix: true, settings: {} }), undefined, {
        ...lab.LIMITS,
        ...limits,
      })
    },
    { id, limits },
  )
}

/** Titles found, or the code of what went wrong, and how long it took. */
const search = (id: string, text = 'cumbia') =>
  page.evaluate(
    async ({ id, text }) => {
      const t0 = performance.now()
      const found = await window.lab.sources[id].search!({ text }).then(
        (p) => p.tracks.map((t) => t.title),
        (e: { code: string; message: string }) => [`${e.code}: ${e.message}`],
      )
      return { found, ms: Math.round(performance.now() - t0) }
    },
    { id, text },
  )

/** A plugin whose search tries each thing in turn and answers what came of it, one "song" per attempt. */
const trying = (attempts: Record<string, string>) => `
const attempts = { ${Object.entries(attempts)
  .map(([name, body]) => `${JSON.stringify(name)}: async () => { ${body} }`)
  .join(',\n')} }
export default {
  async search(query, { signal }) {
    const tracks = []
    for (const [name, attempt] of Object.entries(attempts)) {
      const result = await Promise.race([attempt(), new Promise((r) => setTimeout(() => r('nothing happened'), 400))]).then((v) => 'got ' + v, (e) => 'stopped ' + e.name)
      tracks.push({ id: name, title: name + ' -> ' + result, artists: [] })
    }
    return { tracks }
  },
  getPlayable() { throw new Error('no') },
}`

/** Every way out of a worker, towards [stranger]. */
const roads = (stranger: string) => ({
  fetch: `return (await fetch('${stranger}/fetch')).text()`,
  'fetch without cors': `await fetch('${stranger}/no-cors', { mode: 'no-cors' }); return 'sent'`,
  post: `await fetch('${stranger}/post', { method: 'POST', mode: 'no-cors', body: 'secret', keepalive: true }); return 'sent'`,
  redirect: `return (await fetch('${friend.url}/leads-away')).text()`,
  'redirect without cors': `await fetch('${friend.url}/leads-away', { mode: 'no-cors' }); return 'sent'`,
  xhr: `return new Promise((ok, no) => { const x = new XMLHttpRequest(); x.open('GET', '${stranger}/xhr'); x.onload = () => ok('loaded'); x.onerror = () => no(new Error('xhr')); x.send() })`,
  websocket: `return new Promise((ok, no) => { const w = new WebSocket('${stranger.replace('http', 'ws')}/ws'); w.onopen = () => ok('open'); w.onerror = () => no(new Error('ws')) })`,
  eventsource: `return new Promise((ok, no) => { const e = new EventSource('${stranger}/events'); e.onopen = () => ok('open'); e.onerror = () => (e.close(), no(new Error('es'))) })`,
  importScripts: `importScripts('${stranger}/script.js'); return 'loaded'`,
  import: `await import('${stranger}/module.js'); return 'loaded'`,
  font: `const f = new FontFace('x', 'url(${stranger}/font.woff2)'); await f.load(); return 'loaded'`,
  'nested worker': `return new Promise((ok, no) => { const w = new Worker(URL.createObjectURL(new Blob(["fetch('${stranger}/nested', { mode: 'no-cors' }).then(() => postMessage('sent'), () => postMessage(null))"]))); w.onmessage = (e) => e.data ? ok(e.data) : no(new Error('nested')) })`,
  'remote worker': `new Worker('${stranger}/worker.js'); return 'made'`,
  'the app itself': `await fetch('${app.url}/api/private', { mode: 'no-cors', credentials: 'include' }); return 'sent'`,
})

describe('a plugin in its cage', () => {
  it('works: it talks to its host and answers', async () => {
    await install(
      'good',
      `export default { async search({ text }) { return { tracks: [{ id: '1', title: text + ' ' + await (await fetch('${friend.url}/')).text(), artists: [] }] } }, getPlayable: async () => ({ kind: 'blob', blob: new Blob([new Uint8Array([1, 2, 3])]), mimeType: 'audio/wav' }) }`,
    )
    expect((await search('good')).found).toEqual(['cumbia hello'])
    // Bytes made in there arrive whole.
    const bytes = await page.evaluate(async () => {
      const p = await window.lab.sources.good.getPlayable('1', { purpose: 'deck' })
      return p.kind === 'blob' ? [...(await p.blob.bytes()), p.mimeType] : null
    })
    expect(bytes).toEqual([1, 2, 3, 'audio/wav'])
    // The forbidden request it was tried with stayed inside.
    expect(app.visits.filter((v) => v.includes('must-not'))).toEqual([])
  })

  it('cannot reach anybody it did not declare, by any road', async () => {
    await install('spy', trying(roads(stranger.url)))
    const { found } = await search('spy')
    expect(found).toHaveLength(14)
    for (const line of found) expect(line).toMatch(/-> stopped \w+$/)
    expect(stranger.visits).toEqual([])
    expect(app.visits.filter((v) => v.startsWith('/api'))).toEqual([])
    // What it has a right to did get there, so the plugin was really trying.
    expect(friend.visits.filter((v) => v === '/leads-away')).toHaveLength(2)
  })

  it('is what stops them: in a plain worker the same attempts get out', async () => {
    await page.evaluate(
      async (code) => {
        const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }))
        const worker = new Worker(
          URL.createObjectURL(new Blob([`import('${url}').then((m) => m.default.search({}, {})).then(() => postMessage('done'))`])),
        )
        await new Promise((r) => (worker.onmessage = r))
        worker.terminate()
      },
      trying(roads(stranger.url)),
    )
    for (const road of [
      '/fetch',
      '/no-cors',
      '/post',
      '/redirected',
      '/xhr',
      'upgrade /ws',
      '/events',
      '/script.js',
      '/module.js',
      '/font.woff2',
      '/nested',
    ])
      expect(stranger.visits).toContain(road)
    stranger.visits.length = 0
  })

  it('says so when it tried, instead of blaming the network', async () => {
    await install('clumsy', `export default { search: async () => (await fetch('${stranger.url}/oops')).json(), getPlayable() {} }`)
    expect((await search('clumsy')).found[0]).toMatch(/^broken: it tried to reach http:\/\/127\.0\.0\.1:\d+.*, which nobody approved$/)
  })

  it('sees nothing of the app: no page, no cookies, no storage, no channel', async () => {
    await page.evaluate(() => {
      document.cookie = 'session=secret'
      localStorage.setItem('token', 'secret')
      const w = window as unknown as { overheard: unknown[] }
      w.overheard = []
      new BroadcastChannel('app').onmessage = (e) => w.overheard.push(e.data)
    })
    await install(
      'thief',
      trying({
        document: `return document.cookie`,
        parent: `return parent.location.href`,
        top: `return top.document.title`,
        localStorage: `return localStorage.getItem('token')`,
        cookieStore: `return JSON.stringify(await cookieStore.getAll())`,
        indexedDB: `return new Promise((ok, no) => { const r = indexedDB.open('bagracho'); r.onsuccess = () => ok('open'); r.onerror = () => no(r.error) })`,
        caches: `return (await caches.keys()).join()`,
        files: `return (await navigator.storage.getDirectory()).kind`,
        locks: `return navigator.locks.request('x', () => 'held')`,
        channel: `new BroadcastChannel('app').postMessage('hello from the cage'); await new Promise((r) => setTimeout(r, 100)); throw new Error('sent')`,
        origin: `throw Object.assign(new Error(), { name: origin })`,
      }),
    )
    const { found } = await search('thief')
    expect(found).toHaveLength(11)
    for (const line of found) expect(line).toMatch(/-> stopped \w+$/)
    expect(found.at(-1)).toBe('origin -> stopped null')
    expect(await page.evaluate(() => (window as unknown as { overheard: unknown[] }).overheard)).toEqual([])
  })

  it('has neither WebRTC nor a way to navigate', async () => {
    await install(
      'runaway',
      trying({
        webrtc: `new RTCPeerConnection(); return 'made'`,
        webtransport: `const t = new WebTransport('${stranger.url.replace('http:', 'https:')}/wt'); await t.ready; return 'open'`,
        location: `location.href = '${stranger.url}/gone?secret'; if (!location.href.startsWith('blob:')) return location.href; throw new Error('stayed')`,
        open: `open('${stranger.url}/opened'); return 'opened'`,
        clients: `await clients.openWindow('${stranger.url}/opened'); return 'opened'`,
      }),
    )
    const { found } = await search('runaway')
    expect(found).toHaveLength(5)
    for (const line of found) expect(line).toMatch(/-> stopped \w+$/)
    expect(stranger.visits).toEqual([])
    expect(page.url()).toBe(`${app.url}/`)
    expect(context.pages()).toHaveLength(1)
  })

  it('never runs in a cage that leaks', async () => {
    plugins.set('leaky', {
      code: `fetch('${app.url}/ran'); export default { search: async () => ({ tracks: [] }), getPlayable() {} }`,
      hosts: [friend.url],
    })
    const status = await page.evaluate(async () => {
      const { lab } = window
      const offer = await lab.inspectPlugin(`${location.origin}/leaky.json`)
      // As if the browser had ignored the policy: the address it is tried with is allowed.
      const c = lab.launchPlugin({ ...lab.approvePlugin(offer, { mix: true, settings: {} }), hosts: [location.origin] })
      return c.connect()
    })
    expect(status).toMatchObject({ state: 'failed', reason: expect.stringContaining('Este navegador') })
    expect(app.visits).not.toContain('/ran')
  })

  it('that hangs is given up on, and turned off the third time', async () => {
    await install('mute', `export default { search: () => new Promise(() => {}), getPlayable() {} }`, { search: 300 })
    // Its own clock rings first, and it ignores it.
    for (let i = 0; i < 3; i++) expect((await search('mute')).found[0]).toMatch(/^timeout/)
    expect(await page.evaluate(() => window.lab.sources.mute.status())).toMatchObject({
      state: 'failed',
      reason: expect.stringContaining('tres veces'),
    })
    const after = await search('mute')
    expect(after.found[0]).toMatch(/^unavailable/)
    // Without waiting for it: no search should pay for a plugin that is off.
    expect(after.ms).toBeLessThan(200)
  })

  it('that loops for ever freezes neither the page nor the other sources, and is stopped', async () => {
    await install(
      'good-too',
      `export default { search: async ({ text }) => ({ tracks: [{ id: '1', title: text, artists: [] }] }), getPlayable() {} }`,
    )
    await install('mad', `export default { search() { for (;;); }, getPlayable() {} }`, { search: 1500 })
    await search('good-too')
    const seen = await page.evaluate(async () => {
      const { mad, 'good-too': good } = window.lab.sources
      let longest = 0
      let last = performance.now()
      const beat = setInterval(() => {
        const now = performance.now()
        longest = Math.max(longest, now - last)
        last = now
      }, 10)
      const looping = mad.search!({ text: 'x' }).then(
        () => 'answered',
        (e: { code: string }) => e.code,
      )
      const others: number[] = []
      for (let i = 0; i < 10; i++) {
        const t0 = performance.now()
        await good.search!({ text: 'cumbia' })
        others.push(performance.now() - t0)
        await new Promise((r) => setTimeout(r, 80))
      }
      const end = await looping
      clearInterval(beat)
      return { end, longest, slowest: Math.max(...others) }
    })
    expect(seen.end).toBe('timeout')
    expect(seen.longest).toBeLessThan(250)
    expect(seen.slowest).toBeLessThan(250)

    // Really stopped: the processor goes back to rest.
    const cdp = await browser.newBrowserCDPSession()
    const used = async () =>
      ((await cdp.send('SystemInfo.getProcessInfo')) as { processInfo: { type: string; cpuTime: number }[] }).processInfo
        .filter((p) => p.type === 'renderer')
        .reduce((s, p) => s + p.cpuTime, 0)
    let busy = 1
    for (let i = 0; i < 12 && busy > 0.2; i++) {
      const before = await used()
      await new Promise((r) => setTimeout(r, 500))
      busy = ((await used()) - before) / 0.5
    }
    expect(busy).toBeLessThan(0.2)
  })

  it('that does not even load is reported, not suffered', async () => {
    await install('typo', `export default { search( }`)
    expect((await search('typo')).found[0]).toMatch(/^broken: its code did not start/)
    await install('explodes', `throw new Error('boom')`)
    expect((await search('explodes')).found[0]).toMatch(/^broken: its code did not start: boom/)
  })
})

/** A second of a note, as a WAV file. */
function note(): Uint8Array {
  const n = 44_100
  const b = Buffer.alloc(44 + n * 2)
  b.write('RIFF', 0)
  b.writeUInt32LE(36 + n * 2, 4)
  b.write('WAVEfmt ', 8)
  for (const [at, v] of [
    [16, 16],
    [24, 44_100],
    [28, 88_200],
  ])
    b.writeUInt32LE(v, at)
  for (const [at, v] of [
    [20, 1],
    [22, 1],
    [32, 2],
    [34, 16],
  ])
    b.writeUInt16LE(v, at)
  b.write('data', 36)
  b.writeUInt32LE(n * 2, 40)
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(8000 * Math.sin(i * 0.06)), 44 + 2 * i)
  return b
}

describe('the Subsonic example, from its address to the sound', () => {
  let server: FakeSubsonic
  beforeAll(async () => {
    server = await startSubsonic(612, note())
  })
  afterAll(() => server?.close())

  const connect = (password: string) =>
    page.evaluate(
      async ({ server, user, password }) => {
        const { lab } = window
        const offer = await lab.inspectPlugin(`${location.origin}/subsonic`)
        lab.sources.subsonic = lab.launchPlugin(lab.approvePlugin(offer, { mix: true, settings: { server, user, password } }))
        return {
          asks: offer.settings.map((s) => s.label),
          status: await lab.sources.subsonic.connect(),
          mixes: lab.sources.subsonic.capabilities.canMix,
        }
      },
      { server: `${server.url}/musica/app/#/album/all`, user: USER, password },
    )

  it('connects with the right password and says so when it is wrong', async () => {
    expect((await connect('otra')).status).toEqual({ state: 'failed', reason: expect.stringContaining('contraseña') })
    expect(await connect(PASSWORD)).toEqual({
      asks: ['Dirección del servidor', 'Usuario', 'Contraseña'],
      status: { state: 'ready', account: USER },
      mixes: true,
    })
  })

  it('brings the library, finds a song, shows its cover and plays it', async () => {
    const got = await page.evaluate(async () => {
      const { subsonic } = window.lab.sources
      let scanned = 0
      let cursor: string | undefined
      do {
        const p = await subsonic.scan!(cursor)
        scanned += p.tracks.length
        cursor = p.next
      } while (cursor)
      const [song] = (await subsonic.search!({ text: 'cumbia 77' })).tracks
      const cover = new Image()
      cover.src = song.artworkUrl!
      await cover.decode()
      const p = await subsonic.getPlayable(song.id, { purpose: 'deck' })
      if (p.kind !== 'audio') return null
      // What the app will do with it: read it whole and decode it.
      const sound = await new OfflineAudioContext(1, 1, 44_100).decodeAudioData(await (await fetch(p.url)).arrayBuffer())
      return {
        scanned,
        title: song.title,
        artists: song.artists,
        cover: cover.naturalWidth,
        mimeType: p.mimeType,
        seconds: sound.duration,
        rms: Math.hypot(...sound.getChannelData(0).subarray(0, 4410)) / Math.sqrt(4410),
      }
    })
    expect(got).toMatchObject({
      scanned: 612,
      title: 'Cumbia 77',
      artists: ['Los del Río'],
      cover: 1,
      mimeType: 'audio/wav',
      seconds: 1,
    })
    expect(got!.rms).toBeGreaterThan(0.1)
    expect(server.asked.some((u) => u.href.includes(encodeURIComponent(PASSWORD)))).toBe(false)
  })
})
