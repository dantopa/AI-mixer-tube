import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import type * as Contract from '../../src/sources/contract.ts'
import { readTrack } from '../../src/sources/plugins/answers.ts'
import { readManifest } from '../../src/sources/plugins/manifest.ts'
import type * as Sdk from '../../plugins/sdk/index.d.ts'
// @ts-expect-error Plain JavaScript, checked on its own (npx tsc -p plugins).
import subsonic from '../../plugins/subsonic/plugin.js'
import { PASSWORD, startSubsonic, USER, type FakeSubsonic } from './plugins-subsonic-server.ts'

const plugin = subsonic as Required<Sdk.Plugin>
let server: FakeSubsonic
beforeEach(async () => {
  server = await startSubsonic(1203)
})
afterEach(() => server.close())

const context = (over: Record<string, string> = {}) => ({
  settings: { server: `${server.url}/musica`, user: USER, password: PASSWORD, ...over },
  signal: new AbortController().signal,
  progress() {},
  fail: (code: Sdk.ErrorCode, detail: string, more?: object) => Object.assign(new Error(detail), { code, ...more }),
  purpose: 'deck' as const,
})
const codeOf = (work: Promise<unknown>) =>
  work.then(
    () => 'worked',
    (e: { code?: string }) => e.code,
  )

describe('the example plugin, for a Subsonic server', () => {
  it('has a manifest the app accepts', () => {
    const m = readManifest(JSON.parse(readFileSync(new URL('../../plugins/subsonic/plugin.json', import.meta.url), 'utf8')))
    expect(m).toMatchObject({ id: 'subsonic', code: 'plugin.js', hosts: [] })
    expect(m.settings.map((s) => [s.key, s.address, s.secret, s.required])).toEqual([
      ['server', true, false, true],
      ['user', false, false, true],
      ['password', false, true, true],
    ])
  })

  it('proves who it is without ever sending the password', async () => {
    expect(await plugin.connect(context())).toEqual({ account: USER })
    expect(await codeOf(plugin.connect(context({ password: 'otra' })))).toBe('unauthorised')
    await plugin.search({ text: 'cumbia' }, context())
    await plugin.getPlayable('s1', context())
    expect(server.asked.length).toBeGreaterThan(3)
    for (const url of server.asked) {
      expect(url.searchParams.has('p')).toBe(false)
      expect(decodeURIComponent(url.href.replaceAll('+', ' '))).not.toContain(PASSWORD)
    }
    // A new pinch of salt every time.
    expect(new Set(server.asked.map((u) => u.searchParams.get('s'))).size).toBe(server.asked.length)
  })

  it('finds songs and describes them the way the app wants', async () => {
    const { tracks } = await plugin.search({ text: 'cumbia 1', limit: 5 }, context())
    expect(tracks).toHaveLength(5)
    const hosts = [server.url]
    expect(readTrack(tracks[0], hosts)).toEqual({
      id: 's1',
      title: 'Cumbia 1',
      artists: ['Los del Río', 'La Corriente'],
      album: 'Aguas arriba',
      albumArtist: 'Los del Río',
      year: 1998,
      durationSec: 201,
      isrc: 'ARF040100001',
      mbid: '189002e7-3285-4e2e-92a3-7f6c30d407a2',
      bpm: 92,
      artworkUrl: expect.stringContaining('/musica/rest/getCoverArt?'),
      sizeBytes: 4,
      mimeType: 'audio/wav',
      playable: true,
    })
    // What a server does not know comes empty (0, "", []) and is left out.
    const plain = readTrack((await plugin.search({ text: 'cumbia 0' }, context())).tracks[0], hosts)
    expect(plain).toMatchObject({ artists: ['Los del Río'] })
    for (const field of ['bpm', 'mbid', 'isrc', 'albumArtist']) expect(plain).not.toHaveProperty(field)
    expect(await plugin.search({ text: 'no existe' }, context())).toEqual({ tracks: [] })
  })

  it('goes through the whole library, page by page', async () => {
    const ids = new Set<string>()
    let cursor: string | undefined
    let pages = 0
    do {
      const page: Sdk.ScanPage = await plugin.scan(cursor, context())
      page.tracks.forEach((t) => ids.add(t.id))
      cursor = page.next
      pages++
    } while (cursor)
    expect([ids.size, pages]).toEqual([1203, 3])
  })

  it('asks for the original, or for an MP3 when a browser could not open it', async () => {
    const original = await plugin.getPlayable('s1', context())
    expect(original).toMatchObject({ kind: 'audio', mimeType: 'audio/wav', sizeBytes: 4 })
    expect(original.kind === 'audio' && (await (await fetch(original.url)).arrayBuffer()).byteLength).toBe(4)
    const turned = await plugin.getPlayable('s2', context())
    expect(turned).toMatchObject({ kind: 'audio', mimeType: 'audio/mpeg' })
    expect(turned.kind === 'audio' && new URL(turned.url).searchParams.get('format')).toBe('mp3')
  })

  it('tells one trouble from another', async () => {
    expect(await codeOf(plugin.getPlayable('nada', context()))).toBe('unavailable')
    expect(await codeOf(plugin.connect(context({ server: server.url })))).toBe('broken')
    server.broken = 429
    await expect(plugin.connect(context())).rejects.toMatchObject({ code: 'rate-limited', retryAfterMs: 7000 })
    server.broken = 500
    expect(await codeOf(plugin.connect(context()))).toBe('broken')
  })

  it('takes the address as it is copied from the browser', async () => {
    for (const typed of ['/musica/', '/musica/app/#/album/all', '/musica/app', '/musica/rest/'])
      expect(await plugin.connect(context({ server: server.url + typed })), typed).toEqual({ account: USER })
  })
})

/** Two types that are exactly each other. */
type Same<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false

/** Whatever a plugin fetched is not at hand: that is for files on this device. */
type Bytes<P> = Omit<Extract<P, { kind: 'blob' }>, 'atHand'>

it('the types given to authors are the ones of the contract', () => {
  const same: [
    Same<Sdk.Track, Contract.SourceTrack>,
    Same<Sdk.SearchPage, Contract.SearchPage>,
    Same<Sdk.ScanPage, Contract.ScanPage>,
    Same<Bytes<Sdk.Playable>, Bytes<Contract.Playable>>,
    Same<Exclude<Sdk.Playable, { kind: 'blob' }>, Exclude<Contract.Playable, { kind: 'blob' }>>,
    Same<Sdk.Purpose, Contract.PlayableRequest['purpose']>,
  ] = [true, true, true, true, true, true]
  // The compiler does the checking.
  expect(same).toHaveLength(6)
})
