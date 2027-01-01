import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CONTRACT_VERSION, type SourceConnector } from '../../src/sources/contract.ts'
import { Registry } from '../../src/sources/registry.ts'
import { MemoryStore } from '../../src/sources/storage/store.ts'
import { Fake, now, text, world } from './fake.ts'

/** Written as somebody would who only read the contract. Nothing else in the repository knows it exists. */
const cassettes: SourceConnector = {
  id: 'cassettes',
  name: 'Los casetes del tío',
  blurb: 'Una caja de zapatos llena de joyas.',
  apiVersion: CONTRACT_VERSION,
  capabilities: { search: true, libraryScan: false, pick: false, canMix: true, mixWith: 'any', keep: 'session' },
  status: () => ({ state: 'ready' }),
  connect: async () => ({ state: 'ready' }),
  disconnect: async () => {},
  search: async () => ({
    tracks: [{ id: 'lado-b/3', title: 'Cumbia sobre el río (rebajada)', artists: ['Celso Piña'], durationSec: 311, playable: true }],
  }),
  getPlayable: async (id) => ({ kind: 'blob', blob: new Blob([`tape ${id}`]), mimeType: 'audio/mpeg' }),
}

describe('a source nobody had heard of', () => {
  it('is listed, searched, chosen, put in order and played without touching anything else', async () => {
    const { library } = await world([new Fake('a'), cassettes])
    expect(library.sources().find((s) => s.id === 'cassettes')).toMatchObject({
      name: 'Los casetes del tío',
      blurb: 'Una caja de zapatos llena de joyas.',
      state: 'ready',
      enabled: true,
      searches: true,
      mixes: true,
      plugin: false,
    })
    let id = ''
    await library.search('rio', new AbortController().signal, (f) => (id = f.tunes[0]?.id ?? id))
    expect(library.tune(id)).toMatchObject({ title: 'Cumbia sobre el río', version: 'rebajada', artist: 'Celso Piña' })
    library.choose(id, 'artist', 'cassettes')
    library.setOrder(['cassettes', 'a'])
    const audio = await library.openForDeck(id, now())
    expect(audio.source).toBe('cassettes')
    expect(text(library.unseal(audio))).toBe('tape lado-b/3')
  })

  it('whose permission runs out is renewed with a tap, even if nobody ever had to connect it', async () => {
    const a = new Fake('a', { songs: [{ id: '1', title: 'Olvídala', artists: ['Los Palmeras'], playable: true }] })
    const { library } = await world([a])
    const [t] = await library.pick('a')
    const [before] = library.sources()
    expect(before).toMatchObject({ here: false, connects: false, detail: undefined })
    a.become({ state: 'expired' })
    expect(library.sources()[0]).toMatchObject({ state: 'expired', connects: true, detail: 'Se venció el permiso. Un toque y sigue.' })
    expect(library.tune(t.id)!.offers).toMatchObject([{ available: false, why: 'se le venció el permiso' }])
    await library.connect('a')
    expect(library.sources()[0]).toEqual(before)
    expect(library.tune(t.id)!.offers).toMatchObject([{ available: true, mixable: true }])
  })

  it('of another version of the contract is not let in', async () => {
    const registry = await Registry.open(new MemoryStore())
    expect(() => registry.add({ ...cassettes, apiVersion: '2.0' })).toThrow('version 2.0')
    expect(() => registry.add({ ...cassettes, apiVersion: '1.9' })).toThrow('version 1.9')
  })

  it('needs no change in the app: outside its connector, no source is named in any file', () => {
    const src = join(import.meta.dirname, '../../src')
    const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => /\.(ts|tsx)$/.test(f))
    // The connectors themselves, the code every source shares about files, and the one list of which sources there are.
    const allowed = /^sources\/(connectors\/|index\.ts$)/
    const names = /(['"`])(local|drive|audius|sampler|spotify|tidal|subsonic|navidrome|youtube|youtube[ -]music)\1/i
    // Comments may give examples; code may not.
    const code = (f: string) => readFileSync(join(src, f), 'utf8').replace(/\/\*[\s\S]*?\*\/|(^|\s)\/\/.*$/gm, '')
    const guilty = files.filter((f) => !allowed.test(f) && names.test(code(f)))
    expect(files.length).toBeGreaterThan(40)
    expect(guilty).toEqual([])
  })
})
