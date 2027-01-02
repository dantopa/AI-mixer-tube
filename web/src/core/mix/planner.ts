import type { Analysis } from '../analysis/analyze.ts'
import { CLASH, clash, intervals, type IntervalVector } from '../analysis/tonality.ts'
import { bandGains } from '../engine/timeline.ts'
import { beatAt, beatTime, levelOf } from './set.ts'
import { MixClock, movesOf, type Style, type Transition } from './transition.ts'

/**
 * Decides where and how one song gives way to the next.
 *
 * It thinks the way a DJ does: a change of song is a moment, not a stretch. It looks for the bar of each song on which the
 * new one should take over (both on a phrase line, the new one arriving with its bass, the old one having said its piece)
 * and only then for how much of each side can overlap around it. Every combination is tried on paper: bar by bar, with the
 * real knob curves, how loud would it be, who has the bass, do the two harmonies fight, do two leads talk at once.
 */
export interface PlanRequest {
  out: Analysis
  in: Analysis
  /** Seconds of the outgoing song from which it is free to go: its own entrance is over and it has had a moment to itself. */
  freeFrom: number
  /** Seconds of it before which nothing can happen at all, moment or not: still coming in, or already mixed. By default, [freeFrom]. */
  notBefore?: number
  /** When nothing fits, leave right away instead of playing the song out. */
  atOnce?: boolean
  /** Seconds of each song the crowd should get, more or less. Infinity = play it out. */
  stay: number
  /** Where the outgoing song came in (seconds of it): [stay] counts from there. */
  enteredAt: number
  /** Only this style, or the DJ's choice. */
  style?: Style
  /** The last styles used, newest first: a DJ does not repeat a trick. */
  recent?: Style[]
}

/** What the plan is made of, for the interface to tell and for tests to check. */
export interface PlanFacts {
  /** Tempo difference the listener travels, fraction (0.05 = 5 % faster). */
  tempoChange: number
  /** 0 fine .. 1 clash. */
  harmonyClash: number
  /** Both songs change hands on a phrase line (of 8 bars). */
  onPhrase: boolean
  /** Deepest hole and highest bump of the level through the mix, dB. */
  hole: number
  bump: number
  /** Share of the mix with no bass from anyone. */
  bassless: number
}

export interface Plan {
  transition: Transition
  score: number
  facts: PlanFacts
}

/** Tempos farther apart than this are not bent to meet: the change is a cut. */
export const MAX_BEND = 0.14

/** Weights of the three bands in how loud a bar feels. */
const FEEL = [0.55, 1, 0.8]

interface Side {
  a: Analysis
  bars: number
  /** Power per bar and band, at the level the song plays in the set. */
  power: [Float64Array, Float64Array, Float64Array]
  /** Usual power of each band in the song's full passages. */
  usual: [number, number, number]
  /** 0..1: how much of its full self the song is giving. */
  drive: Float64Array
  /** Harmony of each bar (and of each pair of bars); null where there is none. */
  harmony: [(IntervalVector | null)[], (IntervalVector | null)[]]
}

export function plan(request: PlanRequest): Plan {
  return candidates(request)[0]
}

/** The best plans, best first, no two on the same pair of bars. */
export function candidates(request: PlanRequest, count = 6): Plan[] {
  const out = side(request.out)
  const inc = side(request.in)
  const [outStep, inStep] = tempoSteps(request.out.grid.bpm, request.in.grid.bpm)
  // Past the last bar when it is freed after the end: then there is nothing to go through.
  const firstOut = request.freeFrom > out.a.bars.start[out.bars] ? out.bars + 1 : Math.max(1, barAt(out.a, request.freeFrom))
  const latestIn = Math.min(Math.floor(inc.bars * 0.5), 48 * inStep)
  const drafts: Draft[] = []
  for (let sa = firstOut; sa <= out.bars; sa++) {
    const lineOut = line(out.a, sa)
    if (lineOut < 0.3) continue
    for (let sb = 0; sb <= latestIn; sb++) {
      const lineIn = sb === 0 ? 0.8 : line(inc.a, sb)
      if (lineIn < 0.3) continue
      const phrase = Math.min(lineOut, lineIn)
      for (const shape of SHAPES) {
        if (request.style && shape.style !== request.style) continue
        const d = draft(request, out, inc, outStep, inStep, sa, sb, shape, phrase, firstOut)
        if (d) drafts.push(d)
      }
    }
  }
  // Trying a mix on paper can only take points away: going from the most promising down, once the drafts left are worse
  // than the plans in hand there is nothing more to find.
  drafts.sort((x, y) => y.score - x.score)
  const best = new Map<string, Plan>()
  const worst = () => (best.size < count ? -Infinity : Math.min(...[...best.values()].map((p) => p.score)))
  let floor = -Infinity
  for (const d of drafts) {
    if (d.score <= floor) break
    const plan = tryOut(out, inc, d)
    const known = best.get(d.moment)
    if (known ? plan.score > known.score : plan.score > floor) {
      best.set(d.moment, plan)
      if (best.size > count) {
        const last = worst()
        for (const [k, p] of best) {
          if (p.score !== last) continue
          best.delete(k)
          break
        }
      }
      floor = worst()
    }
  }
  if (best.size === 0) {
    // Short of room, the song gives up its moment alone before the mix is given up.
    const { notBefore = request.freeFrom } = request
    return notBefore < request.freeFrom ? candidates({ ...request, freeFrom: notBefore }, count) : [fallback(request, outStep, inStep)]
  }
  return [...best.values()].sort((x, y) => y.score - x.score)
}

/** What a change made by hand would sound like, in the same terms the DJ judges its own. */
export function assess(outgoing: Analysis, incoming: Analysis, t: Transition): PlanFacts {
  const out = side(outgoing)
  const inc = side(incoming)
  const tempoOut = beatLength(outgoing, t.outBeat, Math.max(1, t.beats) * t.outStep) * t.outStep
  const tempoIn = beatLength(incoming, t.inBeat, Math.max(1, t.beats) * t.inStep) * t.inStep
  const { perBar } = t
  const barOf = (a: Analysis, beat: number) => nearest(a.bars.beat, beat)
  const sa = barOf(outgoing, t.outBeat + t.swap * t.outStep)
  const sb = barOf(incoming, t.inBeat + t.swap * t.inStep)
  const facts: PlanFacts = {
    tempoChange: tempoOut / tempoIn - 1,
    harmonyClash: 0,
    onPhrase: Math.min(line(outgoing, sa), sb === 0 ? 0.8 : line(incoming, sb)) >= 0.8,
    hole: 0,
    bump: 0,
    bassless: 0,
  }
  if (t.beats >= perBar)
    simulate(
      out,
      inc,
      t,
      { style: t.style, before: Math.round(t.swap / perBar), after: Math.round((t.beats - t.swap) / perBar), taste: 0 },
      sa,
      sb,
      facts,
    )
  return facts
}

function nearest(x: ArrayLike<number>, value: number): number {
  let best = 0
  for (let i = 1; i < x.length; i++) if (Math.abs(x[i] - value) < Math.abs(x[best] - value)) best = i
  return best
}

/** Bars of overlap before and after the change of hands. */
interface MixShape {
  style: Style
  before: number
  after: number
  /** How much this DJ likes it, all else being equal. */
  taste: number
}

const SHAPES: MixShape[] = [
  { style: 'blend', before: 8, after: 8, taste: 0.05 },
  { style: 'blend', before: 8, after: 4, taste: 0.05 },
  { style: 'blend', before: 4, after: 4, taste: 0.05 },
  { style: 'blend', before: 4, after: 2, taste: -0.02 },
  { style: 'blend', before: 2, after: 2, taste: -0.12 },
  { style: 'wash', before: 4, after: 4, taste: -0.15 },
  { style: 'wash', before: 2, after: 4, taste: -0.2 },
  // Tricks: the two songs are hardly heard together, and that is what people come for.
  { style: 'drop', before: 2, after: 0, taste: -0.4 },
  { style: 'roll', before: 2, after: 0, taste: -0.45 },
  // It stops the groove: only when nothing else is possible, or on request.
  { style: 'echo', before: 0, after: 0, taste: -1 },
]

/** A mix worth trying: everything that can be said without simulating it. */
interface Draft {
  transition: Transition
  shape: MixShape
  sa: number
  sb: number
  /** Names the pair of bars where the songs change hands. */
  moment: string
  score: number
  tempoChange: number
  onPhrase: boolean
}

function draft(
  q: PlanRequest,
  out: Side,
  inc: Side,
  outStep: 1 | 2,
  inStep: 1 | 2,
  sa: number,
  sb: number,
  shape: MixShape,
  phrase: number,
  firstOut: number,
): Draft | null {
  const perBar = out.a.grid.beatsPerBar
  if (shape.style !== 'echo' && inc.a.grid.beatsPerBar !== perBar) return null
  const fromOut = sa - shape.before * outStep
  const toOut = sa + shape.after * outStep
  const fromIn = sb - shape.before * inStep
  const toIn = sb + shape.after * inStep
  if (fromOut < firstOut || toOut > out.bars || fromIn < 0 || toIn + 16 > inc.bars) return null
  // A bar with a beat too many, or one short, would leave the 1 of a song on another beat of the other.
  if (!whole(out.a, fromOut, toOut) || !whole(inc.a, fromIn, toIn)) return null

  const beats = (shape.before + shape.after) * perBar
  const transition: Transition = {
    style: shape.style,
    outBeat: out.a.bars.beat[fromOut],
    inBeat: inc.a.bars.beat[fromIn],
    beats,
    swap: shape.before * perBar,
    perBar,
    outStep,
    inStep,
    nudge: 0,
  }

  // The tempos where the two actually meet, not the songs' averages: bands speed up, and some records change tempo halfway.
  const tempoOut = beatLength(out.a, transition.outBeat, beats * outStep) * outStep
  const tempoIn = beatLength(inc.a, transition.inBeat, beats * inStep) * inStep
  const tempoChange = tempoOut / tempoIn - 1
  const bend = Math.abs(tempoChange)
  if (beats > 0) {
    if (bend > MAX_BEND) return null
    if (!even(out.a, transition.outBeat, beats * outStep) || !even(inc.a, transition.inBeat, beats * inStep)) return null
  }

  let score = shape.taste + 0.9 * phrase
  const recent = q.recent ?? []
  recent.slice(0, 4).forEach((s, i) => {
    if (s === shape.style && s !== 'blend') score -= 0.3 / (i + 1)
  })

  // How long the outgoing song has been on, against how long it should be.
  const leaves = q.out.bars.start[Math.min(sa, out.bars)]
  const played = leaves - q.enteredAt
  const available = q.out.duration - q.enteredAt
  const wish = Math.min(q.stay, available * 0.93)
  const off = (played - wish) / Math.max(30, wish)
  score -= off < 0 ? 1.6 * off * off + 0.35 * -off : 0.7 * off * off + 0.2 * off

  // What the crowd does not get to hear of the new song.
  const skipped = inc.a.bars.start[fromIn] / inc.a.duration
  score -= 0.9 * skipped

  // The landing: the new song has to arrive with something.
  const landing = average(inc.drive, sb, sb + 8)
  const before = average(out.drive, sa - 8, sa)
  const lead = sb > 0 ? average(inc.drive, sb - 4, sb) : 0
  score += 0.35 * Math.min(1, Math.max(0, landing - lead))
  score -= 0.9 * Math.max(0, before - landing - 0.12)
  // The exit: leaving when the song was winding down anyway.
  if (sa < out.bars) score += 0.15 * Math.min(1, Math.max(0, before - average(out.drive, sa, sa + 8)))

  if (beats > 0) {
    score -= 3 * Math.max(0, bend - 0.04) + 1.2 * bend
    // A mix should last long enough to be one, and not so long that it becomes a third song.
    const seconds = beats * tempoOut
    if (shape.after > 0) score -= 0.03 * Math.max(0, 9 - seconds) + 0.015 * Math.max(0, seconds - 26)
  }
  return { transition, shape, sa, sb, moment: `${sa}/${sb}`, score, tempoChange, onPhrase: phrase >= 0.8 }
}

function tryOut(out: Side, inc: Side, d: Draft): Plan {
  const facts: PlanFacts = { tempoChange: d.tempoChange, harmonyClash: 0, onPhrase: d.onPhrase, hole: 0, bump: 0, bassless: 0 }
  if (d.transition.beats > 0) simulate(out, inc, d.transition, d.shape, d.sa, d.sb, facts)
  const cost = 0.09 * Math.max(0, facts.hole - 2.5) + 0.05 * Math.max(0, facts.bump - 2.5) + 0.7 * facts.bassless + 0.6 * facts.harmonyClash
  return { transition: d.transition, score: d.score - cost, facts }
}

/** The mix on paper: levels, bass and harmony at four points of every bar, through the real knob curves. */
function simulate(out: Side, inc: Side, t: Transition, shape: MixShape, sa: number, sb: number, facts: PlanFacts): void {
  const { perBar } = t
  const UNIT = 1000
  const clock = new MixClock(Float64Array.from({ length: t.beats + 1 }, (_, i) => i * UNIT))
  const moves = movesOf(t, clock)
  const reference = loudnessOf(out, sa - (shape.before + 4) * t.outStep, sa - shape.before * t.outStep)
  const arrival = loudnessOf(inc, sb + shape.after * t.inStep, sb + (shape.after + 8) * t.inStep)
  let bassless = 0
  let points = 0
  let clashes = 0
  let weight = 0
  for (let bar = -shape.before; bar < shape.after; bar++) {
    const barOut = sa + bar * t.outStep
    const barIn = sb + bar * t.inStep
    const chordClash = clash(out.harmony[t.outStep - 1][barOut] ?? null, inc.harmony[t.inStep - 1][barIn] ?? null)
    for (let q = 0; q < 4; q++) {
      const at = (shape.before + bar + (q + 0.5) / 4) * perBar * UNIT
      const o = bandGains(moves.out, at)
      const n = bandGains(moves.in, at)
      let power = 0
      const mids = [0, 0]
      for (let b = 0; b < 3; b++) {
        const po = o[b] ** 2 * averageOf(out.power[b], barOut, t.outStep)
        const pi = n[b] ** 2 * averageOf(inc.power[b], barIn, t.inStep)
        power += FEEL[b] * (po + pi)
        if (b === 0 && po + pi < 0.08 * Math.max(out.usual[0], inc.usual[0])) bassless++
        if (b === 1) {
          mids[0] = po
          mids[1] = pi
        }
      }
      points++
      const x = (shape.before + bar + (q + 0.5) / 4) / (shape.before + shape.after)
      const level = 10 * Math.log10(power + 1e-9) - (reference + (arrival - reference) * x)
      facts.hole = Math.max(facts.hole, -level)
      facts.bump = Math.max(facts.bump, level)
      // Two harmonies only fight while both can be heard.
      const together = Math.sqrt(mids[0] * mids[1]) / (0.5 * (out.usual[1] + inc.usual[1]))
      clashes += together * Math.min(1, Math.max(0, (chordClash - CLASH.fine) / (CLASH.bad - CLASH.fine)))
      weight += 0.35
    }
  }
  facts.bassless = bassless / points
  facts.harmonyClash = Math.min(1, clashes / weight)
}

const sides = new WeakMap<Analysis, Side>()

function side(a: Analysis): Side {
  const known = sides.get(a)
  if (known) return known
  const g = 20 * Math.log10(levelOf(a))
  const power = [a.bars.low, a.bars.mid, a.bars.high].map((x) => Float64Array.from(x, (v) => 10 ** ((v + g) / 10))) as Side['power']
  const usual = power.map((x) => quantile(x, 0.7)) as Side['usual']
  const n = a.bars.count
  const drive = Float64Array.from({ length: n }, (_, i) => {
    const band = (b: number, floor: number) =>
      Math.min(1, Math.max(0, 1 + (10 * Math.log10((power[b][i] + 1e-9) / (usual[b] + 1e-9))) / floor))
    return 0.45 * band(0, 14) + 0.35 * band(1, 14) + 0.2 * band(2, 16)
  })
  const harmony = [1, 2].map((count) => Array.from({ length: n }, (_, i) => chord(a, i, count))) as Side['harmony']
  const made = { a, bars: n, power, usual, drive, harmony }
  sides.set(a, made)
  return made
}

/** 1 on the first bar of a 16-bar block, a bit less on its half, little on a 4-bar line, nothing elsewhere. */
function line(a: Analysis, bar: number): number {
  const p = a.phrases
  if (bar >= a.bars.count) return 0.8
  const pos = p.position[bar]
  if (pos === 0) return 1
  if (pos === 8) return 0.9
  // Where the lines are a guess, a 4-bar line may as well be the real one.
  return pos % 4 === 0 ? (p.certainty >= 3 ? 0.4 : 0.6) : 0
}

/** Which song counts double, when one of them does (85 and 170 are the same dance). */
export function tempoSteps(out: number, into: number): [1 | 2, 1 | 2] {
  const options: [1 | 2, 1 | 2][] = [
    [1, 1],
    [1, 2],
    [2, 1],
  ]
  return options.reduce((best, o) =>
    Math.abs(Math.log(out / o[0] / (into / o[1]))) < Math.abs(Math.log(out / best[0] / (into / best[1]))) - 0.02 ? o : best,
  )
}

/** How far apart two songs are for the feet: 0.04 = 4 %, counting half and double time as the same. */
export function tempoGap(a: number, b: number): number {
  const [x, y] = tempoSteps(a, b)
  return Math.abs(Math.log(a / x / (b / y)))
}

/** Nothing fits any more: play it to the end, or to right now when the end has passed, and start the next one clean. */
function fallback(q: PlanRequest, outStep: 1 | 2, inStep: 1 | 2): Plan {
  const { grid, bars } = q.out
  const last = bars.count > 0 ? bars.beat[bars.count] : grid.beats.length - 1
  const from = q.notBefore ?? q.freeFrom
  const outBeat = !q.atOnce && beatTime(q.out, last) >= from ? last : Math.ceil(beatAt(q.out, from))
  return {
    transition: {
      style: 'echo',
      outBeat,
      inBeat: q.in.bars.beat[0],
      beats: 0,
      swap: 0,
      perBar: grid.beatsPerBar,
      outStep,
      inStep,
      nudge: 0,
    },
    score: -9,
    facts: { tempoChange: q.in.grid.bpm / q.out.grid.bpm - 1, harmonyClash: 0, onPhrase: false, hole: 0, bump: 0, bassless: 0 },
  }
}

function chord(a: Analysis, bar: number, count: number): IntervalVector | null {
  const profile = new Float64Array(12)
  let sum = 0
  for (let b = bar; b < bar + count && b < a.bars.count; b++) {
    for (let k = 0; k < 12; k++) {
      profile[k] += a.bars.chroma[b * 12 + k]
      sum += a.bars.chroma[b * 12 + k]
    }
  }
  if (sum <= 0) return null
  for (let k = 0; k < 12; k++) profile[k] /= sum
  return intervals(profile)
}

function loudnessOf(s: Side, from: number, to: number): number {
  let sum = 0
  let n = 0
  for (let i = Math.max(0, from); i < Math.min(s.bars, to); i++) {
    for (let b = 0; b < 3; b++) sum += FEEL[b] * s.power[b][i]
    n++
  }
  if (n === 0) for (let b = 0; b < 3; b++) sum += FEEL[b] * s.usual[b]
  return 10 * Math.log10(sum / Math.max(1, n) + 1e-9)
}

function barAt(a: Analysis, seconds: number): number {
  let i = 0
  while (i < a.bars.count && a.bars.start[i] < seconds) i++
  return i
}

/** Seconds per beat over [count] beats from [from]. */
const beatLength = (a: Analysis, from: number, count: number) => {
  const n = Math.max(8, count)
  return (beatTime(a, from + n) - beatTime(a, from)) / n
}

/** Every bar from line [from] to line [to] has all its beats and no more. */
function whole(a: Analysis, from: number, to: number): boolean {
  const { beat } = a.bars
  for (let i = from; i < to; i++) if (beat[i + 1] - beat[i] !== a.grid.beatsPerBar) return false
  return true
}

/** No change of tempo inside the stretch. */
function even(a: Analysis, from: number, count: number): boolean {
  const usual = beatLength(a, from, count)
  for (let i = from; i < from + count; i++) if (Math.abs((beatTime(a, i + 1) - beatTime(a, i)) / usual - 1) > 0.07) return false
  return true
}

const averageOf = (x: Float64Array, from: number, count: number) =>
  count === 1 ? (x[from] ?? 0) : ((x[from] ?? 0) + (x[from + 1] ?? 0)) / 2

function average(x: Float64Array, from: number, to: number): number {
  let s = 0
  let n = 0
  for (let i = Math.max(0, from); i < Math.min(x.length, to); i++, n++) s += x[i]
  return n ? s / n : 0
}

function quantile(x: Float64Array, p: number): number {
  const s = [...x].sort((a, b) => a - b)
  return s[Math.floor(p * (s.length - 1))] ?? 0
}
