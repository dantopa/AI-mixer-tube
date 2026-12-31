import { beforeAll, describe, expect, it } from 'vitest'
import type { Analysis } from '../src/core/analysis/analyze.ts'
import { SAMPLE_RATE } from '../src/core/audio.ts'
import { Director, playingIndex, setFrame, sourceTime } from '../src/core/mix/director.ts'
import { moveIn, possible } from '../src/core/mix/edit.ts'
import { beatless, sketch } from '../src/core/analysis/analyze.ts'
import { beatTime } from '../src/core/mix/set.ts'
import { playSong } from './fixtures/band.ts'
import { analysisOf } from './fixtures/known.ts'

const songs: Record<string, Analysis> = {}
beforeAll(() => {
  const full: [string, number, number][] = [
    ['a', 92, 0],
    ['b', 95, 3],
    ['c', 98, 5],
    ['far', 140, 0],
  ]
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
    const decided = d.mixNow(playhead)
    const after = d.direct(playhead)
    // It says what it chose, for the page to show it as the person's and let them take it back.
    expect(decided).toEqual({ from: 'a', to: 'b', wish: { fixed: after.transitions[0] } })
    const start = after.set.spans[1].enters
    expect(start).toBeGreaterThan(playhead)
    expect(start).toBeLessThan(playhead + 24 * SAMPLE_RATE)
    expect((after.transitions[0].outBeat + after.transitions[0].swap) % 16).toBe(0)
  })

  it('mixes now even when the song has only just come in', () => {
    for (let second = 0; second <= 24; second += 2) {
      const d = director('a', 'b', 'c')
      const playhead = d.direct(0).set.spans[1].alone + second * SAMPLE_RATE
      d.direct(playhead)
      const decided = d.mixNow(playhead)!
      const after = d.direct(playhead)
      expect(after.transitions[1]).toEqual(decided.wish.fixed)
      expect(after.set.spans[2].enters).toBeGreaterThan(playhead + 1.5 * SAMPLE_RATE)
      expect(after.set.spans[2].enters).toBeLessThan(playhead + 26 * SAMPLE_RATE)
    }
  })

  it('leaves no hole after a song that somebody brought in near its end', () => {
    const d = director('a', 'b', 'c')
    let t = d.direct(0).transitions[0]
    while (possible(moveIn(t, 1, songs.b), songs.a, songs.b)) t = moveIn(t, 1, songs.b)
    d.wish('a', 'b', { fixed: t })
    const { transitions } = d.direct(0)
    expect(transitions[0]).toEqual(t)
    expect(beatTime(songs.b, transitions[1].outBeat)).toBeLessThanOrEqual(songs.b.grid.beats.at(-1)!)
  })

  it('thinks again when a song turns out to be another recording', () => {
    const d = director('a', 'b')
    d.direct(0)
    // The same song in another file, with five beats more before the first bar.
    const song = playSong({ bpm: 95, root: 3, seed: 95 })
    const other = analysisOf(song, (i) => (i + 3) % 4)
    d.learn('b', other)
    const [t] = d.direct(0).transitions
    expect(other.grid.position[t.inBeat + t.swap * t.inStep]).toBe(0)
  })

  it('plays a song without a pulse to its end, and starts the next one clean', () => {
    const d = new Director()
    const talk = beatless(sketch(playSong({ bpm: 90, arrangement: [['verse', 16]] })))
    d.learn('talk', talk)
    d.learn('b', songs.b)
    d.setOrder(['talk', 'b'])
    const { transitions, set } = d.direct(5 * SAMPLE_RATE)
    expect(transitions[0].beats).toBe(0)
    expect(set.spans[1].enters / SAMPLE_RATE).toBeGreaterThan(talk.duration - 1.5)
    // Unless somebody is in a hurry.
    d.mixNow(5 * SAMPLE_RATE)
    expect(d.direct(5 * SAMPLE_RATE).set.spans[1].enters / SAMPLE_RATE).toBeLessThan(9)
  })

  it('can think a set over bit by bit without deciding anything, and then knows it by heart', () => {
    const d = director('a', 'b', 'c')
    const steps = d.rehearse(0)
    let count = 0
    while (!steps.next().done) count++
    expect(count).toBe(2)
    expect(d.direction.songs).toEqual([])
    const since = performance.now()
    const { transitions } = d.direct(0)
    expect(performance.now() - since).toBeLessThan(5)
    expect(transitions).toEqual(director('a', 'b', 'c').direct(0).transitions)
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
    // And the way back.
    for (const frame of [12_345, at - 5000, at + 70_000]) {
      const i = playingIndex(set, frame)
      expect(setFrame(set, i, sourceTime(set, i, frame))).toBeCloseTo(frame, 3)
    }
  })
})
