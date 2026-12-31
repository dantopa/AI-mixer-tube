import { describe, expect, it, vi } from 'vitest'
import type { CannotPlay } from '../../src/app/library.ts'
import { SourceError } from '../../src/sources/errors.ts'
import { Fake, now, settle, song, text, world } from './fake.ts'

const three = async (over: ConstructorParameters<typeof Fake>[1] = {}, options: Parameters<typeof world>[1] = {}) => {
  const all = [
    ['a', 'Audius'],
    ['b', 'Drive'],
    ['c', 'Archivos'],
  ].map(
    ([id, name]) => new Fake(id, { name, songs: [song('Olvídala', 'Los Palmeras', { id: `${id}1`, album: 'Un sentimiento' })], ...over }),
  )
  const w = await world(all, options)
  for (const f of all) await w.library.pick(f.id)
  const [t] = w.library.recent(1)
  return { ...w, t, a: all[0], b: all[1], c: all[2] }
}

describe('playing a song that three sources have', () => {
  it('goes song > album > artist > general order, and back', async () => {
    const { library, t } = await three()
    const from = async () => (await library.openForDeck(t.id, now())).source
    expect(await from()).toBe('a')
    library.setOrder(['c', 'a', 'b'])
    expect(await from()).toBe('c')
    library.choose(t.id, 'artist', 'a')
    expect(await from()).toBe('a')
    library.choose(t.id, 'album', 'b')
    expect(await from()).toBe('b')
    library.choose(t.id, 'recording', 'c')
    expect(await from()).toBe('c')
    expect(library.tune(t.id)!.offers.map((o) => [o.source, o.chosenFor])).toEqual([
      ['c', 'recording'],
      ['b', 'album'],
      ['a', 'artist'],
    ])
    library.choose(t.id, 'recording', null)
    expect(await from()).toBe('b')
    library.choose(t.id, 'album', null)
    library.choose(t.id, 'artist', null)
    expect(await from()).toBe('c')
  })

  it('remembers the choices another day', async () => {
    const { library, t, again } = await three()
    library.setOrder(['b', 'a', 'c'])
    library.choose(t.id, 'artist', 'c')
    library.setEnabled('a', false)
    const next = await again()
    expect(next.sources().map((s) => [s.id, s.enabled])).toEqual([
      ['b', true],
      ['a', false],
      ['c', true],
    ])
    expect((await next.openForDeck(t.id, now())).source).toBe('c')
  })

  it('goes on to the next one when the first fails, and says so', async () => {
    const { library, t, a, b } = await three()
    a.fails(new SourceError('timeout', 'x'))
    expect(await library.openForDeck(t.id, now())).toMatchObject({ source: 'b', notice: 'Sonando desde Drive. Audius: no contestó.' })
    b.fails(new SourceError('unavailable', 'x'))
    expect(await library.openForDeck(t.id, now())).toMatchObject({
      source: 'c',
      notice: 'Sonando desde Archivos. Audius: no contestó.',
    })
    // The one that no longer has it is not asked in vain again.
    const before = b.asked.length
    await library.openForDeck(t.id, now())
    expect(b.asked).toHaveLength(before)
    expect(library.tune(t.id)!.offers.find((o) => o.source === 'b')).toMatchObject({ available: false, why: 'ya no lo tiene' })
  })

  it('says nothing when it plays from where it was expected', async () => {
    const { library, t } = await three()
    expect((await library.openForDeck(t.id, now())).notice).toBeUndefined()
    // Switching a source off is the person's own doing: no news either.
    library.setEnabled('a', false)
    expect(await library.openForDeck(t.id, now())).toMatchObject({ source: 'b' })
    expect((await library.openForDeck(t.id, now())).notice).toBeUndefined()
  })

  it('explains why the chosen source is not the one on the deck', async () => {
    const raw = new Fake('raw', { name: 'Solo Escuchar', capabilities: { canMix: false }, songs: [song('Olvídala')] })
    const b = new Fake('b', { name: 'Drive', songs: [song('Olvídala')] })
    const { library } = await world([raw, b])
    const [t] = await library.pick('raw')
    await library.pick('b')
    expect((await library.openForDeck(t.id, now())).notice).toBeUndefined()
    library.choose(t.id, 'recording', 'raw')
    expect(await library.openForDeck(t.id, now())).toMatchObject({
      source: 'b',
      notice: 'Sonando desde Drive. Solo Escuchar: no deja mezclar, solo escuchar.',
    })
  })

  it('gives every reason when nobody can', async () => {
    const { library, t, a, b, c } = await three()
    a.fails(new SourceError('offline', 'x'))
    b.become({ state: 'expired' })
    c.fails(new TypeError('Failed to fetch'))
    const e = (await library.openForDeck(t.id, now()).catch((x: unknown) => x)) as CannotPlay
    expect(e.message).toBe(
      'No lo puedo mezclar. Drive: se le venció el permiso. Audius: no hay conexión. Archivos: no hay conexión. Pero escucharlo, se puede.',
    )
    expect(e.listenable).toBe(true)
  })

  it('tries once more with a new address before giving up on a source', async () => {
    const { library, t, a } = await three()
    a.fails(new SourceError('unauthorised', 'the address ran out'), 1)
    expect(await library.openForDeck(t.id, now())).toMatchObject({ source: 'a' })
    expect(a.asked).toHaveLength(2)
    a.fails(new SourceError('rate-limited', 'x', { retryAfterMs: 20 }), 1)
    expect(await library.openForDeck(t.id, now())).toMatchObject({ source: 'a' })
    a.fails(new SourceError('rate-limited', 'x', { retryAfterMs: 60_000 }), 1)
    expect(await library.openForDeck(t.id, now())).toMatchObject({
      source: 'b',
      notice: 'Sonando desde Drive. Audius: pidió un respiro.',
    })
  })

  it('stops at once when it is cancelled, without blaming anybody', async () => {
    const { library, t, a, b } = await three()
    const stop = new AbortController()
    a.gives = () => new Promise(() => {})
    const opening = library.openForDeck(t.id, { neighbours: [], signal: stop.signal })
    await settle()
    stop.abort()
    await expect(opening).rejects.toMatchObject({ name: 'AbortError' })
    expect(b.asked).toEqual([])
    expect(library.tune(t.id)!.offers.every((o) => o.mixable)).toBe(true)
  })
})

describe('the very same bytes', () => {
  it('are named, and given again by that name whatever the order says by then', async () => {
    const { library, t } = await three()
    const first = await library.openForDeck(t.id, now())
    library.choose(t.id, 'recording', 'c')
    const other = await library.openForDeck(t.id, now())
    expect(other).toMatchObject({ source: 'c' })
    expect(other.audio).not.toBe(first.audio)
    expect(await library.openForDeck(t.id, { ...now(), audio: first.audio })).toMatchObject({ source: 'a', audio: first.audio })
  })

  it('or nothing: another file of the same song would have its beats somewhere else', async () => {
    const { library, t, a } = await three()
    const { audio } = await library.openForDeck(t.id, now())
    a.gives = () => ({ kind: 'blob', blob: new Blob(['the same song, encoded again']), mimeType: 'audio/mpeg' })
    await expect(library.openForDeck(t.id, { ...now(), audio })).rejects.toMatchObject({
      name: 'CannotPlay',
      message: 'Ese archivo cambió desde la última vez.',
      listenable: true,
    })
    expect(await library.openForDeck(t.id, now())).toMatchObject({ source: 'a' })
  })

  it('are the same name from two sources with the same file', async () => {
    const { library, t, a, b } = await three()
    a.gives = b.gives = () => ({ kind: 'blob', blob: new Blob(['one file']), mimeType: 'audio/mpeg' })
    const { audio } = await library.openForDeck(t.id, now())
    a.fails(new SourceError('offline', 'x'))
    expect(await library.openForDeck(t.id, { ...now(), audio })).toMatchObject({ source: 'b', audio })
  })

  it('leave with whoever unseals them', async () => {
    const { library, t } = await three()
    const bytes = library.unseal(await library.openForDeck(t.id, now()))
    expect(text(bytes)).toBe('a/a1')
  })
})

describe('keeping songs, as long as each source allows', () => {
  const twice = async (keep: 'nothing' | 'session' | 'forever') => {
    const { library, t, a, again } = await three({ capabilities: { keep } })
    const { audio } = await library.openForDeck(t.id, now())
    await library.openForDeck(t.id, { ...now(), audio })
    const today = a.asked.length
    const next = await again()
    a.become({ state: 'expired' })
    const later = await next.openForDeck(t.id, { ...now(), audio }).then(
      (x) => x.source,
      () => 'no',
    )
    return { today, later }
  }
  it('nothing: asks every time', async () => expect(await twice('nothing')).toEqual({ today: 2, later: 'no' }))
  it('session: once while the page is open, and nothing is left of it afterwards', async () =>
    expect(await twice('session')).toEqual({ today: 1, later: 'no' }))
  it('forever: plays another day even without permission', async () => expect(await twice('forever')).toEqual({ today: 1, later: 'a' }))

  it('can be let go of', async () => {
    const { library, t } = await three({ capabilities: { keep: 'forever' } })
    await library.openForDeck(t.id, now())
    await settle()
    expect(library.kept()).toBeGreaterThan(0)
    await library.letGo()
    expect(library.kept()).toBe(0)
  })
})

describe('songs that come by address', () => {
  const served = async (answer: (url: string, init?: RequestInit) => Response | Promise<Response>) => {
    const calls: string[] = []
    const fetch = vi.fn(
      async (url: string | URL | Request, init?: RequestInit) => (calls.push(String(url)), answer(String(url), init)),
    ) as unknown as typeof globalThis.fetch
    const w = await three({}, { fetch })
    let n = 0
    w.a.gives = () => ({ kind: 'audio', url: `https://cdn.example/song?key=${++n}`, mimeType: 'audio/mpeg' })
    return { ...w, calls }
  }

  it('are fetched whole, telling how much has arrived', async () => {
    const { library, t } = await served(() => new Response('0123456789', { headers: { 'content-length': '10' } }))
    const shares: number[] = []
    const audio = await library.openForDeck(t.id, { ...now(), onProgress: (s) => shares.push(s) })
    expect(text(library.unseal(audio))).toBe('0123456789')
    expect(shares.at(-1)).toBe(1)
  })

  it('get a new address when the one they had ran out', async () => {
    const { library, t, calls } = await served((url) => (url.endsWith('=1') ? new Response('', { status: 403 }) : new Response('ok')))
    expect(await library.openForDeck(t.id, now())).toMatchObject({ source: 'a' })
    expect(calls).toEqual(['https://cdn.example/song?key=1', 'https://cdn.example/song?key=2'])
  })

  it('never put an address in a log or in a message: it may carry a password', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { library, t, b, c } = await served(() => new Response('', { status: 500 }))
    b.become({ state: 'expired' })
    c.become({ state: 'expired' })
    const e = (await library.openForDeck(t.id, now()).catch((x: unknown) => x)) as Error
    const said = [e.message, ...warn.mock.calls.flat().map(String)].join('\n')
    expect(said).toContain('500')
    expect(said).not.toContain('key=')
    warn.mockRestore()
  })

  it('are knocked at before being given to a player, to go on to the next source while there is somebody to do it', async () => {
    const methods: (string | undefined)[] = []
    let status = 200
    const { library, t } = await served((_, init) => (methods.push(init?.method), new Response(null, { status })))
    const listen = () => library.openToListen(t.id, new AbortController().signal)
    expect(await listen()).toMatchObject({ url: expect.stringMatching(/^https:/), notice: undefined })
    // A server that does not take the question gets the benefit of the doubt.
    status = 405
    expect(await listen()).toMatchObject({ url: expect.stringMatching(/^https:/) })
    status = 404
    const heard = await listen()
    expect(heard).toMatchObject({ url: expect.stringMatching(/^blob:/), notice: 'Sonando desde Drive. Audius: ya no lo tiene.' })
    heard.release()
    // The song itself was never sent just to find out: on some sources that counts as somebody having heard it.
    expect(methods).toEqual(['HEAD', 'HEAD', 'HEAD'])
  })
})

describe('a source’s own chooser', () => {
  it('closed without choosing is no songs and no complaints, not even the ones of the time before', async () => {
    const a = new Fake('a', { songs: [song('Olvídala')] })
    const { library } = await world([a])
    a.pick = async () => ({ tracks: [], refused: [{ name: 'viejo.wma', why: 'no' }] as never })
    await library.pick('a')
    expect(library.refusals()).toHaveLength(1)
    a.pick = () => Promise.reject(new DOMException('closed', 'AbortError'))
    expect(await library.pick('a')).toEqual([])
    expect(library.refusals()).toEqual([])
  })

  it('failing says so in words for the person, and the detail goes to the log', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const a = new Fake('a', { name: 'Drive' })
    const { library } = await world([a])
    a.pick = () => Promise.reject(new SourceError('unauthorised', 'the browser blocked the window', { words: 'no pudo abrir su ventana' }))
    await expect(library.pick('a')).rejects.toThrow('Drive: no pudo abrir su ventana.')
    a.connect = () => Promise.reject(new TypeError('Failed to fetch'))
    await expect(library.connect('a')).rejects.toThrow('Drive: no hay conexión.')
    expect(warn.mock.calls.flat().join()).toContain('the browser blocked the window')
    warn.mockRestore()
  })
})
