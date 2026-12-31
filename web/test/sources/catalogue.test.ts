import { describe, expect, it } from 'vitest'
import { Catalogue } from '../../src/sources/catalogue/catalogue.ts'
import { MemoryStore } from '../../src/sources/storage/store.ts'
import { Fake, settle, song, world } from './fake.ts'

describe('the catalogue', () => {
  it('keeps a song nobody has any more, as not available', async () => {
    const a = new Fake('a', { songs: [song('Bombón asesino'), song('Olvídala')] })
    const { library, again } = await world([a])
    library.scan('a', true)
    await settle()
    const [gone] = a.songs.splice(0, 1)
    library.scan('a', true)
    await settle()
    const find = async (l: typeof library) => l.recent(10).find((t) => t.title === gone.title)!
    for (const l of [library, await again()]) {
      const t = await find(l)
      expect(t.offers).toEqual([{ source: 'a', name: 'A', available: false, mixable: false, why: 'ya no lo tiene' }])
      await expect(l.openForDeck(t.id, { neighbours: [], signal: new AbortController().signal })).rejects.toThrow('ya no lo tiene')
    }
    expect(library.recent(10)).toHaveLength(2)
  })

  it('has one entry for a song that several sources have, and offers all of them', async () => {
    const a = new Fake('a', { songs: [song('Bombón asesino')] })
    const b = new Fake('b', { songs: [song('BOMBÓN ASESINO (Video Oficial)', 'los palmeras', { durationSec: 201 })] })
    const { library } = await world([a, b])
    const [one] = await library.pick('a')
    const [same] = await library.pick('b')
    expect(same.id).toBe(one.id)
    expect(library.tune(one.id)!.offers.map((o) => o.source)).toEqual(['a', 'b'])
    expect(library.recent(10)).toHaveLength(1)
  })

  it('never puts a remix with its original, whichever comes first', async () => {
    for (const order of [
      ['Muchacha triste', 'Muchacha triste (Raztha Remix)'],
      ['Muchacha triste (Raztha Remix)', 'Muchacha triste'],
    ]) {
      const a = new Fake('a', { songs: order.map((t) => song(t)) })
      const { library } = await world([a])
      const tunes = await library.pick('a')
      expect(new Set(tunes.map((t) => t.id)).size).toBe(2)
      expect(tunes.map((t) => t.version)).toEqual(order.map((t) => (t.includes('Remix') ? 'Raztha Remix' : undefined)))
    }
  })

  it('does not put a remix with its original when only the source knows it is one', async () => {
    const a = new Fake('a', { songs: [song('Pop Dat', '4B')] })
    const b = new Fake('b', { songs: [song('Pop Dat', '4B', { versionNote: 'remix' })] })
    const { library } = await world([a, b])
    const [one] = await library.pick('a')
    const [other] = await library.pick('b')
    expect(other.id).not.toBe(one.id)
    expect(other.version).toBe('remix')
  })

  it('takes "Artist - Song" apart only when nobody signs it', async () => {
    const a = new Fake('a', { songs: [song('Damas Gratis - Alza la mano', ''), song('Hamdi - Skanka (Dabow Cumbia Flip)', 'Dabow')] })
    const { library } = await world([a])
    const [untagged, upload] = await library.pick('a')
    expect(untagged).toMatchObject({ title: 'Alza la mano', artist: 'Damas Gratis' })
    expect(upload).toMatchObject({ title: 'Hamdi - Skanka', version: 'Dabow Cumbia Flip', artist: 'Dabow' })
  })

  it('believes our own measure over what a source says', async () => {
    const store = new MemoryStore()
    const c = await Catalogue.open(store)
    const link = c.add('a', song('Bombón asesino', 'Los Palmeras', { bpm: 190, key: { tonic: 9, mode: 'minor' } }))
    expect(c.bestMeasure(link.recordingId, 'bpm')).toMatchObject({ value: 190, origin: 'source', sourceId: 'a' })
    c.measure(link.recordingId, { kind: 'bpm', value: 95, origin: 'analysis', confidence: 0.9, at: 1 })
    expect(c.bestMeasure(link.recordingId, 'bpm')).toMatchObject({ value: 95, origin: 'analysis' })
    // Seeing the song again does not bring the source's opinion back to the top, nor pile up copies of it.
    c.add('a', { ...link.track, bpm: 191 })
    expect(c.bestMeasure(link.recordingId, 'bpm')).toMatchObject({ value: 95 })
    expect(
      c
        .measuresOf(link.recordingId)
        .filter((m) => m.kind === 'bpm')
        .map((m) => m.value)
        .sort(),
    ).toEqual([191, 95])
  })

  it('searches by any words, whole or begun, with or without accents', async () => {
    const a = new Fake('a', { songs: [song('Bombón asesino', 'Los Palmeras', { album: 'Un sentimiento' }), song('Olvídala')] })
    const { library } = await world([a])
    await library.pick('a')
    const search = async (words: string) => {
      let titles: string[] = []
      a.searching = async () => ({ tracks: [] })
      await library.search(words, new AbortController().signal, (f) => (titles = f.tunes.map((t) => t.title)))
      return titles
    }
    expect(await search('bombon')).toEqual(['Bombón asesino'])
    expect(await search('palm OLVID')).toEqual(['Olvídala'])
    expect(await search('sentimiento')).toEqual(['Bombón asesino'])
    expect(await search('palmeras')).toHaveLength(2)
    expect(await search('asesina')).toEqual([])
  })
})

describe('what a person corrects', () => {
  const setUp = async () => {
    const a = new Fake('a', {
      songs: [
        song('Muchacha triste', 'Los Fantasmas del Caribe'),
        song('Muchacha triste', 'Los Fantasmas del Caribe', { durationSec: 207 }),
      ],
    })
    const w = await world([a])
    w.library.scan('a', true)
    await settle()
    return { a, ...w, first: a.songs[0], second: a.songs[1] }
  }

  it('is asked for when it is not sure, and never assigned silently', async () => {
    const { library } = await setUp()
    expect(library.recent(10)).toHaveLength(2)
    const [doubt] = library.doubts()
    expect(doubt.maybe.map((t) => t.id)).not.toContain(doubt.tune.id)
    expect(doubt.maybe).toHaveLength(1)
  })

  it('"it is the same one" survives scans, changed data and restarts', async () => {
    const { a, library, again, second } = await setUp()
    const [doubt] = library.doubts()
    const [target] = doubt.maybe
    library.same(doubt, target.id)
    expect(library.recent(10)).toHaveLength(1)
    expect(library.doubts()).toEqual([])

    // The file is retagged as something that would never have been matched.
    Object.assign(second, { title: 'Pista 7 (En vivo)', artists: ['Varios'], durationSec: 260, isrc: 'ARF410300123' })
    for (const l of [library, await again()]) {
      l.scan('a', true)
      await settle()
      expect(l.tune(target.id)!.offers.filter((o) => o.source === 'a')).toHaveLength(1)
      expect(l.recent(10)).toHaveLength(1)
    }
    expect(a.songs).toHaveLength(2)
  })

  it('"it is another one" survives too', async () => {
    const a = new Fake('a', { songs: [song('Muchacha triste', 'Los Fantasmas del Caribe')] })
    const b = new Fake('b', { songs: [{ ...a.songs[0], id: 'b1' }] })
    const { library, again } = await world([a, b])
    const [mine] = await library.pick('a')
    expect((await library.pick('b'))[0].id).toBe(mine.id)
    const apart = library.different({ source: 'b', track: 'b1' })
    expect(apart.id).not.toBe(mine.id)
    for (const l of [library, await again()]) {
      l.scan('b', true)
      await settle()
      expect(l.tune(mine.id)!.offers.map((o) => o.source)).toEqual(['a'])
      expect(l.tune(apart.id)!.offers.map((o) => o.source)).toEqual(['b'])
    }
  })

  it('whoever still has the id of the entry that went away gets the one it became', async () => {
    const { library, again } = await setUp()
    const [doubt] = library.doubts()
    library.same(doubt, doubt.maybe[0].id)
    for (const l of [library, await again()])
      expect(l.tune(doubt.tune.id)).toMatchObject({
        id: doubt.tune.id,
        title: 'Muchacha triste',
        offers: [{ source: 'a', available: true }],
      })
  })
})

describe('seeing a song again', () => {
  it('retagging a file corrects its entry, which keeps its id', async () => {
    const a = new Fake('a', { songs: [song('Pista 3', '')] })
    const { library } = await world([a])
    const [t] = await library.pick('a')
    Object.assign(a.songs[0], { title: 'Olvídala', artists: ['Los Palmeras'] })
    await library.pick('a')
    expect(library.tune(t.id)).toMatchObject({ title: 'Olvídala', artist: 'Los Palmeras' })
    expect(library.recent(10)).toHaveLength(1)
  })

  it('a song that turns out to be a remix leaves the entry it shared', async () => {
    const a = new Fake('a', { songs: [song('Olvídala')] })
    const b = new Fake('b', { songs: [song('Olvídala')] })
    const { library } = await world([a, b])
    const [t] = await library.pick('a')
    await library.pick('b')
    b.songs[0] = { ...b.songs[0], title: 'Olvídala (Dabow Remix)' }
    const [moved] = await library.pick('b')
    expect(moved.id).not.toBe(t.id)
    expect(library.tune(t.id)!.offers.map((o) => o.source)).toEqual(['a'])
  })

  it('writes nothing about a song that only showed up in a search, until it is used', async () => {
    const a = new Fake('a', { songs: [song('Bombón asesino'), song('Olvídala')] })
    const { library, again } = await world([a])
    let ids: string[] = []
    await library.search('o', new AbortController().signal, (f) => (ids = f.tunes.map((t) => t.id)))
    expect(ids).toHaveLength(2)
    expect(library.recent(10)).toEqual([])
    await library.openForDeck(ids[0], { neighbours: [], signal: new AbortController().signal })
    const next = await again()
    expect(next.recent(10).map((t) => t.id)).toEqual([ids[0]])
    expect(next.tune(ids[1])).toBeUndefined()
  })

  it('is quick: a library of 3000 songs with common words is matched twice in a moment', async () => {
    const words = ['cumbia', 'amor', 'noche', 'la', 'del', 'rio', 'triste', 'baila', 'negra', 'sol', 'corazon', 'fiesta']
    const songs = Array.from({ length: 3000 }, (_, i) =>
      song(`${words[i % 12]} ${words[(i * 7) % 11]} ${words[(i * 5) % 9]} ${i}`, `Banda ${i % 300}`, { album: `Disco ${i % 300}` }),
    )
    const c = await Catalogue.open(new MemoryStore())
    const t0 = performance.now()
    for (const s of songs) c.add('a', s)
    for (const s of songs) c.add('b', { ...s, id: `b${s.id}` })
    expect(c.recent(10_000)).toHaveLength(3000)
    expect(performance.now() - t0).toBeLessThan(6000)
  })
})

describe('what is written down', () => {
  it('says so when it could not be', async () => {
    const store = new MemoryStore()
    const a = new Fake('a', { songs: [song('Olvídala')] })
    const { library } = await world([a], { store })
    let told = 0
    library.onChange(() => told++)
    ;(store as unknown as { write: () => Promise<void> }).write = () => Promise.reject(new DOMException('full', 'QuotaExceededError'))
    await library.pick('a')
    expect(library.trouble()).toBeUndefined()
    await library.settled()
    expect(library.trouble()).toMatch(/No pude guardar/)
    await settle()
    expect(told).toBeGreaterThan(0)
  })

  it('forgets a song completely when asked to', async () => {
    const a = new Fake('a', { songs: [song('Olvídala')] })
    const { library, again } = await world([a])
    const [t] = await library.pick('a')
    library.choose(t.id, 'recording', 'a')
    await library.forget(t.id)
    for (const l of [library, await again()]) {
      expect(l.tune(t.id)).toBeUndefined()
      expect(l.recent(10)).toEqual([])
    }
  })
})
