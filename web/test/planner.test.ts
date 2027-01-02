import { describe, expect, it } from 'vitest'
import type { Analysis } from '../src/core/analysis/analyze.ts'
import { describeBars } from '../src/core/analysis/bars.ts'
import { bandLevels } from '../src/core/analysis/levels.ts'
import { logMel } from '../src/core/analysis/mel.ts'
import { findPhrases } from '../src/core/analysis/phrases.ts'
import { chroma } from '../src/core/analysis/tonality.ts'
import { halfRateMono } from '../src/core/dsp/decimate.ts'
import { candidates, plan } from '../src/core/mix/planner.ts'
import type { Transition } from '../src/core/mix/transition.ts'
import { playSong } from './fixtures/band.ts'
import { analysisOf } from './fixtures/known.ts'

const [one, two] = [playSong({ bpm: 92, seed: 92 }), playSong({ bpm: 95, root: 3, seed: 95 })]
const [a, b] = [analysisOf(one), analysisOf(two)]
const ask = (out: Analysis, into: Analysis, stay = 120) => ({ out, in: into, enteredAt: 0, freeFrom: 0, stay, recent: [] })
/** Where the hands change, as places in the bar of each song. */
const places = (t: Transition, out: Analysis, into: Analysis) => [
  out.grid.position[t.outBeat + t.swap * t.outStep],
  into.grid.position[t.inBeat + t.swap * t.inStep],
]

describe('the planner', () => {
  it('finds the best plans, however many are asked for', () => {
    for (const [out, into] of [
      [a, b],
      [b, a],
    ]) {
      for (const stay of [60, 120, Infinity]) {
        const all = candidates(ask(out, into, stay), 40).map((p) => p.score)
        for (const n of [1, 3, 8]) expect(candidates(ask(out, into, stay), n).map((p) => p.score)).toEqual(all.slice(0, n))
      }
    }
  })

  it('changes hands on the 1 of both songs even when one of them drops a beat somewhere', () => {
    const mono = halfRateMono(one.left, one.right)
    const [notes, levels, mel] = [chroma(mono), bandLevels(one), logMel(mono)]
    let mixed = 0
    for (let at = 16; at < one.beats.length - 8; at += 12) {
      for (const by of [-1, 1]) {
        // One bar with three beats, or with five.
        const position = Uint8Array.from(one.beats, (_, i) => (i <= at ? i : i - by + 4) % 4)
        const grid = { ...a.grid, position }
        const bars = describeBars(grid, levels, notes, mel)
        const slipped: Analysis = { ...a, grid, bars, phrases: findPhrases(bars) }
        for (const [out, into] of [
          [slipped, b],
          [b, slipped],
        ]) {
          const { transition } = plan(ask(out, into))
          if (transition.beats === 0) continue
          mixed++
          expect(places(transition, out, into)).toEqual([0, 0])
        }
      }
    }
    expect(mixed).toBeGreaterThan(40)
  })

  it('counts three where the songs count three', () => {
    const [x, y] = [analysisOf(one, (i) => i % 3, 3), analysisOf(two, (i) => i % 3, 3)]
    const { transition } = plan(ask(x, y))
    expect(transition.perBar).toBe(3)
    expect(transition.beats % 3).toBe(0)
    expect(places(transition, x, y)).toEqual([0, 0])
    // Three against four cannot go together: a clean cut.
    expect(plan(ask(x, b)).transition.beats).toBe(0)
  })
})

/** Sung from one bar to another, by turns. */
const sung = (song: Analysis, ...bars: number[]): Analysis => ({ ...song, voice: Float64Array.from(bars, (b) => song.bars.start[b]) })
/** Bar of each song on which the hands change. */
const handsAt = (t: Transition, out: Analysis, into: Analysis) => [
  out.bars.beat.indexOf(t.outBeat + t.swap * t.outStep),
  into.bars.beat.indexOf(t.inBeat + t.swap * t.inStep),
]

describe('two songs that sing', () => {
  it('bring in the new voice where the old one would have come back', () => {
    // The old one sings, its band plays eight bars by itself, and it sings again. The new one has eight bars before its voice.
    const [x, y] = [sung(a, 8, 32, 40, 60), sung(b, 8, 40, 48, 60)]
    const { transition, facts } = plan(ask(x, y, 70))
    expect(facts.voices).toBe(0)
    expect(facts.sungIn).toBe(true)
    const [, into] = handsAt(transition, x, y)
    expect(into).toBe(8)
    // And nobody hears the old one again: it is over, or going round its last bars without a voice.
    expect(transition.beats).toBeGreaterThanOrEqual(16)
  })

  it('never sing at once if there is any way around it', () => {
    for (const [x, y] of [
      [sung(a, 8, 24, 32, 48, 56, 64), sung(b, 4, 24, 32, 64)],
      [sung(a, 0, 30, 32, 64), sung(b, 8, 64)],
      [sung(a, 8, 64), sung(b, 8, 30, 40, 64)],
    ])
      expect(plan(ask(x, y, 90)).facts.voices).toBeLessThan(0.1)
  })

  it('go round what the band has just played when the old voice comes back too soon', () => {
    const [x, y] = [sung(a, 8, 28, 32.0, 72), sung(b, 8, 64)]
    const { transition: t, facts } = plan(ask(x, y, 80))
    expect(facts.voices).toBeLessThan(0.1)
    if (handsAt(t, x, y)[0] === 32) expect(t.loop).toBe(-4 * t.perBar)
  })
})
