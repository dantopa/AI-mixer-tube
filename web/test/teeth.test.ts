import { describe, expect, it } from 'vitest'
import type { Analysis } from '../src/core/analysis/analyze.ts'
import type { Clip } from '../src/core/engine/timeline.ts'
import { compileSet } from '../src/core/mix/set.ts'
import { eachTooth, PER_BEAT } from '../src/ui/stage/teeth.ts'
import { playSong } from './fixtures/band.ts'
import { analysisOf } from './fixtures/known.ts'

const a = analysisOf(
  playSong({
    bpm: 90,
    arrangement: [
      ['verse', 8],
      ['outro', 8],
    ],
  }),
)
const b = analysisOf(
  playSong({
    bpm: 94,
    seed: 4,
    arrangement: [
      ['intro', 8],
      ['verse', 8],
    ],
  }),
)

const teeth = (clip: Clip, of: Analysis, from: number, to: number, every = 1) => {
  const out: { at: number; length: number; index: number }[] = []
  eachTooth(clip, of, from, to, every, (at, length, index) => out.push({ at, length, index }))
  return out
}

describe('the teeth of a wave', () => {
  const set = compileSet(
    [
      { id: 'a', analysis: a },
      { id: 'b', analysis: b },
    ],
    [{ style: 'blend', outBeat: 32, inBeat: 0, beats: 16, swap: 8, perBar: 4, outStep: 1, inStep: 1, nudge: 0 }],
  )
  const [ca, cb] = set.timeline.clips

  it('cover a song end to end, once', () => {
    const all = teeth(ca, a, ca.start, ca.end)
    for (let i = 1; i < all.length; i++) {
      expect(all[i].index).toBe(all[i - 1].index + 1)
      expect(Math.abs(all[i].at - all[i - 1].at - all[i - 1].length)).toBeLessThan(2)
    }
  })

  it('mesh in a mix: every beat of one song stands on a beat of the other', () => {
    const { enters, alone } = set.spans[1]
    const on = (x: { at: number; index: number }[]) => x.filter((t) => t.index % PER_BEAT === 0).map((t) => t.at)
    const [ta, tb] = [on(teeth(ca, a, enters, alone)), on(teeth(cb, b, enters, alone))]
    expect(tb.length).toBeGreaterThanOrEqual(16)
    // A frame or two of rounding, 0.05 ms: less than a thousandth of a pixel.
    for (const at of ta) expect(Math.min(...tb.map((x) => Math.abs(x - at)))).toBeLessThan(3)
  })

  it('ends when it is asked for nonsense', () => {
    expect(teeth(ca, a, NaN, NaN)).toEqual([])
    expect(teeth(ca, a, 100, 50)).toEqual([])
  })
})
