import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { LocalFiles } from '../../src/sources/connectors/local/connector.ts'
import { parseKey } from '../../src/sources/mapping/keys.ts'
import { titleFrom } from '../../src/sources/media/formats.ts'
import { MemoryShelf } from '../../src/sources/storage/shelf.ts'
import { MemoryStore } from '../../src/sources/storage/store.ts'

const raw = (name: string) => new Uint8Array(readFileSync(join(import.meta.dirname, 'files', name)))
const file = (name: string, as = name) => new File([raw(name)], as)
/** What Chromium answers: everything here but Apple Lossless and WMA. */
const chromium = (type: string) => /^audio\/(mpeg|flac|wav|mp4; codecs="mp4a)/.test(type)

let store: MemoryStore
let copies: MemoryShelf
beforeEach(() => {
  store = new MemoryStore()
  copies = new MemoryShelf()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
const open = (over: Partial<Parameters<typeof LocalFiles.open>[0]> = {}) => LocalFiles.open({ store, copies, canPlay: chromium, ...over })
/** As the app finds it after being closed. */
const anotherDay = async (c: LocalFiles) => {
  await c.settled()
  await store.flush()
  return open()
}
const bytesOf = async (c: LocalFiles, id: string) => {
  const p = await c.getPlayable(id)
  return p.kind === 'blob' ? new Uint8Array(await p.blob.arrayBuffer()) : null
}

describe('what a file says about itself', () => {
  it('is read from the tags of each format', async () => {
    const c = await open({ keepCover: async (p) => `${p.type} ${p.size > 0}` })
    const { tracks, refused } = await c.take([file('tagged.mp3'), file('tagged.flac'), file('tagged.m4a')])
    expect(refused).toEqual([])
    expect(tracks).toMatchObject([
      {
        title: 'Bombón asesino (En vivo)',
        artists: ['Los Palmeras'],
        album: 'Un sentimiento',
        albumArtist: 'Los Palmeras',
        year: 2004,
        isrc: 'ARF410300123',
        bpm: 95,
        key: { tonic: 9, mode: 'minor' },
        artworkUrl: 'image/png true',
        mimeType: 'audio/mpeg',
      },
      {
        title: 'Olvídala',
        artists: ['Los Palmeras'],
        isrc: 'AR-F41-03-00124',
        mbid: '0bb4d0d8-4f4c-4b1b-8d2a-5b6e1b1d9a11',
        key: { tonic: 9, mode: 'minor' },
      },
      { title: 'Soy sabalero', artists: ['Los Palmeras'] },
    ])
    for (const t of tracks) expect(Math.abs(t.durationSec! - 1)).toBeLessThan(0.1)
  })

  it('is read from its name when it has no tags', async () => {
    const c = await open()
    const { tracks } = await c.take([file('bare.wav', '03 - Damas_Gratis - Alza la mano.wav')])
    expect(tracks).toMatchObject([{ title: 'Damas Gratis - Alza la mano', artists: [] }])
  })

  it('finds the recording that MusicBrainz Picard wrote in an MP3', async () => {
    const id = '0bb4d0d8-4f4c-4b1b-8d2a-5b6e1b1d9a11'
    const body = new TextEncoder().encode(`http://musicbrainz.org\0${id}`)
    const size = (n: number) => [(n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127]
    const frame = [...new TextEncoder().encode('UFID'), ...size(body.length), 0, 0, ...body]
    const tag = new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0, ...size(frame.length), ...frame])
    // The file's own tag, cut off: its size is in its header.
    const old = raw('tagged.mp3')
    const audio = old.subarray(10 + ((old[6] << 21) | (old[7] << 14) | (old[8] << 7) | old[9]))
    const { tracks } = await (await open()).take([new File([tag, audio], 'x.mp3')])
    expect(tracks).toMatchObject([{ mbid: id }])
  })

  it.each([
    ['01 Track.mp3', 'Track'],
    ['03 - Los_Palmeras - Bombón asesino.mp3', 'Los Palmeras - Bombón asesino'],
    ['99 Luftballons.flac', 'Luftballons'],
    ['1999.mp3', '1999'],
    ['7.wav', '7'],
    ['Vol. 3.mp3', 'Vol. 3'],
  ])('the name %s gives %s', (name, title) => expect(titleFrom(name)).toBe(title))

  it.each([
    ['A minor', 9, 'minor'],
    ['Am', 9, 'minor'],
    ['8A', 9, 'minor'],
    ['1m', 9, 'minor'],
    ['G flat minor', 6, 'minor'],
    ['F#m', 6, 'minor'],
    ['11A', 6, 'minor'],
    ['C', 0, 'major'],
    ['8B', 0, 'major'],
    ['1d', 0, 'major'],
    ['Bbmaj', 10, 'major'],
    ['E♭ major', 3, 'major'],
    ['5B', 3, 'major'],
  ])('the key %s is %i %s', (text, tonic, mode) => expect(parseKey(text)).toEqual({ tonic, mode }))
  it('a key nobody can read is no key', () => expect(['', 'H', '13A', 'o', 'All'].map(parseKey)).toEqual(Array(5).fill(undefined)))
})

describe('what cannot be taken', () => {
  it('is named, with its format and what to do', async () => {
    const c = await open()
    const { tracks, refused } = await c.take([
      file('old.wma'),
      file('lossless.m4a'),
      file('mute.mp4'),
      new File(['hola'], 'nota.txt'),
      new File([raw('tagged.flac').slice(0, 60)], 'cortado.flac'),
      file('tagged.mp3'),
    ])
    expect(tracks).toHaveLength(1)
    expect(Object.fromEntries(refused.map((r) => [r.name, r.why]))).toEqual({
      'old.wma': 'este navegador no entiende WMA. Pasalo a MP3 y lo agarro',
      'lossless.m4a': 'este navegador no entiende Apple Lossless (ALAC). Pasalo a MP3 y lo agarro',
      'mute.mp4': 'es un video mudo',
      'nota.txt': 'no es un archivo de música',
      'cortado.flac': 'está roto o incompleto',
    })
  })

  it('depends on the browser: Safari takes Apple Lossless', async () => {
    const c = await open({ canPlay: (t) => t.includes('alac') })
    expect(await c.take([file('lossless.m4a')])).toMatchObject({ tracks: [{ title: 'lossless' }], refused: [] })
  })
})

describe('getting a file back', () => {
  it('gives the very file, during the visit', async () => {
    const c = await open()
    const { tracks } = await c.take([file('tagged.mp3')])
    expect(await bytesOf(c, tracks[0].id)).toEqual(raw('tagged.mp3'))
    expect(await c.getPlayable(tracks[0].id)).toMatchObject({ kind: 'blob', atHand: true })
  })

  it('of a video, gives only its audio, and always the same bytes', async () => {
    const c = await open()
    const { tracks } = await c.take([file('clip.mp4')])
    const once = await bytesOf(c, tracks[0].id)
    expect(once!.length).toBeLessThan(raw('clip.mp4').length)
    const later = await anotherDay(c)
    expect(await bytesOf(later, tracks[0].id)).toEqual(once)
  })

  it('where the browser forgets files, gives the copy another day', async () => {
    const c = await open()
    const { tracks } = await c.take([file('tagged.mp3')])
    const later = await anotherDay(c)
    expect(later.holds(tracks[0].id)).toBe(true)
    expect(later.used).toBe(raw('tagged.mp3').length)
    expect(await bytesOf(later, tracks[0].id)).toEqual(raw('tagged.mp3'))
  })

  it('says how many did not fit, and plays them anyway while the page is open', async () => {
    copies.write = () => Promise.reject(new DOMException('full', 'QuotaExceededError'))
    const c = await open()
    const { tracks } = await c.take([file('tagged.mp3'), file('tagged.flac')])
    await c.settled()
    expect(c.status()).toEqual({ state: 'ready', note: '2 temas no entraron y duran hasta que cierres la página.' })
    expect(await bytesOf(c, tracks[0].id)).toEqual(raw('tagged.mp3'))
    await expect((await anotherDay(c)).getPlayable(tracks[0].id)).rejects.toMatchObject({
      code: 'unavailable',
      message: 'the page was closed since',
    })
  })

  it('knows a file by what it is, not by its name', async () => {
    const c = await open()
    const [a, b, d] = (await c.take([file('tagged.mp3'), file('tagged.mp3', 'otro nombre.mp3'), file('tagged.flac')])).tracks
    expect(b.id).toBe(a.id)
    expect(d.id).not.toBe(a.id)
  })

  it('forgets a file, and its copy with it', async () => {
    const c = await open()
    const { tracks } = await c.take([file('tagged.mp3')])
    await c.settled()
    expect((await copies.list()).size).toBe(1)
    await c.forget(tracks[0].id)
    expect((await copies.list()).size).toBe(0)
    expect(c.holds(tracks[0].id)).toBe(false)
  })
})

describe('where the browser remembers files', () => {
  /** A handle as Chromium gives it: it asks for permission again on every visit. */
  const handle = (f: File, state: { now: PermissionState; asks: number; gone?: boolean }) => ({
    kind: 'file' as const,
    name: f.name,
    getFile: async () => {
      if (state.gone) throw new DOMException('moved', 'NotFoundError')
      if (state.now !== 'granted') throw new DOMException('no', 'NotAllowedError')
      return f
    },
    queryPermission: async () => state.now,
    requestPermission: async () => (state.asks++, (state.now = 'granted')),
  })
  /** The test's storage cannot clone functions, as the browser's can clone handles. */
  const remembering = () => {
    const kept = new Map<string, unknown>()
    return {
      all: async () => [...kept],
      get: async (_: string, k: string) => kept.get(k),
      put: (_: string, k: string, v: unknown) => void kept.set(k, v),
      remove: (_: string, k: string) => void kept.delete(k),
      flush: async () => {},
      failure: null,
      onFailure: null,
    } as unknown as MemoryStore
  }
  const pickable = async (names: string[], state: { now: PermissionState; asks: number; gone?: boolean }) => {
    vi.stubGlobal('showOpenFilePicker', async () => names.map((n) => handle(file(n), state)))
    const disk = remembering()
    const c = await open({ store: disk })
    const { tracks } = await c.pick()
    vi.unstubAllGlobals()
    return { c, tracks, disk }
  }

  it('makes no copies, and after a visit one yes brings them all back', async () => {
    const state = { now: 'granted' as PermissionState, asks: 0 }
    const { tracks, disk } = await pickable(['tagged.mp3', 'tagged.flac'], state)
    expect((await copies.list()).size).toBe(0)
    state.now = 'prompt'
    const later = await open({ store: disk })
    expect(later.status()).toEqual({ state: 'expired' })
    expect(later.holds(tracks[0].id)).toBe(false)
    await expect(later.getPlayable(tracks[0].id)).rejects.toMatchObject({ code: 'unauthorised' })
    expect(await later.connect()).toEqual({ state: 'ready' })
    expect(state.asks).toBe(1)
    expect(await bytesOf(later, tracks[1].id)).toEqual(raw('tagged.flac'))
  })

  it('a file that was moved is not there any more', async () => {
    const state: { now: PermissionState; asks: number; gone?: boolean } = { now: 'granted', asks: 0 }
    const { tracks, disk } = await pickable(['tagged.mp3'], state)
    state.gone = true
    const later = await open({ store: disk })
    expect(later.holds(tracks[0].id)).toBe(true)
    await expect(later.getPlayable(tracks[0].id)).rejects.toMatchObject({ code: 'unavailable' })
    expect(later.holds(tracks[0].id)).toBe(false)
  })
})
