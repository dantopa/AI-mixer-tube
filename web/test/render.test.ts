import { beforeAll, describe, expect, it } from 'vitest'
import type { Analysis } from '../src/core/analysis/analyze.ts'
import { SetRenderer } from '../src/core/engine/renderer.ts'
import { Limiter } from '../src/core/engine/limiter.ts'
import type { SetTimeline } from '../src/core/engine/timeline.ts'
import { HOP } from '../src/core/engine/vocoder.ts'
import { Director } from '../src/core/mix/director.ts'
import { compileSet, levelOf } from '../src/core/mix/set.ts'
import { STYLES, type Transition } from '../src/core/mix/transition.ts'
import { playSong, rng, SR, type Song } from './fixtures/band.ts'
import { analysisOf, reader } from './fixtures/known.ts'

let a: Song
let b: Song
let aa: Analysis
let bb: Analysis
let usual: number

beforeAll(() => {
  a = playSong({
    bpm: 91,
    seed: 3,
    arrangement: [
      ['verse', 8],
      ['chorus', 8],
      ['outro', 8],
    ],
  })
  b = playSong({
    bpm: 96,
    seed: 9,
    root: 5,
    lead: 0.4,
    arrangement: [
      ['intro', 8],
      ['verse', 8],
      ['chorus', 8],
    ],
  })
  aa = analysisOf(a)
  bb = analysisOf(b)
  usual = Math.max(sharpest(a.left) * levelOf(aa), sharpest(b.left) * levelOf(bb))
})

const mix = (over: Partial<Transition> = {}): Transition => ({
  style: 'blend',
  outBeat: 64,
  inBeat: 0,
  beats: 32,
  swap: 16,
  perBar: 4,
  outStep: 1,
  inStep: 1,
  nudge: 0,
  ...over,
})

function renderAll(timeline: SetTimeline, only?: string, from = 0, frames = timeline.length) {
  const sources: Record<string, Song> = { a, b }
  const clips = only ? timeline.clips.filter((c) => c.track === only) : timeline.clips
  const r = new SetRenderer({ ...timeline, clips }, (id) => reader(sources[id]))
  if (from > 0) r.seek(from)
  const start = r.position
  const hops = Math.ceil(frames / HOP)
  const left = new Float32Array(hops * HOP)
  const right = new Float32Array(hops * HOP)
  for (let k = 0; k < hops; k++) expect(r.render(left.subarray(k * HOP, (k + 1) * HOP), right.subarray(k * HOP, (k + 1) * HOP))).toBe(true)
  return { left, right, start }
}

/** Times (s) of the kicks: where the energy under 150 Hz jumps. */
function kicks(x: Float32Array): number[] {
  const k = (2 * Math.PI * 150) / SR
  let y1 = 0
  let y2 = 0
  const col = 44
  const env = new Float32Array(Math.floor(x.length / col))
  for (let i = 0; i < env.length * col; i++) {
    y1 += k * (x[i] - y1)
    y2 += k * (y1 - y2)
    env[Math.floor(i / col)] += y2 * y2
  }
  const out: number[] = []
  let top = 0
  for (const v of env) top = Math.max(top, v)
  for (let i = 4; i < env.length - 1; i++) {
    const rise = env[i] - env[i - 4]
    if (rise > 0.08 * top && (out.length === 0 || i / (SR / col) - out[out.length - 1] > 0.25)) out.push((i * col) / SR)
  }
  return out
}

describe('rendering a set', () => {
  it('plays a song alone exactly as recorded, at its level', () => {
    const { timeline } = compileSet([{ id: 'a', analysis: aa }], [])
    expect(timeline.clips[0].gain).toBe(levelOf(aa))
    const g = (timeline.clips[0].gain = 0.5) // under the limiter
    const { left } = renderAll(timeline)
    let worst = 0
    for (let i = 5000; i < a.left.length - 5000; i++) worst = Math.max(worst, Math.abs(left[i + Limiter.latency] - a.left[i] * g))
    expect(worst).toBeLessThan(2e-3)
  })

  it('keeps the kicks of both songs together through the whole mix, within 3 ms', () => {
    // No bass swap here: both kicks must be there to be compared.
    const t = mix({ style: 'blend' })
    const set = compileSet(
      [
        { id: 'a', analysis: aa },
        { id: 'b', analysis: bb },
      ],
      [t],
    )
    for (const c of set.timeline.clips)
      for (const k of ['low', 'mid', 'high', 'fader'] as const) c.knobs[k] = Object.assign(c.knobs[k], { points: [{ at: 0, value: 1 }] })
    const from = set.spans[1].enters
    const ka = kicks(renderAll(set.timeline, 'a').left).filter((x) => x * SR > from + 4000 && x * SR < set.spans[0].ends - 4000)
    const kb = kicks(renderAll(set.timeline, 'b').left).filter((x) => x * SR > from + 4000 && x * SR < set.spans[0].ends - 4000)
    expect(ka.length).toBeGreaterThan(25)
    const off = ka.map((x) => Math.min(...kb.map((y) => Math.abs(x - y)))).filter((d) => d < 0.1)
    expect(off.length).toBeGreaterThan(20)
    expect(Math.max(...off) * 1000).toBeLessThan(3)
  })

  it('holds the tempo while two songs play, and then goes back to the new one without a step', () => {
    const set = compileSet(
      [
        { id: 'a', analysis: aa },
        { id: 'b', analysis: bb },
      ],
      [mix()],
    )
    const at = set.clocks[0].at
    for (let i = 1; i < at.length; i++) expect((60 * SR) / (at[i] - at[i - 1])).toBeCloseTo(91, 1)
    const { segments, end } = set.timeline.clips[1]
    const alone = segments.filter((x) => x.at >= set.spans[1].alone)
    const bpm = alone.map((x) => (96 * x.span) / x.length)
    expect(bpm[0]).toBeCloseTo(91, 1)
    for (let i = 1; i < bpm.length; i++) expect(Math.abs(bpm[i] - bpm[i - 1])).toBeLessThan(0.25)
    // Untouched from there on: copied sample by sample.
    const last = alone.at(-1)!
    expect(last.span).toBe(last.length)
    expect(Number.isInteger(last.at) && Number.isInteger(last.from)).toBe(true)
    segments.forEach((x, k) => {
      const next = segments[k + 1]
      expect(x.at + x.length).toBeCloseTo(next ? next.at : end, 3)
      if (next) expect(Math.abs(x.from + x.span - next.from)).toBeLessThan(1)
    })
  })

  it('goes on at the speed it has when a song leaves before it is back to its own', () => {
    const set = compileSet(
      [
        { id: 'a', analysis: aa },
        { id: 'b', analysis: bb },
        { id: 'c', analysis: aa },
      ],
      [mix(), mix({ outBeat: 48, beats: 16, swap: 8 })],
    )
    const own = set.timeline.clips[1].segments.filter((x) => x.at >= set.spans[1].alone && x.at < set.spans[1].leaves)
    const speed = own.at(-1)!.span / own.at(-1)!.length
    expect(speed).toBeLessThan(0.99)
    const { at } = set.clocks[1]
    expect((60 * SR) / (at[1] - at[0]) / 96).toBeCloseTo(speed, 2)
  })

  for (const style of STYLES) {
    it(`${style}: no clicks, no silence, nothing over full scale`, () => {
      const t =
        style === 'echo'
          ? mix({ style, beats: 0, swap: 0, outBeat: 80 })
          : style === 'drop' || style === 'roll'
            ? mix({ style, beats: 8, swap: 8, outBeat: 72, inBeat: 24 })
            : mix({ style })
      const set = compileSet(
        [
          { id: 'a', analysis: aa },
          { id: 'b', analysis: bb },
        ],
        [t],
      )
      const begin = set.spans[1].enters - 2 * SR
      const { left } = renderAll(set.timeline, undefined, begin, set.spans[1].alone + 3 * SR - begin)
      let peak = 0
      let jump = 0
      const from = SR
      const to = left.length
      for (let i = from; i < to; i++) {
        peak = Math.max(peak, Math.abs(left[i]))
        jump = Math.max(jump, Math.abs(left[i] - 2 * left[i - 1] + left[i - 2]))
      }
      expect(peak).toBeLessThanOrEqual(0.98)
      // The second difference of a click dwarfs that of the hi-hats already in the songs.
      expect(jump).toBeLessThan(2.2 * usual)
      // The songs breathe on their own (fills, a bare intro): the mix may not be emptier than the emptiest of that.
      expect(emptiest(left, from, to)).toBeGreaterThan(
        0.6 * Math.min(emptiest(a.left, SR, a.left.length - 2 * SR), emptiest(b.left, SR, b.left.length - 2 * SR)),
      )
    })
  }

  it('sounds the same after jumping into the middle as when played through', () => {
    const set = compileSet(
      [
        { id: 'a', analysis: aa },
        { id: 'b', analysis: bb },
      ],
      [mix()],
    )
    const whole = renderAll(set.timeline).left
    const from = Math.round(set.clocks[0].frame(12) / HOP) * HOP
    const part = renderAll(set.timeline, undefined, from, 4 * SR)
    let diff = 0
    let sum = 0
    for (let i = 0; i < part.left.length; i++) {
      diff += (whole[from + i] - part.left[i]) ** 2
      sum += whole[from + i] ** 2
    }
    // Phases of ringing notes may differ after a jump; levels and hits may not.
    expect(10 * Math.log10(diff / sum)).toBeLessThan(-8)
    const envelope = (x: Float32Array, o: number) => Array.from({ length: 60 }, (_, k) => rms(x, o + k * 2940, o + (k + 1) * 2940))
    const e1 = envelope(whole, from)
    const e2 = envelope(part.left, 0)
    for (let k = 0; k < 60; k++) expect(Math.abs(e1[k] - e2[k])).toBeLessThan(0.15 * Math.max(...e1))
  })

  it('keeps the tail of an echo whose cut is moved while the song plays', () => {
    const songs = [
      { id: 'a', analysis: aa },
      { id: 'b', analysis: bb },
    ]
    // The incoming song silent: what is left after the cut is the echo and nothing else.
    const cut = (outBeat: number) => {
      const set = compileSet(songs, [mix({ style: 'echo', beats: 0, swap: 0, outBeat })])
      return { ...set, timeline: { ...set.timeline, clips: set.timeline.clips.slice(0, 1) } }
    }
    const [early, late] = [cut(48), cut(64)]
    // On a straight grid the delay is the very same number.
    late.timeline.clips[0].echo!.delay = early.timeline.clips[0].echo!.delay
    const tail = (moved: boolean) => {
      const r = new SetRenderer(moved ? early.timeline : late.timeline, () => reader(a))
      const end = late.timeline.clips[0].end
      const hops = Math.ceil((end + 2 * SR) / HOP)
      const left = new Float32Array(HOP)
      let energy = 0
      for (let k = 0; k < hops; k++) {
        if (moved && k === 500) r.update(late.timeline)
        r.render(left, new Float32Array(HOP))
        if (k * HOP > end + HOP) for (const v of left) energy += v * v
      }
      return 10 * Math.log10(energy + 1e-12)
    }
    expect(tail(false)).toBeGreaterThan(0)
    expect(Math.abs(tail(true) - tail(false))).toBeLessThan(0.1)
  })

  it('waits for a song that comes late, without a seam', () => {
    const set = compileSet(
      [
        { id: 'a', analysis: aa },
        { id: 'b', analysis: bb },
      ],
      [mix()],
    )
    const sources: Record<string, Song> = { a, b }
    const chunk = 4
    /** The DJ's way of working: before each chunk it asks what it takes, and leaves the decks alone while something is missing. */
    const play = (tries: number) => {
      const r = new SetRenderer(set.timeline, (id) => (id === 'b' && tries > 0 ? null : reader(sources[id])))
      r.seek(set.spans[1].enters - SR)
      const out = new Float32Array(chunk * HOP * 64)
      const right = new Float32Array(HOP)
      const frames: number[] = []
      for (let k = 0; k < 64 * chunk; k += chunk) {
        while (tries > 0 && r.needed(chunk * HOP).includes('b')) tries--
        frames.push(r.position)
        for (let j = k; j < k + chunk; j++) expect(r.render(out.subarray(j * HOP, (j + 1) * HOP), right)).toBe(true)
      }
      expect(tries).toBe(0)
      return { out, frames }
    }
    const late = play(12)
    const onTime = play(0)
    expect(late.frames).toEqual(onTime.frames)
    expect(late.out).toEqual(onTime.out)
  })

  it('says where it is and what it needs right after a jump, the run-up included', () => {
    const set = compileSet(
      [
        { id: 'a', analysis: aa },
        { id: 'b', analysis: bb },
      ],
      [mix()],
    )
    const sources: Record<string, Song> = { a, b }
    const r = new SetRenderer(set.timeline, (id) => (id === 'b' ? null : reader(sources[id])))
    // A hair after the second song comes in: the run-up starts before it.
    const at = Math.ceil(set.spans[1].enters / HOP + 2) * HOP
    r.seek(at)
    expect(r.position).toBe(at)
    expect(r.needed(HOP).sort()).toEqual(['a', 'b'])
    expect(r.render(new Float32Array(HOP), new Float32Array(HOP))).toBe(false)
    expect(r.position).toBe(at)
  })

  it('can have its future changed while it plays, without touching what sounds', () => {
    const one = compileSet(
      [
        { id: 'a', analysis: aa },
        { id: 'b', analysis: bb },
      ],
      [mix()],
    )
    const two = compileSet(
      [
        { id: 'a', analysis: aa },
        { id: 'b', analysis: bb },
      ],
      [mix({ outBeat: 72, beats: 16, swap: 8 })],
    )
    const sources: Record<string, Song> = { a, b }
    const play = (change: boolean) => {
      const r = new SetRenderer(one.timeline, (id) => reader(sources[id]))
      const out = new Float32Array(40 * SR)
      const right = new Float32Array(HOP)
      for (let k = 0; (k + 1) * HOP <= out.length; k++) {
        if (change && k === 1000) r.update(two.timeline)
        r.render(out.subarray(k * HOP, (k + 1) * HOP), right)
      }
      return out
    }
    const same = play(false)
    const changed = play(true)
    const until = Math.min(same.length - HOP, one.spans[1].enters - 4 * HOP, two.spans[1].enters - 4 * HOP)
    expect(until).toBeGreaterThan(1000 * HOP + SR)
    for (let i = 0; i < until; i += 7) expect(Math.abs(same[i] - changed[i])).toBeLessThan(1e-6)
  })
})

describe('planning again while it plays', () => {
  it('never touches what is sounding, whenever it happens and whatever is asked', () => {
    const c = playSong({
      bpm: 94,
      seed: 12,
      root: 7,
      arrangement: [
        ['intro', 8],
        ['chorus', 16],
        ['outro', 8],
      ],
    })
    const known = { a: aa, b: bb, c: analysisOf(c) }
    const sources: Record<string, Song> = { a, b, c }
    const random = rng(2027)
    const pick = (n: number) => Math.floor(random() * n)
    let inMix = 0
    let changed = 0
    for (let n = 0; n < 40; n++) {
      const dj = new Director()
      for (const [id, x] of Object.entries(known)) dj.learn(id, x)
      dj.setOrder(['a', 'b', 'c'])
      dj.setTaste({ stay: 30 + 30 * pick(3), style: n % 3 === 0 ? STYLES[pick(5)] : undefined })
      const before = dj.direct(0)
      const { spans, timeline } = before.set
      // Half of the times, right in the middle of a change.
      const [x, y] = n % 2 ? [spans[1].enters, spans[1].alone] : [SR, timeline.length - 10 * SR]
      const decks = [0, 1].map(() => new SetRenderer(timeline, (id) => reader(sources[id])))
      const [left, right] = [new Float32Array(HOP), new Float32Array(HOP)]
      const other = new Float32Array(HOP)
      const from = Math.max(0, x + random() * (y - x) - SR)
      for (const r of decks) {
        r.seek(from)
        for (let k = 0; k < SR / HOP; k++) r.render(left, right)
      }
      const now = decks[0].position
      if (now >= spans[1].enters && now < spans[1].alone) inMix++
      const what = pick(4)
      if (what === 0) dj.setTaste({ stay: 45, style: STYLES[pick(5)] })
      else if (what === 1) dj.setOrder(now < spans[1].enters - 2 * SR ? ['a', 'c', 'b'] : ['a', 'b'])
      else if (what === 2) dj.mixNow(now)
      else dj.wish('b', 'c', { fixed: dj.others(1)[0]?.transition })
      const after = dj.direct(now)
      decks[1].update(after.set.timeline)
      // Both sets are the same up to the first change that is not; an echo opens a beat before its cut.
      const i = before.transitions.findIndex((t, k) => after.transitions[k] !== t)
      if (i >= 0) changed++
      const same = i < 0 ? Infinity : Math.min(before.set.spans[i + 1].enters, after.set.spans[i + 1]?.enters ?? Infinity) - 0.8 * SR
      for (let k = 0; k < (2 * SR) / HOP && decks[0].position + HOP < same; k++) {
        decks[0].render(left, right)
        decks[1].render(other, right)
        let off = 0
        for (let j = 0; j < HOP; j++) off = Math.max(off, Math.abs(other[j] - left[j]))
        expect(off, `moment ${n}, hop ${k}`).toBe(0)
      }
    }
    expect(inMix).toBeGreaterThan(12)
    expect(changed).toBeGreaterThan(20)
  })
})

const rms = (x: Float32Array, from: number, to: number) => {
  let s = 0
  for (let i = from; i < to; i++) s += x[i] * x[i]
  return Math.sqrt(s / (to - from))
}
/** Quietest beat-long stretch against the typical one. */
const emptiest = (x: Float32Array, from: number, to: number) => {
  const size = Math.round(0.65 * SR)
  const levels: number[] = []
  for (let i = from; i + size <= to; i += size / 5) levels.push(rms(x, Math.round(i), Math.round(i) + size))
  levels.sort((p, q) => p - q)
  return levels[0] / levels[levels.length >> 1]
}

/** Largest second difference: what a click would tower over. */
const sharpest = (x: Float32Array) => {
  let m = 0
  for (let i = 2; i < x.length; i++) m = Math.max(m, Math.abs(x[i] - 2 * x[i - 1] + x[i - 2]))
  return m
}
