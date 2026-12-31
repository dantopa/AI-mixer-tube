import { describe, expect, it } from 'vitest'
import { resolve, type Offer, type Question, type SourceState } from '../../src/sources/resolve/resolve.ts'

const source = (id: string, over: Partial<SourceState> = {}): SourceState => ({
  id,
  enabled: true,
  state: 'ready',
  canMix: true,
  mixWith: 'any',
  ...over,
})
const offer = (sourceId: string, over: Partial<Offer> = {}): Offer => ({
  sourceId,
  trackId: `${sourceId}-1`,
  present: true,
  held: false,
  ...over,
})
const ask = (over: Partial<Question> = {}): Question => ({
  offers: [offer('a'), offer('b'), offer('c')],
  sources: [source('a'), source('b'), source('c')],
  chosen: {},
  general: ['a', 'b', 'c'],
  mode: 'listen',
  neighbours: [],
  ...over,
})
const order = (q: Question) =>
  resolve(q)
    .candidates.map((c) => c.sourceId)
    .join('')
const reasons = (q: Question) => Object.fromEntries(resolve(q).refused.map((r) => [r.sourceId, r.reason]))

describe('where to play a song from', () => {
  it('is song > album > artist > general, for every combination of choices', () => {
    const options = [undefined, 'a', 'b', 'c']
    for (const recording of options) {
      for (const album of options) {
        for (const artist of options) {
          const r = resolve(ask({ chosen: { recording, album, artist } }))
          const wanted = [recording, album, artist, 'a', 'b', 'c'].filter((x) => x !== undefined)
          expect(
            r.candidates.map((c) => c.sourceId),
            JSON.stringify({ recording, album, artist }),
          ).toEqual([...new Set(wanted)])
          expect(r.decidedBy).toBe(recording ? 'recording' : album ? 'album' : artist ? 'artist' : 'general')
        }
      }
    }
  })

  it('falls to the next choice, and then to the general order, when the chosen source cannot be used', () => {
    const chosen = { recording: 'c', album: 'b' }
    const down = (...ids: string[]) =>
      ask({ chosen, sources: ['a', 'b', 'c'].map((id) => source(id, ids.includes(id) ? { state: 'expired' } : {})) })
    expect(order(down())).toBe('cba')
    expect(order(down('c'))).toBe('ba')
    expect(resolve(down('c')).decidedBy).toBe('album')
    expect(order(down('c', 'b'))).toBe('a')
    expect(resolve(down('c', 'b')).decidedBy).toBe('general')
    expect(resolve(down('a', 'b', 'c'))).toMatchObject({ candidates: [], decidedBy: 'general' })
  })

  it('a source nobody has put in order goes last', () => {
    expect(order(ask({ general: ['b'] }))).toBe('bac')
    expect(order(ask({ general: [] }))).toBe('abc')
  })

  it('says why it leaves each source out', () => {
    const q = ask({
      offers: ['off', 'out', 'late', 'raw', 'down', 'lost', 'ghost'].map((id) => offer(id, { present: id !== 'lost' })),
      sources: [
        source('off', { enabled: false }),
        source('out', { state: 'disconnected' }),
        source('late', { state: 'expired' }),
        source('raw', { state: 'needs-setup' }),
        source('down', { state: 'failed' }),
        source('lost'),
      ],
    })
    expect(resolve(q).candidates).toEqual([])
    expect(reasons(q)).toEqual({
      off: 'off',
      out: 'disconnected',
      late: 'expired',
      raw: 'needs-setup',
      down: 'failed',
      lost: 'gone',
      ghost: 'gone',
    })
  })

  it('plays what is on this device although its source cannot be reached, unless the person switched it off', () => {
    const held = (over: Partial<SourceState>, o: Partial<Offer> = {}) =>
      order(ask({ offers: [offer('a', { held: true, ...o })], sources: [source('a', over)] }))
    expect(held({ state: 'expired' })).toBe('a')
    expect(held({ state: 'failed' }, { present: false })).toBe('a')
    expect(held({ enabled: false })).toBe('')
  })
})

describe('for a deck', () => {
  const deck = (over: Partial<Question> = {}) => ask({ mode: 'deck', ...over })

  it('never offers a source without permission to mix, however much it was chosen', () => {
    const sources = [source('a', { canMix: false }), source('b'), source('c')]
    expect(order(deck({ sources, chosen: { recording: 'a', album: 'a', artist: 'a' } }))).toBe('bc')
    expect(reasons(deck({ sources }))).toEqual({ a: 'no-mixing' })
    expect(order(ask({ sources }))).toBe('abc')
  })

  it('leaves out one song whose licence forbids it, not its source', () => {
    const offers = [offer('a', { mixBlock: 'licence' }), offer('a', { trackId: 'a-2' }), offer('b', { mixBlock: 'gated' })]
    expect(resolve(deck({ offers })).candidates).toEqual([{ sourceId: 'a', trackId: 'a-2' }])
    expect(reasons(deck({ offers: offers.slice(0, 1) }))).toEqual({ a: 'licence' })
    expect(reasons(deck({ offers: offers.slice(2) }))).toEqual({ b: 'gated' })
  })

  it('respects who may sound with whom, on both sides', () => {
    const sources = [source('a'), source('b', { mixWith: 'same-source' }), source('c')]
    const next = (...neighbours: string[]) => order(deck({ sources, neighbours }))
    expect(next()).toBe('abc')
    expect(next('a')).toBe('ac')
    expect(next('b')).toBe('b')
    expect(next('b', 'b')).toBe('b')
    // Between one that only mixes with itself and another source there is nobody who can stand.
    expect(next('b', 'c')).toBe('')
    expect(reasons(deck({ sources, neighbours: ['b'] }))).toEqual({ a: 'neighbour', c: 'neighbour' })
  })

  it('having the bytes at hand is not a permission', () => {
    expect(order(deck({ offers: [offer('a', { held: true })], sources: [source('a', { canMix: false })] }))).toBe('')
  })

  it('names the lack of permission before any fault that could be repaired', () => {
    expect(reasons(deck({ offers: [offer('a')], sources: [source('a', { canMix: false, enabled: false, state: 'expired' })] }))).toEqual({
      a: 'no-mixing',
    })
  })
})
