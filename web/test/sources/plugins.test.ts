import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import type { SourceConnector } from '../../src/sources/contract.ts'
import { SourceError } from '../../src/sources/errors.ts'
import { readPlayable, readScanPage, readSearchPage, readTrack } from '../../src/sources/plugins/answers.ts'
import type { OpenLine } from '../../src/sources/plugins/cage.ts'
import { launchPlugin } from '../../src/sources/plugins/connector.ts'
import { allows, isAtHome, originOf } from '../../src/sources/plugins/hosts.ts'
import { approvePlugin, inspectPlugin, type InstalledPlugin } from '../../src/sources/plugins/inspect.ts'
import type { Plugin } from '../../plugins/sdk/index.d.ts'
import { readManifest, type PluginManifest } from '../../src/sources/plugins/manifest.ts'
import { sha256 } from '../../src/sources/plugins/pin.ts'
import type { Limits } from '../../src/sources/plugins/session.ts'
import type { ToPlugin } from '../../src/sources/plugins/wire.ts'

const HOSTS = ['https://musica.casa.ar']

const written = {
  id: 'nas',
  name: 'Mi NAS',
  version: '1.0.0',
  apiVersion: '1.0',
  code: 'plugin.js',
  capabilities: { search: true, libraryScan: true, canMix: true, mixWith: 'any', keep: 'forever' },
  hosts: ['https://api.ejemplo.com'],
  settings: [
    { key: 'server', label: 'Servidor', required: true, address: true },
    { key: 'password', label: 'Contraseña', secret: true },
  ],
}

describe('the addresses a plugin may talk to', () => {
  it('are exact origins, and http only for the person own server or this device', () => {
    expect(originOf('https://Api.Ejemplo.com/v1?x=1')).toBe('https://api.ejemplo.com')
    expect(originOf('https://api.ejemplo.com:8443')).toBe('https://api.ejemplo.com:8443')
    expect(originOf('http://localhost:4533/rest')).toBe('http://localhost:4533')
    expect(originOf('http://192.168.0.10:4533')).toBeNull()
    expect(originOf('http://192.168.0.10:4533', true)).toBe('http://192.168.0.10:4533')
    for (const bad of [
      'https://*.ejemplo.com',
      'https://*',
      'ejemplo.com',
      'ftp://ejemplo.com',
      'https://yo:clave@ejemplo.com',
      'https://[::1]',
      'javascript:alert(1)',
      'https:',
      "https://a.com;script-src 'unsafe-inline'",
      '',
    ]) {
      expect(originOf(bad, true), bad).toBeNull()
    }
  })

  it('do not stretch to their neighbours', () => {
    expect(allows(HOSTS, 'https://musica.casa.ar/rest/stream?id=1')).toBe(true)
    for (const other of [
      'https://musica.casa.ar.malo.com/x',
      'https://casa.ar/',
      'http://musica.casa.ar/',
      'https://musica.casa.ar:8443/',
      'https://musica.casa.ar@malo.com/',
      '//musica.casa.ar/',
    ]) {
      expect(allows(HOSTS, other), other).toBe(false)
    }
  })

  it('are told apart when they are at home', () => {
    for (const home of [
      'http://nas:4533',
      'http://192.168.1.4',
      'http://10.0.0.2',
      'http://172.20.0.1',
      'https://musica.local',
      'http://localhost:3000',
    ])
      expect(isAtHome(home), home).toBe(true)
    for (const away of ['https://ejemplo.com', 'http://172.40.0.1', 'https://10.ejemplo.com', 'http://192.169.0.1'])
      expect(isAtHome(away), away).toBe(false)
  })
})

describe('the manifest', () => {
  it('is copied field by field: what it does not know stays out', () => {
    const m = readManifest({ ...written, surprise: '<script>', capabilities: { ...written.capabilities, pick: true } })
    expect(m).not.toHaveProperty('surprise')
    expect(m.capabilities).not.toHaveProperty('pick')
    expect(m.settings).toEqual([
      { key: 'server', label: 'Servidor', secret: false, required: true, address: true },
      { key: 'password', label: 'Contraseña', secret: true, required: false, address: false },
    ])
  })

  it('is refused, saying why, when it cannot be trusted or used', () => {
    const refuse = (change: object) => {
      try {
        readManifest({ ...written, ...change })
      } catch (e) {
        return (e as Error).message
      }
      return 'accepted'
    }
    expect(refuse({ apiVersion: '2.0' })).toContain('otra versión')
    expect(refuse({ apiVersion: '1.9' })).toContain('otra versión')
    expect(refuse({ id: '../audius' })).toContain('«id»')
    expect(refuse({ name: '' })).toContain('«name»')
    expect(refuse({ name: '\u202e \u0007' })).toContain('«name»')
    expect(refuse({ code: 'https://otro.com/x.js' })).toContain('«code»')
    expect(refuse({ code: '//otro.com/x.js' })).toContain('«code»')
    expect(refuse({ hosts: ['https://*.ejemplo.com'] })).toContain('*.ejemplo.com')
    expect(refuse({ hosts: ['http://ejemplo.com'] })).toContain('http://ejemplo.com')
    expect(refuse({ capabilities: { canMix: true } })).toContain('no busca ni trae')
    expect(refuse({ capabilities: { search: 'yes' } })).toContain('capabilities.search')
    expect(
      refuse({
        settings: [
          { key: 'a', label: 'A' },
          { key: 'a', label: 'B' },
        ],
      }),
    ).toContain('«settings»')
    expect(() => readManifest('hola')).toThrow('no hay un plugin')
  })

  it('may say how to start its program, if it is one of this device and that is all it opens', () => {
    const hosts = ['http://127.0.0.1:8765']
    const wake =
      (link: unknown, more = {}) =>
      () =>
        readManifest({ ...written, hosts, wake: link, ...more }).wake
    expect(wake('bagracho-pescador://prender')()).toBe('bagracho-pescador://prender')
    for (const other of [
      'https://malo.com',
      'javascript:alert(1)',
      'intent://x#Intent;scheme=http;end',
      'android-app://com.banco',
      'tel:911',
      'un-bagre://x?y=1',
      7,
    ])
      expect(wake(other), String(other)).toThrow('«wake»')
    expect(wake('un-bagre://arriba', { hosts: ['https://musica.casa.ar'] })).toThrow('«wake»')
  })
})

describe('what a plugin answers', () => {
  const song = { id: '1', title: 'Muchacha triste', artists: ['Los Fantasmas del Caribe'] }

  it('is copied field by field, dropping what is wrong', () => {
    const track = readTrack(
      {
        ...song,
        title: '  Muchacha\n \u202etriste\u0000 ',
        artists: ['Los Fantasmas del Caribe', 7, ''],
        durationSec: 236,
        year: 20_300,
        bpm: 0,
        key: { tonic: 9, mode: 'minor' },
        isrc: 'VE-A02-04-00001',
        mbid: 'not an id',
        artworkUrl: 'https://malo.com/seguimiento.gif?quien=vos',
        credit: { text: 'Alguien', url: 'javascript:alert(1)' },
        onclick: 'x',
      },
      HOSTS,
    )
    expect(track).toEqual({
      id: '1',
      title: 'Muchacha triste',
      artists: ['Los Fantasmas del Caribe'],
      playable: true,
      durationSec: 236,
      key: { tonic: 9, mode: 'minor' },
      isrc: 'VE-A02-04-00001',
      credit: { text: 'Alguien' },
    })
  })

  it('may show covers from its hosts, or drawn in the answer itself', () => {
    const cover = (artworkUrl: string) => readTrack({ ...song, artworkUrl }, HOSTS)?.artworkUrl
    expect(cover('https://musica.casa.ar/tapa.jpg')).toBe('https://musica.casa.ar/tapa.jpg')
    expect(cover('data:image/png;base64,iVBORw0KGgo=')).toBeDefined()
    expect(cover('data:image/svg+xml;base64,PHN2Zz4=')).toBeUndefined()
    expect(cover('data:text/html;base64,PHN2Zz4=')).toBeUndefined()
  })

  it('leaves out songs without a name, and refuses pages that are not pages', () => {
    expect(readSearchPage({ tracks: [song, { id: '2' }, null, 'x', { ...song, id: '' }], next: '50' }, HOSTS)).toEqual({
      tracks: [{ ...song, playable: true }],
      next: '50',
    })
    expect(readScanPage({ tracks: [], total: 12 }, HOSTS)).toEqual({ tracks: [], total: 12 })
    for (const bad of [null, [], 'x', {}, { tracks: 'x' }, { tracks: [], next: 5 }])
      expect(() => readSearchPage(bad, HOSTS), JSON.stringify(bad)).toThrow(SourceError)
  })

  it('cannot send the app anywhere the plugin itself may not go', () => {
    const mimeType = 'audio/mpeg'
    expect(readPlayable({ kind: 'audio', url: 'https://musica.casa.ar/a.mp3', mimeType, expiresAt: 5 }, HOSTS)).toEqual({
      kind: 'audio',
      url: 'https://musica.casa.ar/a.mp3',
      mimeType,
      expiresAt: 5,
    })
    for (const url of [
      'https://malo.com/?clave=1234',
      'http://192.168.0.1/apagar',
      'file:///etc/passwd',
      'data:audio/mpeg;base64,AAAA',
      'blob:null/1',
      '/api/algo',
      5,
    ]) {
      expect(() => readPlayable({ kind: 'audio', url, mimeType }, HOSTS), String(url)).toThrow('nobody approved')
    }
    expect(() => readPlayable({ kind: 'audio', url: 'https://musica.casa.ar/a', mimeType: 'text/html' }, HOSTS)).toThrow('without a type')
  })

  it('may be the bytes themselves', async () => {
    const p = readPlayable({ kind: 'blob', bytes: new Uint8Array([1, 2, 3]).buffer, mimeType: 'audio/flac' }, HOSTS)
    expect(p).toMatchObject({ kind: 'blob', mimeType: 'audio/flac' })
    expect(p.kind === 'blob' && (await p.blob.bytes())).toEqual(new Uint8Array([1, 2, 3]))
    expect(() => readPlayable({ kind: 'blob', bytes: new ArrayBuffer(0), mimeType: 'audio/flac' }, HOSTS)).toThrow(SourceError)
    expect(() => readPlayable({ kind: 'blob', blob: {}, mimeType: 'audio/flac' }, HOSTS)).toThrow(SourceError)
  })
})

/** Something at the other end of the line that behaves as told. Says `probed` and `loaded` by itself unless [cage] is given. */
function pretend(
  answer: (m: Extract<ToPlugin, { type: 'call' }>, say: (m: unknown) => void) => void,
  cage: { probed?: object; loaded?: object } = {},
) {
  const heard: ToPlugin[] = []
  const lives = { started: 0, killed: 0 }
  const open: OpenLine = (_, onMessage) => {
    lives.started++
    let alive = true
    const say = (m: unknown) => setTimeout(() => alive && onMessage(m))
    return {
      forbidden: 'https://app.test/no',
      send(m) {
        heard.push(m)
        if (m.type === 'probe') say({ type: 'probed', through: false, stopped: true, caged: true, ...cage.probed })
        if (m.type === 'load') say({ type: 'loaded', methods: ['search', 'scan', 'getPlayable'], ...cage.loaded })
        if (m.type === 'call') answer(m, say)
      },
      kill() {
        alive = false
        lives.killed++
      },
    }
  }
  return { open, heard, lives }
}

const LIMITS: Limits = {
  launch: 10_000,
  connect: 250,
  wake: 400,
  search: 250,
  similar: 250,
  scan: 250,
  getPlayable: 250,
  longest: 1200,
  idle: 10_000,
}
const CODE = 'export default {}'
let installed: InstalledPlugin

beforeAll(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'debug').mockImplementation(() => {})
  const manifest: PluginManifest = readManifest(written)
  installed = {
    address: 'https://plugins.test/plugin.json',
    offer: { address: '', id: 'nas', name: 'Mi NAS', version: '1.0.0', hosts: [], wantsToMix: true, can: [], settings: [] },
    granted: { mix: true, settings: { server: 'https://musica.casa.ar', password: 'sésamo' } },
    installedAt: 0,
    manifest,
    hosts: HOSTS,
    code: CODE,
    sha256: await sha256(CODE),
  }
})

const search = (c: SourceConnector, signal?: AbortSignal) => c.search!({ text: 'cumbia' }, signal)
const failing = (work: Promise<unknown>) =>
  work.then(
    () => 'worked',
    (e: unknown) => (e instanceof SourceError ? e.code : String(e)),
  )
/** Waits for something to happen, however busy the machine is. */
const until = (fact: () => boolean) => vi.waitFor(() => expect(fact()).toBe(true), { timeout: 5000, interval: 5 })

describe('a plugin as a source', () => {
  it('answers like any other, and gets its settings but nothing else', async () => {
    const { open, heard } = pretend((m, say) =>
      say({
        type: 'answer',
        call: m.call,
        value: { tracks: [{ id: '1', title: `Encontré ${(m.args[0] as { text: string }).text}` }] },
      }),
    )
    const c = launchPlugin(installed, open, LIMITS)
    expect(c.id).toBe('plugin.nas')
    expect((await search(c)).tracks[0].title).toBe('Encontré cumbia')
    expect(heard.find((m) => m.type === 'load')).toEqual({
      type: 'load',
      code: CODE,
      settings: { server: 'https://musica.casa.ar', password: 'sésamo' },
    })
  })

  it('may be mixed only when it asks and the person agreed', () => {
    const mix = (asks: boolean, granted: boolean) =>
      launchPlugin({
        ...installed,
        manifest: { ...installed.manifest, capabilities: { ...installed.manifest.capabilities, canMix: asks } },
        granted: { ...installed.granted, mix: granted },
      }).capabilities.canMix
    expect([mix(true, true), mix(true, false), mix(false, true)]).toEqual([true, false, false])
  })

  it('never gets its code into a cage that leaks', async () => {
    for (const probed of [{ through: true }, { through: undefined }, { caged: false }]) {
      const { open, heard } = pretend(() => {}, { probed })
      const c = launchPlugin(installed, open, LIMITS)
      expect(await failing(search(c))).toBe('unavailable')
      expect(heard.some((m) => m.type === 'load')).toBe(false)
      expect(c.status()).toMatchObject({ state: 'failed', reason: expect.stringContaining('Este navegador') })
    }
  })

  it('believes a browser that does not say why the request failed only if it works out here', async () => {
    const { open, heard } = pretend((m, say) => say({ type: 'answer', call: m.call, value: { tracks: [] } }), {
      probed: { stopped: false },
    })
    const c = launchPlugin(installed, open, LIMITS)
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Failed to fetch')
    })
    expect(await failing(search(c))).toBe('offline')
    expect(heard.some((m) => m.type === 'load')).toBe(false)
    expect(c.status().state).toBe('ready')
    vi.stubGlobal('fetch', async () => new Response(null, { status: 404 }))
    expect(await failing(search(c))).toBe('worked')
    vi.unstubAllGlobals()
  })

  it('does not run when its stored code is not what was approved', async () => {
    const { open, heard } = pretend(() => {})
    const c = launchPlugin({ ...installed, code: 'export default { getPlayable() {} }' }, open, LIMITS)
    expect(await failing(search(c))).toBe('broken')
    expect(heard.some((m) => m.type === 'load')).toBe(false)
  })

  it('is killed when it hangs, started afresh, and turned off after three times in a row', async () => {
    let well = false
    const { open, lives } = pretend((m, say) => well && say({ type: 'answer', call: m.call, value: { tracks: [] } }))
    const c = launchPlugin(installed, open, LIMITS)
    const told: string[] = []
    c.onStatus!((s) => told.push(s.state))
    expect(await failing(search(c))).toBe('timeout')
    expect(await failing(search(c))).toBe('timeout')
    expect(lives).toEqual({ started: 2, killed: 2 })
    // One good answer and the count starts again.
    well = true
    expect(await failing(search(c))).toBe('worked')
    well = false
    for (let i = 0; i < 3; i++) expect(await failing(search(c))).toBe('timeout')
    expect(c.status()).toMatchObject({ state: 'failed', reason: expect.stringContaining('tres veces') })
    expect(told).toEqual(['failed'])
    const before = lives.started
    expect(await failing(search(c))).toBe('unavailable')
    expect(lives.started).toBe(before)
    // The person says "again".
    well = true
    expect(await c.connect()).toEqual({ state: 'ready' })
    expect(await failing(search(c))).toBe('worked')
  })

  it('is not blamed for saying no', async () => {
    const { open, lives } = pretend((m, say) => say({ type: 'failure', call: m.call, code: 'unauthorised', detail: 'wrong password' }))
    const c = launchPlugin(installed, open, LIMITS)
    for (let i = 0; i < 5; i++) expect(await failing(search(c))).toBe('unauthorised')
    expect(lives).toEqual({ started: 1, killed: 0 })
    expect(c.status().state).toBe('ready')
  })

  it('is turned off when it keeps answering nonsense, or drowns the page in messages', async () => {
    const nonsense = pretend((m, say) => say({ type: 'answer', call: m.call, value: '<h1>hola</h1>' }))
    const c = launchPlugin(installed, nonsense.open, LIMITS)
    for (let i = 0; i < 3; i++) expect(await failing(search(c))).toBe('broken')
    expect(c.status().state).toBe('failed')

    const flood = pretend((m, say) => {
      for (let i = 0; i < 1000; i++) say({ type: 'progress', call: m.call, received: i })
    })
    const d = launchPlugin(installed, flood.open, LIMITS)
    expect(await failing(search(d))).toBe('broken')
    expect(flood.lives.killed).toBe(1)
  })

  it('is not blamed when it was the page that slept', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      let asked = 0
      const { open, lives } = pretend(() => asked++)
      const c = launchPlugin(installed, open, LIMITS)
      for (let i = 1; i <= 4; i++) {
        const work = failing(search(c))
        // The messages travel on the toy clock and the code is checked on the real one.
        while (asked < i) {
          await vi.advanceTimersByTimeAsync(0.01)
          await new Promise((r) => setImmediate(r))
        }
        // The phone was locked for an hour: every clock rings on waking up.
        vi.setSystemTime(Date.now() + 3_600_000)
        await vi.advanceTimersByTimeAsync(LIMITS.search)
        expect(await work).toBe('unavailable')
      }
      expect(lives).toEqual({ started: 4, killed: 4 })
      expect(c.status().state).toBe('ready')
    } finally {
      vi.useRealTimers()
    }
  })

  it('says in its own words what is wrong, unless it is the browser that keeps it from its server', async () => {
    const { open } = pretend((m, say) =>
      say({ type: 'failure', call: m.call, code: 'offline', detail: 'x', words: 'está\napagado: <b>prendelo</b>' }),
    )
    const c = launchPlugin({ ...installed, hosts: ['http://127.0.0.1:8765'] }, open, LIMITS)
    const permission = (state: string) =>
      vi.stubGlobal('navigator', {
        permissions: {
          query: async ({ name }: { name: string }) => {
            if (name === 'local-network-access') throw new TypeError('no such permission')
            return { state: name === 'loopback-network' ? state : 'prompt' }
          },
        },
      })
    permission('prompt')
    await expect(search(c)).rejects.toMatchObject({ code: 'offline', words: 'está apagado: <b>prendelo</b>' })
    expect(await c.connect()).toEqual({ state: 'ready' })
    permission('denied')
    await expect(search(c)).rejects.toMatchObject({ code: 'offline', words: expect.stringContaining('permiso') })
    vi.unstubAllGlobals()
  })

  it('says how to start its program while nobody answers there', async () => {
    let on = false
    const { open } = pretend(
      (m, say) =>
        say(
          on
            ? { type: 'answer', call: m.call, value: m.method === 'search' ? { tracks: [] } : undefined }
            : { type: 'failure', call: m.call, code: 'offline', detail: 'x' },
        ),
      { loaded: { methods: ['connect', 'search', 'getPlayable'] } },
    )
    const link = 'un-bagre://arriba'
    const c = launchPlugin(
      { ...installed, hosts: ['http://127.0.0.1:8765'], manifest: { ...installed.manifest, wake: link } },
      open,
      LIMITS,
    )
    const told: (string | undefined)[] = []
    c.onStatus!(() => told.push(c.wake!()))
    expect(c.wake!()).toBeUndefined()
    for (let i = 0; i < 2; i++) expect(await failing(search(c))).toBe('offline')
    // It may wake up at any time: it goes on being asked.
    expect([c.wake!(), c.status().state]).toEqual([link, 'ready'])
    on = true
    expect(await failing(search(c))).toBe('worked')
    expect(told).toEqual([link, undefined])
    // Just started, it takes a moment.
    on = false
    setTimeout(() => (on = true), 100)
    expect(await c.connect()).toEqual({ state: 'ready' })
    expect(c.wake!()).toBeUndefined()
    on = false
    expect(await c.connect()).toEqual({ state: 'ready' })
    expect(c.wake!()).toBe(link)
    // One that never said how to start it has nothing to show.
    expect(launchPlugin(installed, open, LIMITS).wake).toBeUndefined()
  })

  it('knows what goes with a song, when it says so and it is true', async () => {
    const { open, heard } = pretend((m, say) =>
      say({ type: 'answer', call: m.call, value: { tracks: [{ id: '1', title: 'Tonta' }], list: { name: 7 } } }),
    )
    const can = (similar: boolean) => ({
      ...installed,
      manifest: { ...installed.manifest, capabilities: { ...installed.manifest.capabilities, similar } },
    })
    expect(launchPlugin(can(false), open, LIMITS).similar).toBeUndefined()
    const c = launchPlugin(can(true), open, LIMITS)
    const seed = { id: 'x', title: 'Fuiste', artists: ['Gilda'] }
    expect(await c.similar!(seed)).toEqual({ tracks: [{ id: '1', title: 'Tonta', artists: [], playable: true }] })
    expect(heard.at(-1)).toMatchObject({ type: 'call', method: 'similar', args: [seed] })
  })

  it('can be told to forget a question, and that is not its fault', async () => {
    const { open, heard, lives } = pretend((m, say) => m.call > 1 && say({ type: 'answer', call: m.call, value: { tracks: [] } }))
    const c = launchPlugin(installed, open, LIMITS)
    const stop = new AbortController()
    const work = search(c, stop.signal)
    await until(() => heard.some((m) => m.type === 'call'))
    stop.abort()
    await expect(work).rejects.toMatchObject({ name: 'AbortError' })
    expect(heard.at(-1)).toEqual({ type: 'cancel', call: 1 })
    expect(await failing(search(c))).toBe('worked')
    expect(lives.killed).toBe(0)
    await expect(search(c, stop.signal)).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('may take its time with a long song while it says how far it is, but not for ever', async () => {
    const told: number[] = []
    const slow = (enough: number) =>
      pretend((m, say) => {
        let received = 0
        const tick = setInterval(() => {
          if (++received === enough) {
            clearInterval(tick)
            say({ type: 'answer', call: m.call, value: { kind: 'blob', bytes: new ArrayBuffer(8), mimeType: 'audio/flac' } })
          } else say({ type: 'progress', call: m.call, received, total: enough })
        }, 30)
      })
    const play = (c: SourceConnector) => c.getPlayable('1', { purpose: 'deck', onProgress: (n) => told.push(n) })
    expect(await play(launchPlugin(installed, slow(5).open, LIMITS))).toMatchObject({ kind: 'blob', mimeType: 'audio/flac' })
    expect(told).toEqual([1, 2, 3, 4])
    expect(await failing(play(launchPlugin(installed, slow(1000).open, LIMITS)))).toBe('timeout')
  })

  it('sleeps when nobody asks for anything, and wakes up by itself', async () => {
    const { open, lives } = pretend((m, say) => say({ type: 'answer', call: m.call, value: { tracks: [] } }))
    const c = launchPlugin(installed, open, { ...LIMITS, idle: 30 })
    await search(c)
    await until(() => lives.killed === 1)
    expect(lives.started).toBe(1)
    expect(c.status().state).toBe('ready')
    expect(await failing(search(c))).toBe('worked')
    await c.disconnect()
  })

  it('cannot keep itself awake by talking to itself', async () => {
    let babble: ReturnType<typeof setInterval>
    const { open, lives, heard } = pretend((m, say) => {
      say({ type: 'answer', call: m.call, value: { tracks: [] } })
      babble = setInterval(() => {
        say({ type: 'loaded', methods: [] })
        say({ type: 'probed', through: false, stopped: true, caged: true })
        say({ type: 'answer', call: 99, value: 1 })
      }, 10)
    })
    const c = launchPlugin(installed, open, { ...LIMITS, idle: 60 })
    await search(c)
    await until(() => lives.killed === 1)
    clearInterval(babble!)
    expect(lives.started).toBe(1)
    expect(heard.filter((m) => m.type === 'load')).toHaveLength(1)
  })

  it('says what it needs, who it is connected as, and why it could not', async () => {
    const without = launchPlugin({ ...installed, granted: { mix: true, settings: {} } }, pretend(() => {}).open, LIMITS)
    expect(without.status()).toEqual({ state: 'needs-setup', missing: 'Servidor' })
    expect(await without.connect()).toEqual({ state: 'needs-setup', missing: 'Servidor' })

    const loaded = { methods: ['connect', 'search', 'getPlayable'] }
    const ok = launchPlugin(
      installed,
      pretend((m, say) => say({ type: 'answer', call: m.call, value: { account: 'pato' } }), { loaded }).open,
      LIMITS,
    )
    expect(await ok.connect()).toEqual({ state: 'ready', account: 'pato' })
    const no = launchPlugin(
      installed,
      pretend((m, say) => say({ type: 'failure', call: m.call, code: 'unauthorised', detail: '' }), { loaded }).open,
      LIMITS,
    )
    expect(await no.connect()).toEqual({ state: 'failed', reason: expect.stringContaining('contraseña') })
    const broken = launchPlugin(installed, pretend(() => {}, { loaded: { type: 'refused', detail: 'SyntaxError' } }).open, LIMITS)
    expect(await broken.connect()).toMatchObject({ state: 'failed' })
  })
})

describe('installing one', () => {
  let site: http.Server
  let address: string
  let code = CODE
  beforeAll(async () => {
    site = http.createServer((q, r) => {
      const files: Record<string, string> = {
        '/nas/plugin.json': JSON.stringify(written),
        '/nas/plugin.js': code,
        '/roto/plugin.json': '<html>',
      }
      const body = files[q.url!]
      r.writeHead(body === undefined ? 404 : 200, { 'access-control-allow-origin': '*' }).end(body)
    })
    await new Promise<void>((r) => site.listen(0, '127.0.0.1', r))
    address = `http://127.0.0.1:${(site.address() as AddressInfo).port}`
  })
  afterAll(() => site.close())

  it('tells what it asks for without running it, and keeps the code that was seen', async () => {
    const offer = await inspectPlugin(` ${address}/nas/ `)
    expect(offer).toMatchObject({
      address: `${address}/nas/plugin.json`,
      name: 'Mi NAS',
      hosts: ['https://api.ejemplo.com'],
      wantsToMix: true,
      can: ['buscar temas', 'traer tu biblioteca entera'],
    })
    expect(offer.settings[0]).toEqual({ key: 'server', label: 'Servidor', secret: false, required: true })
    code = 'export default { malo: true }'
    const p = approvePlugin(offer, { mix: true, settings: { server: 'https://musica.casa.ar/navidrome', password: ' con espacios ' } })
    expect(p.code).toBe(CODE)
    expect(p.hosts).toEqual(['https://api.ejemplo.com', 'https://musica.casa.ar'])
    expect(p.granted.settings).toEqual({ server: 'https://musica.casa.ar/navidrome', password: ' con espacios ' })
    // It is stored: nothing in it may be more than data.
    expect(structuredClone(p)).toEqual(p)
    expect(JSON.parse(JSON.stringify(p))).toEqual(p)
  })

  it('completes the address of a server as people write it', async () => {
    const offer = await inspectPlugin(`${address}/nas/plugin.json`)
    const typed = (server: string) => approvePlugin(offer, { mix: false, settings: { server } }).hosts[1]
    expect(typed('musica.casa.ar')).toBe('https://musica.casa.ar')
    expect(typed(' 192.168.0.10:4533 ')).toBe('http://192.168.0.10:4533')
    expect(typed('nas:4533/musica')).toBe('http://nas:4533')
    expect(() => typed('https://*.casa.ar')).toThrow('no sirve como dirección')
    expect(() => typed('')).toThrow('Falta completar «Servidor»')
  })

  it('refuses what is not a plugin, in plain words', async () => {
    await expect(inspectPlugin(`${address}/nada`)).rejects.toThrow('No encontré un plugin')
    await expect(inspectPlugin(`${address}/roto`)).rejects.toThrow('no hay un plugin')
    await expect(inspectPlugin('http://ejemplo.com/plugin.json')).rejects.toThrow('https://')
    await expect(inspectPlugin('javascript:alert(1)')).rejects.toThrow('https://')
  })
})

it('the example in the guide for authors works as it is written', async () => {
  const guide = readFileSync(new URL('../../plugins/README.md', import.meta.url), 'utf8')
  const block = (language: string) => new RegExp('```' + language + '\\n([^`]*(?:`[^`]+`[^`]*)*?)```').exec(guide)![1]
  expect(readManifest(JSON.parse(block('json')))).toMatchObject({ id: 'mi-nas', settings: [{ key: 'server', address: true }] })
  const { default: plugin } = (await import(/* @vite-ignore */ `data:text/javascript,${encodeURIComponent(block('js'))}`)) as {
    default: Plugin
  }
  vi.stubGlobal('fetch', async (url: string) => Response.json([{ archivo: 'a.mp3', titulo: url, artista: 'Pato' }]))
  const context = {
    settings: { server: 'https://nas.casa' },
    signal: new AbortController().signal,
    purpose: 'deck' as const,
    progress() {},
    fail: () => new Error(),
  }
  const { tracks } = await plugin.search!({ text: 'cumbia y más' }, context)
  vi.unstubAllGlobals()
  expect(readTrack(tracks[0], ['https://nas.casa'])).toEqual({
    id: 'a.mp3',
    title: 'https://nas.casa/buscar?q=cumbia%20y%20m%C3%A1s',
    artists: ['Pato'],
    playable: true,
  })
  expect(readPlayable(await plugin.getPlayable('a.mp3', context), ['https://nas.casa'])).toEqual({
    kind: 'audio',
    url: 'https://nas.casa/a.mp3',
    mimeType: 'audio/mpeg',
  })
})
