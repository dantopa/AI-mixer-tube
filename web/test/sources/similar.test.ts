import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Finding } from '../../src/app/library.ts'
import type { Seed } from '../../src/sources/contract.ts'
import { SourceError } from '../../src/sources/errors.ts'
import { Fake, song, world } from './fake.ts'

afterEach(() => vi.restoreAllMocks())
const going = () => new AbortController().signal

describe('a link', () => {
  it('is only shown to the sources that open links, and what is there keeps its name and its order', async () => {
    const plain = new Fake('plain')
    const opener = new Fake('opener', { capabilities: { links: true } })
    const told: string[] = []
    plain.searching = async ({ text }) => (told.push(text), { tracks: [] })
    opener.searching = async () => ({ tracks: [song('Fuiste', 'Gilda'), song('Tonta', 'Ráfaga')], list: { name: 'Bailanta' } })
    const { library } = await world([plain, opener])
    expect(library.sources().map((s) => s.links)).toEqual([false, true])
    let last!: Finding
    await library.search('Mirá https://lista.test/1', going(), (f) => (last = f))
    expect(last).toMatchObject({ list: 'Bailanta', tunes: [{ title: 'Fuiste' }, { title: 'Tonta' }], waiting: [] })
    expect(told).toEqual([])
    // Words are for everybody, and whatever a source calls its answer, it is not a list.
    await library.search('fuiste', going(), (f) => (last = f))
    expect(told).toEqual(['fuiste'])
    expect(last.list).toBeUndefined()
  })
})

describe('songs like another one', () => {
  const capabilities = { similar: true }

  it('come from who has the song, asked by its own id, and then from anybody who knows it by name', async () => {
    const other = new Fake('other', { capabilities })
    const own = new Fake('own', { capabilities, songs: [song('Fuiste', 'Gilda', { id: 'g1', durationSec: 183 })] })
    const asked: [string, Seed][] = []
    other.goesWith = async (seed) => (asked.push(['other', seed]), { tracks: [song('Tonta', 'Ráfaga')] })
    own.goesWith = async (seed) => (asked.push(['own', seed]), { tracks: [] })
    const { library } = await world([other, own])
    const [fuiste] = await library.pick('own')
    expect((await library.similar(fuiste.id, [], going())).map((t) => t.title)).toEqual(['Tonta'])
    expect(asked).toEqual([
      ['own', { id: 'g1', title: 'Fuiste', artists: ['Gilda'], durationSec: 183 }],
      ['other', { title: 'Fuiste', artists: ['Gilda'], durationSec: 183 }],
    ])
  })

  it('are not the same one again, nor another version of one that is already there', async () => {
    const a = new Fake('a', { capabilities, songs: [song('Fuiste', 'Gilda'), song('Olvídala')] })
    a.goesWith = async () => ({
      tracks: [
        song('Fuiste (En Vivo)', 'Gilda'),
        song('OLVIDALA', 'Otra Banda'),
        song('Tonta', 'Ráfaga'),
        song('Tonta (Remix)', 'Ráfaga'),
        song('Paisaje', 'Gilda'),
      ],
    })
    const { library } = await world([a])
    const [fuiste, olvidala] = await library.pick('a')
    expect((await library.similar(fuiste.id, [olvidala.id], going())).map((t) => t.title)).toEqual(['Tonta', 'Paisaje'])
  })

  it('are nobody\u2019s business when no source knows, and a failure is told only when nobody else answered', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const deaf = new Fake('deaf', { songs: [song('Fuiste', 'Gilda')] })
    const down = new Fake('down', { name: 'Radio', capabilities })
    const fine = new Fake('fine', { capabilities })
    down.goesWith = () => Promise.reject(new SourceError('offline', 'x', { words: 'está apagada: prendela' }))
    fine.goesWith = async () => ({ tracks: [song('Tonta', 'Ráfaga')] })
    const { library } = await world([deaf, down, fine])
    const [fuiste] = await library.pick('deaf')
    expect(await library.similar(fuiste.id, [], going())).toHaveLength(1)
    library.setEnabled('fine', false)
    await expect(library.similar(fuiste.id, [], going())).rejects.toThrow('Radio: está apagada: prendela.')
    library.setEnabled('down', false)
    expect(await library.similar(fuiste.id, [], going())).toEqual([])
  })

  it('are forgotten when the one who asked leaves', async () => {
    const a = new Fake('a', { capabilities, songs: [song('Fuiste', 'Gilda')] })
    a.goesWith = () => new Promise(() => {})
    const { library } = await world([a])
    const [fuiste] = await library.pick('a')
    const stop = new AbortController()
    const asking = library.similar(fuiste.id, [], stop.signal)
    stop.abort()
    await expect(asking).rejects.toMatchObject({ name: 'AbortError' })
  })
})
