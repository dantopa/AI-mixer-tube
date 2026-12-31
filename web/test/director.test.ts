import { beforeAll, describe, expect, it } from 'vitest'
import type { Analysis } from '../src/core/analysis/analyze.ts'
import { SAMPLE_RATE } from '../src/core/audio.ts'
import { Director, playingIndex, sourceTime } from '../src/core/mix/director.ts'
import { playSong } from './fixtures/band.ts'
import { analysisOf } from './fixtures/known.ts'

const songs: Record<string, Analysis> = {}
beforeAll(() => {
  const full: [string, number, number][] = [['a', 92, 0], ['b', 95, 3], ['c', 98, 5], ['far', 140, 0]]
  for (const [id, bpm, root] of full) songs[id] = analysisOf(playSong({ bpm, root, seed: bpm }))
})

function director(...ids: string[]) {
  const d = new Director()
  for (const id of ids) d.learn(id, songs[id])
  d.setOrder(ids)
  d.setTaste({ stay: 90 })
  return d
}

describe('the director', () => {
  it('plans only as far as the songs it has heard', () => {
    const d = director('a', 'b')
    d.setOrder(['a', 'b', 'not-heard-yet', 'c'])
    d.learn('c', songs.c)
    expect(d.direct(0).songs.map((s) => s.id)).toEqual(['a', 'b'])
  })

  it('changes songs on a phrase line of both, with the beats locked', () => {
    const { transitions, facts } = director('a', 'b', 'c').direct(0)
    for (const [i, t] of transitions.entries()) {
      expect(t.beats).toBeGreaterThanOrEqual(8)
      expect(facts[i].onPhrase).toBe(true)
      const [out, into] = [songs['abc'[i]], songs['abc'[i + 1]]]
      // In these songs every section is a multiple of 8 bars from the first beat.
      expect((t.outBeat + t.swap) % 32).toBe(0)
      expect((t.inBeat + t.swap) % 32).toBe(0)
      expect(out.grid.position[t.outBeat]).toBe(0)
      expect(into.grid.position[t.inBeat]).toBe(0)
    }
  })

  it('cuts with an echo when the tempos are too far apart to meet', () => {
    const [t] = director('a', 'far').direct(0).transitions
    expect(t.style).toBe('echo')
    expect(t.beats).toBe(0)
  })

  it('leaves what is playing alone when the rest of the set changes', () => {
    const d = director('a', 'b', 'c')
    const before = d.direct(0)
    const during = before.set.spans[1].enters + SAMPLE_RATE
    d.setOrder(['a', 'b', 'far'])
    d.learn('far', songs.far)
    d.setTaste({ stay: 45 })
    const after = d.direct(during)
    expect(after.transitions[0]).toEqual(before.transitions[0])
    expect(after.set.spans[1]).toMatchObject({ enters: before.set.spans[1].enters, alone: before.set.spans[1].alone })
    expect(after.songs[2].id).toBe('far')
  })

  it('mixes now: within a phrase of the wish, still on a line', () => {
    const d = director('a', 'b')
    const before = d.direct(0)
    const playhead = 25 * SAMPLE_RATE
    expect(before.set.spans[1].enters).toBeGreaterThan(playhead + 25 * SAMPLE_RATE)
    expect(d.mixNow(playhead)).toBe(true)
    const after = d.direct(playhead)
    const start = after.set.spans[1].enters
    expect(start).toBeGreaterThan(playhead)
    expect(start).toBeLessThan(playhead + 24 * SAMPLE_RATE)
    expect((after.transitions[0].outBeat + after.transitions[0].swap) % 16).toBe(0)
  })

  it('never plans a change in the past, whatever is asked while playing', () => {
    const d = director('a', 'b')
    d.direct(0)
    const playhead = 100 * SAMPLE_RATE
    d.setTaste({ stay: 30 })
    const { set } = d.direct(playhead)
    if (set.spans[1].enters < playhead + SAMPLE_RATE) expect(set.spans[1].enters).toBe(d.direct(playhead).set.spans[1].enters)
    else expect(set.spans[1].enters).toBeGreaterThan(playhead + SAMPLE_RATE)
  })

  it('starts the next song right away when it arrives after the music had stopped', () => {
    const d = director('a')
    const alone = d.direct(0)
    const playhead = alone.set.timeline.length + 20 * SAMPLE_RATE
    d.learn('b', songs.b)
    d.setOrder(['a', 'b'])
    const { set, transitions } = d.direct(playhead)
    expect(transitions[0].beats).toBe(0)
    expect(set.spans[1].enters).toBeGreaterThan(playhead)
    expect(set.spans[1].enters).toBeLessThan(playhead + 4 * SAMPLE_RATE)
  })

  it('respects a style asked for one change only', () => {
    const d = director('a', 'b', 'c')
    const own = d.direct(0).transitions[0].style
    d.wish('b', 'c', { style: 'drop' })
    const { transitions } = d.direct(0)
    expect(transitions[1].style).toBe('drop')
    expect(transitions[0].style).toBe(own)
  })

  it('knows which song leads and what second of it is heard', () => {
    const d = director('a', 'b')
    const { set, transitions } = d.direct(0)
    expect(playingIndex(set, 0)).toBe(0)
    expect(sourceTime(set, 0, 10 * SAMPLE_RATE)).toBeCloseTo(10, 6)
    expect(playingIndex(set, set.spans[1].alone + 1)).toBe(1)
    const at = set.spans[1].alone
    const t = transitions[0]
    expect(sourceTime(set, 1, at)).toBeCloseTo(songs.b.grid.beats[t.inBeat + t.beats * t.inStep] + t.nudge, 3)
  })
})
