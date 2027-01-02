import { describe, expect, it } from 'vitest'
import { CannotPlay, type DeckAudio } from '../../src/app/library.ts'
import { Registry } from '../../src/sources/registry.ts'
import { DeckGate } from '../../src/sources/resolve/gate.ts'
import { MemoryStore } from '../../src/sources/storage/store.ts'
import { Fake, now, song, text, world } from './fake.ts'

/** Every way somebody could think of to get a song that may not be mixed onto a deck. */
describe('a song that may not be mixed never reaches a deck', () => {
  const only = (over: ConstructorParameters<typeof Fake>[1] = {}) =>
    new Fake('raw', { name: 'Solo Escuchar', songs: [song('Olvídala')], capabilities: { canMix: false }, ...over })

  it('by asking for it, even when the person chose that source for the song, its album and its artist', async () => {
    const raw = only({ songs: [song('Olvídala', 'Los Palmeras', { album: 'Un sentimiento' })] })
    const { library } = await world([raw])
    const [t] = await library.pick('raw')
    for (const scope of ['recording', 'album', 'artist'] as const) library.choose(t.id, scope, 'raw')
    const refused = await library.openForDeck(t.id, now()).catch((e: unknown) => e)
    expect(refused).toBeInstanceOf(CannotPlay)
    expect(refused).toMatchObject({
      listenable: true,
      message: expect.stringContaining('Solo Escuchar: no deja mezclar, solo escuchar'),
    })
    expect(raw.asked).toEqual([])
    expect(library.tune(t.id)!.offers).toMatchObject([{ available: true, mixable: false, why: 'no deja mezclar, solo escuchar' }])
  })

  it('by listening to it first: what is listened to does not go through the gate', async () => {
    const { library } = await world([only()])
    const [t] = await library.pick('raw')
    const heard = await library.openToListen(t.id, new AbortController().signal)
    // @ts-expect-error: an address is not a song for a deck
    expect(() => library.unseal(heard)).toThrow()
    heard.release()
  })

  it('by naming its bytes, once heard in some other way', async () => {
    const { library } = await world([only()])
    const [t] = await library.pick('raw')
    await expect(library.openForDeck(t.id, { ...now(), audio: 'a_anything' })).rejects.toBeInstanceOf(CannotPlay)
  })

  it('by a source that asks for permission and is not given it', async () => {
    const registry = await Registry.open(new MemoryStore())
    registry.add(new Fake('greedy', { capabilities: { canMix: true } }), { mayMix: false, plugin: null })
    registry.add(new Fake('modest', { capabilities: { canMix: false } }), { mayMix: true })
    registry.add(new Fake('fine'))
    expect(registry.states().map((s) => [s.id, s.canMix])).toEqual([
      ['greedy', false],
      ['modest', false],
      ['fine', true],
    ])
  })

  it('by its licence being in the way although its source mixes', async () => {
    const a = new Fake('a', { songs: [song('Olvídala', 'Los Palmeras', { mixBlock: 'licence' })] })
    const { library } = await world([a])
    const [t] = await library.pick('a')
    await expect(library.openForDeck(t.id, now())).rejects.toThrow('la licencia de este tema no deja mezclarlo')
    expect(a.asked).toEqual([])
  })

  it('by sounding in somebody else’s player, whatever the connector says it can do', async () => {
    const liar = new Fake('liar', { songs: [song('Olvídala')] })
    liar.gives = () => ({ kind: 'external-player', playerId: 'theirs', ref: 'x' })
    const { library } = await world([liar])
    const [t] = await library.pick('liar')
    await expect(library.openForDeck(t.id, now())).rejects.toThrow('no deja mezclar')
  })

  it('by the song beside it being of a source that only mixes with itself', async () => {
    const jealous = new Fake('jealous', { songs: [song('Olvídala')], capabilities: { mixWith: 'same-source' } })
    const a = new Fake('a', { songs: [song('Bombón asesino')] })
    const { library } = await world([jealous, a])
    const [one] = await library.pick('jealous')
    const [other] = await library.pick('a')
    await library.openForDeck(one.id, now())
    await expect(library.openForDeck(other.id, { ...now(), neighbours: [one.id] })).rejects.toThrow('no se mezcla con temas de otra fuente')
    expect(a.asked).toEqual([])
    expect(await library.openForDeck(other.id, now())).toMatchObject({ source: 'a' })
  })

  it('by losing the permission while it was being fetched', async () => {
    const a = new Fake('a', { songs: [song('Olvídala')] })
    const { library } = await world([a])
    const [t] = await library.pick('a')
    a.gives = async () => {
      library.setEnabled('a', false)
      return { kind: 'blob', blob: new Blob(['late']), mimeType: 'audio/mpeg' }
    }
    await expect(library.openForDeck(t.id, now())).rejects.toThrow('está apagada')
  })

  it('by making the pass by hand', async () => {
    const { library } = await world([new Fake('a', { songs: [song('Olvídala')] })])
    const [t] = await library.pick('a')
    const real = await library.openForDeck(t.id, now())
    // @ts-expect-error: only the gate can write the mark this type carries
    const plain: DeckAudio = { audio: real.audio, source: real.source }
    const forged = { audio: real.audio, source: real.source } as unknown as DeckAudio
    for (const no of [plain, forged, { ...real }, structuredClone(real)])
      expect(() => library.unseal(no)).toThrow('did not come through the gate')
    // And the real one still works, once.
    expect(text(library.unseal(real))).toMatch(/^a\//)
    expect(() => library.unseal(real)).toThrow()
  })

  it('by keeping a pass of another gate', () => {
    const [one, other] = [new DeckGate(), new DeckGate()]
    const pass = one.admit(new ArrayBuffer(4), { audio: 'x', source: 'a' }, () => null)
    expect(() => other.unseal(pass)).toThrow()
    expect(() => one.admit(new ArrayBuffer(4), { audio: 'x', source: 'a' }, () => 'licence')).toThrow('licence')
  })
})
