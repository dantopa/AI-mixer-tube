import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Finding } from '../../src/app/library.ts'
import type { SearchPage } from '../../src/sources/contract.ts'
import { SourceError } from '../../src/sources/errors.ts'
import { Fake, now, settle, song, world } from './fake.ts'

const never = () => new Promise<SearchPage>(() => {})
afterEach(() => vi.restoreAllMocks())

describe('searching everywhere at once', () => {
  it('shows what there is as each source answers, and nothing moves once shown', async () => {
    const mine = new Fake('mine', { name: 'Mis temas', songs: [song('Olvídala')], capabilities: { search: false } })
    const slow = new Fake('slow', { name: 'Lento' })
    const fast = new Fake('fast', { name: 'Rápido', songs: [song('Olvídala ya', 'Otra Banda'), song('OLVÍDALA')] })
    let answer!: (p: SearchPage) => void
    slow.searching = () => new Promise((r) => (answer = r))
    const { library } = await world([mine, slow, fast])
    const [t] = await library.pick('mine')

    const findings: Finding[] = []
    const searching = library.search('olvidala', new AbortController().signal, (f) => findings.push(f))
    // Before anybody answers, what is already in the catalogue.
    expect(findings).toMatchObject([{ tunes: [{ id: t.id }], waiting: ['Lento', 'Rápido'] }])
    await settle()
    expect(findings.at(-1)).toMatchObject({
      waiting: ['Lento'],
      tunes: [{ title: 'Olvídala', offers: [{ source: 'mine' }, { source: 'fast' }] }, { title: 'Olvídala ya' }],
    })
    answer({ tracks: [song('Olvídala', 'Tercera Banda')] })
    await searching
    expect(findings.at(-1)).toMatchObject({ waiting: [], failed: [] })
    expect(findings.at(-1)!.tunes.map((x) => x.artist)).toEqual(['Los Palmeras', 'Otra Banda', 'Tercera Banda'])
  })

  it('a source that fails, hangs or lies does not take the others with it', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    // The time limits of the app, a hundred times shorter.
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const c = new AbortController()
      setTimeout(() => c.abort(new DOMException('late', 'TimeoutError')), ms / 100)
      return c.signal
    })
    const [dead, hung, liar, fine] = ['Muerta', 'Colgada', 'Mentirosa', 'Bien'].map(
      (name, i) => new Fake(`s${i}`, { name, songs: [song('Olvídala')] }),
    )
    dead.searching = () => Promise.reject(new SourceError('offline', 'x'))
    hung.searching = never
    liar.searching = async () => ({ tracks: null }) as unknown as SearchPage
    const { library } = await world([dead, hung, liar, fine])
    let last!: Finding
    const searching = library.search('olvídala', new AbortController().signal, (f) => (last = f))
    await settle(20)
    expect(last).toMatchObject({ tunes: [{ title: 'Olvídala' }], waiting: ['Colgada'] })
    await searching
    expect(last.waiting).toEqual([])
    expect(new Set(last.failed.map((f) => `${f.name} ${f.why}`))).toEqual(
      new Set(['Muerta no hay conexión', 'Mentirosa contestó cualquier cosa', 'Colgada no contestó']),
    )
  })

  it('a new search cancels the one before, all the way to the sources', async () => {
    const a = new Fake('a')
    const signals: AbortSignal[] = []
    a.searching = (_, signal) => (signals.push(signal!), never())
    const { library } = await world([a])
    const stop = new AbortController()
    let told = 0
    const searching = library.search('x', stop.signal, () => told++)
    await settle()
    stop.abort()
    await expect(searching).rejects.toMatchObject({ name: 'AbortError' })
    expect(signals[0].aborted).toBe(true)
    expect(told).toBe(1)
  })

  it('does not bother sources that are off, or cannot search', async () => {
    const [off, mute, out, a] = ['off', 'mute', 'out', 'a'].map((id) => new Fake(id, { capabilities: { search: id !== 'mute' } }))
    const searched: string[] = []
    for (const f of [off, mute, out, a]) f.searching = async () => (searched.push(f.id), { tracks: [] })
    ;(mute as { search?: unknown }).search = undefined
    out.become({ state: 'disconnected' })
    const { library } = await world([off, mute, out, a])
    library.setEnabled('off', false)
    await library.search('x', new AbortController().signal, () => {})
    expect(searched).toEqual(['a'])
  })

  it('what was found can be played, and what cannot be mixed says why', async () => {
    const a = new Fake('a', { songs: [song('Olvídala'), song('Olvídala ya', 'Otra', { mixBlock: 'licence' })] })
    const { library } = await world([a])
    let last!: Finding
    await library.search('olvídala', new AbortController().signal, (f) => (last = f))
    expect(last.tunes.map((t) => t.offers[0])).toEqual([
      { source: 'a', name: 'A', available: true, mixable: true },
      { source: 'a', name: 'A', available: true, mixable: false, why: 'la licencia de este tema no deja mezclarlo' },
    ])
    expect(await library.openForDeck(last.tunes[0].id, now())).toMatchObject({ source: 'a' })
  })
})
