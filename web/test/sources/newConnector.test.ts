import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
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
  search: async () => ({ tracks: [{ id: 'lado-b/3', title: 'Cumbia sobre el río (rebajada)', artists: ['Celso Piña'], durationSec: 311, playable: true }] }),
  getPlayable: async (id) => ({ kind: 'blob', blob: new Blob([`tape ${id}`]), mimeType: 'audio/mpeg' }),
}

describe('a source nobody had heard of', () => {
  it('is listed, searched, chosen, put in order and played without touching anything else', async () => {
    const { library } = await world([new Fake('a'), cassettes])
    expect(library.sources().find((s) => s.id === 'cassettes')).toMatchObject({ name: 'Los casetes del tío', blurb: 'Una caja de zapatos llena de joyas.', state: 'ready', enabled: true, searches: true, mixes: true, plugin: false })
    let id = ''
    await library.search('rio', new AbortController().signal, (f) => (id = f.tunes[0]?.id ?? id))
    expect(library.tune(id)).toMatchObject({ title: 'Cumbia sobre el río', version: 'rebajada', artist: 'Celso Piña' })
    library.choose(id, 'artist', 'cassettes')
    library.setOrder(['cassettes', 'a'])
    const audio = await library.openForDeck(id, now())
    expect(audio.source).toBe('cassettes')
    expect(text(library.unseal(audio))).toBe('tape lado-b/3')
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
    const names = /(['"`])(local|drive|audius|spotify|tidal|subsonic|navidrome)\1/i
    const guilty = files.filter((f) => !allowed.test(relative('.', f)) && names.test(readFileSync(join(src, f), 'utf8')))
    expect(files.length).toBeGreaterThan(40)
    expect(guilty).toEqual([])
  })
})
