import { parabola, type RawGrid } from './grid.ts'
import { LEVEL_RATE, type Levels } from './levels.ts'

/**
 * Moves a decoded grid from "the 10 ms frame the network fired on" to the attack of the drums.
 *
 * The network fires 0 to 30 ms away from the physical hit, by an amount that depends on the song. Two songs aligned on raw
 * network beats flam. Two kinds of music need two treatments:
 *
 *  - Made on a machine (nearly everything, cumbia included: 30 of the 36 songs of the test corpus): the grid is perfectly
 *    straight and its tempo is a round number, so the attacks of the whole stretch can be folded onto one single beat and
 *    the hit read off it to the millisecond.
 *  - Played by people: each beat follows the attacks around it, smoothed so that one late hit does not bend the grid.
 */
export interface Grid {
  /** Seconds, on the attacks, from the start of the song to its end. */
  beats: Float64Array
  /** Position of each beat in its bar, 0 = the 1. */
  position: Uint8Array
  beatsPerBar: 3 | 4
  /** Beats per minute most of the song runs at. */
  bpm: number
  /** Share of the song that runs on a machine-straight grid. */
  steadiness: number
}

/** Attack strength per column, all bands together: how much each has just risen, on a compressed scale. */
type Attacks = Float32Array

/** The low band rises later than the click of the same kick, through its own filter (measured: 3 to 7 ms). */
const LOW_BAND_LAG = 0.005
const LOW_SHIFT = Math.round(LOW_BAND_LAG * LEVEL_RATE)

/** Where the hit can be, seconds from where the network fired: it fires late far more often than early. */
const EARLIEST = -0.05
const LATEST = 0.025

export function refineGrid(raw: RawGrid, levels: Levels, durationSec: number): Grid {
  const x = attacks(levels)
  const n = raw.beats.length
  const beats = new Float64Array(n)
  const stretches = tempoStretches(raw.beats)
  const straight = stretches.flatMap(([from, to]) => {
    const tempo = exactStep(raw.beats.subarray(from, to))
    if (!tempo) return []
    return splitAtJumps(raw.beats, tempo.step, from, to)
      .filter(([a, b]) => isStraight(raw.beats.subarray(a, b), tempo.step, tempo.round))
      .map(([a, b]) => ({ from: a, to: b, step: tempo.step }))
  })
  // A song is made on a machine or it is not: a few straight bars inside a played one are luck.
  const share = straight.reduce((sum, s) => sum + s.to - s.from, 0) / n
  for (const [from, to] of stretches) beats.set(played(x, raw.beats.subarray(from, to)), from)
  if (share > 0.6) for (const s of straight) beats.set(folded(x, raw.beats.subarray(s.from, s.to), s.step), s.from)
  for (let i = 1; i < n; i++) if (beats[i] <= beats[i - 1]) beats[i] = beats[i - 1] + 0.01
  return {
    ...extend(beats, raw.position, raw.beatsPerBar, durationSec),
    beatsPerBar: raw.beatsPerBar,
    bpm: 60 / mainStep(beats),
    steadiness: share > 0.6 ? share : 0,
  }
}

const attacks = (levels: Levels): Attacks => rises([levels.low, 1, LOW_SHIFT], [levels.mid, 0.7, 0], [levels.high, 0.5, 0])

/** The audible hits of a song, one value per column of its levels, 0..255: what the mix is fine-tuned on. */
export function hitCurve(levels: Levels): Uint8Array<ArrayBuffer> {
  const x = rises([levels.mid, 0.7, 0], [levels.high, 1, 0])
  return Uint8Array.from(x, (v) => Math.min(255, Math.round(60 * v)))
}

function rises(...bands: (readonly [band: Float32Array, weight: number, shift: number])[]): Float32Array {
  const n = bands[0][0].length
  const out = new Float32Array(n)
  for (const [band, weight, shift] of bands) {
    const ref = percentile(band, 0.95) || 1e-6
    let a = 0
    let b = 0
    for (let i = 0; i < n; i++) {
      const c = Math.log1p((20 * band[i]) / ref)
      const rise = c - Math.min(a, b)
      if (rise > 0 && i >= shift) out[i - shift] += weight * rise
      a = b
      b = c
    }
  }
  return out
}

// ---- where the tempo or the count breaks ------------------------------------------------------------------------------

/** [from, to) stretches of beats between real tempo changes, judged on the 8 beats before and after each one. */
function tempoStretches(t: Float64Array): [number, number][] {
  const n = t.length
  const side = 8
  const change = (i: number) => (i < side || i + side >= n ? 0 : Math.abs(Math.log((t[i + side] - t[i]) / (t[i] - t[i - side]))))
  const out: [number, number][] = []
  let from = 0
  for (let i = side; i + side < n; i++) {
    if (change(i) < 0.045) continue
    let top = i
    for (let k = i; k < i + side; k++) if (change(k) > change(top)) top = k
    if (top - from >= 2) out.push([from, top])
    from = top
    i = top + side - 1
  }
  out.push([from, n])
  return out
}

/**
 * Tempo of a stretch as a beat length, made exact when it is a round number of beats per minute (sequencers run at those);
 * null when the stretch is too short to say.
 */
function exactStep(t: Float64Array): { step: number; round: boolean } | null {
  const n = t.length
  if (n < 24) return null
  // The slope between beats far apart averages the network's jitter out; the median survives jumps in the count.
  const far = Math.min(Math.floor(n / 2), 64)
  const slopes: number[] = []
  for (let i = 0; i + far < n; i++) slopes.push((t[i + far] - t[i]) / far)
  const step = median(slopes)
  const bpm = 60 / step
  const round = Math.round(bpm * 2) / 2
  // 8 ms of jitter at each end of a [far]-beat span: how far the slope can be off.
  const doubt = Math.max(0.05, (bpm * 0.012) / (far * step))
  return Math.abs(bpm - round) < doubt ? { step: 60 / round, round: true } : { step, round: false }
}

/** Beat times minus a straight count at [step]: flat while the song keeps the grid, a step where the count jumps. */
function drift(t: Float64Array, step: number): Float64Array {
  return Float64Array.from({ length: t.length }, (_, i) => t[i] - t[0] - i * step)
}

/** Edits and breaks of odd length move the grid at once: every side of such a jump gets its own straight grid. */
function splitAtJumps(t: Float64Array, step: number, from: number, to: number): [number, number][] {
  const d = drift(t.subarray(from, to), step)
  const side = 8
  const jump = (i: number) =>
    i < side || i + side > d.length ? 0 : Math.abs(median([...d.subarray(i, i + side)]) - median([...d.subarray(i - side, i)]))
  const out: [number, number][] = []
  let start = 0
  for (let i = side; i + side <= d.length; i++) {
    const j = jump(i)
    if (j < 0.03 || i - start < side) continue
    let top = i
    for (let k = i; k < Math.min(d.length - side, i + side); k++) if (jump(k) > jump(top)) top = k
    out.push([from + start, from + top])
    start = top
    i = top + side
  }
  out.push([from + start, to])
  return out
}

/**
 * The network's beats never leave a straight count for long: its jitter averages out, a drummer's drift does not.
 * Measured on the corpus: 3 to 29 ms on machine-made songs (it hops between two sounds 20 ms apart). A round tempo is
 * already half of the evidence, so it buys more tolerance.
 */
function isStraight(t: Float64Array, step: number, round: boolean): boolean {
  if (t.length < 8) return false
  const d = drift(t, step)
  const centre = median([...d])
  const off: number[] = []
  for (let i = 0; i + 8 <= d.length; i += 4) off.push(Math.abs(median([...d.subarray(i, i + 8)]) - centre))
  off.sort((a, b) => a - b)
  return off[Math.floor(0.9 * (off.length - 1))] < (round ? 0.032 : 0.02)
}

// ---- where the hit is -------------------------------------------------------------------------------------------------

/** Straight music: every beat of the stretch laid on top of the others, and the hit read off the pile. */
function folded(x: Attacks, t: Float64Array, step: number): Float64Array {
  const at = t[0] + median([...drift(t, step)])
  const lo = Math.floor(EARLIEST * LEVEL_RATE)
  const count = Float64Array.from({ length: t.length }, (_, i) => at + i * step)
  const top = peakOf(pileUp(x, count, lo, Math.ceil(LATEST * LEVEL_RATE) - lo + 1))
  const phase = top === null ? 0 : (lo + top) / LEVEL_RATE
  return count.map((v) => v + phase)
}

/** The attacks around every beat of [t], [size] columns from [lo], laid on top of each other. */
function pileUp(x: Attacks, t: Float64Array, lo: number, size: number): Float64Array {
  const pile = new Float64Array(size)
  for (const beat of t) for (let k = 0; k < size; k++) pile[k] += sample(x, beat * LEVEL_RATE + lo + k)
  return pile
}

/**
 * Played music. The offset between network and hit is taken from the pile of the 25 beats around (a fill does not vote
 * alone), and the result smoothed with a straight-line fit over the 15 beats around each one.
 */
function played(x: Attacks, t: Float64Array): Float64Array {
  const n = t.length
  const lo = Math.floor(EARLIEST * LEVEL_RATE)
  const size = Math.ceil(LATEST * LEVEL_RATE) - lo + 1
  const hits = new Float64Array(n)
  const trust = new Float64Array(n)
  const usual = peakOf(pileUp(x, t, lo, size))
  for (let i = 0; i < n; i++) {
    const pile = new Float64Array(size)
    const own = new Float64Array(size)
    for (let j = Math.max(0, i - 12); j <= Math.min(n - 1, i + 12); j++) {
      const w = Math.exp(-0.5 * ((j - i) / 5) ** 2)
      for (let k = 0; k < size; k++) {
        const v = sample(x, t[j] * LEVEL_RATE + lo + k)
        pile[k] += w * v
        if (j === i) own[k] = v
      }
    }
    // Where nothing hits (a break without drums) the offset of the rest of the song still holds.
    const around = peakOf(pile) ?? usual
    if (around === null) {
      hits[i] = t[i]
      trust[i] = 0.1
      continue
    }
    // The beat's own attack, when it has one within 14 ms of where the others put it.
    let best = -1
    for (let k = Math.max(1, Math.ceil(around - 4)); k <= Math.min(size - 2, Math.floor(around + 4)); k++)
      if (own[k] >= own[k - 1] && own[k] >= own[k + 1] && own[k] > (best < 0 ? 0.15 : own[best])) best = k
    const where = best < 0 ? around : best + parabola(own, best)
    hits[i] = t[i] + (lo + where) / LEVEL_RATE
    trust[i] = best < 0 ? 0.2 : 1
  }
  return hits.map((_, i) => lineAround(hits, trust, i, 7))
}

/** Highest point of a pile (sub-column), smoothed over three columns; null when it is flat. */
function peakOf(pile: Float64Array): number | null {
  const s = pile.map((v, k) => 0.25 * (pile[k - 1] ?? v) + 0.5 * v + 0.25 * (pile[k + 1] ?? v))
  let top = 0
  let sum = 0
  for (let k = 0; k < s.length; k++) {
    sum += s[k]
    if (s[k] > s[top]) top = k
  }
  return s[top] > (1.3 * sum) / s.length ? top + parabola(s, top) : null
}

function sample(x: Float32Array, at: number): number {
  const i = Math.floor(at)
  if (i < 0 || i + 1 >= x.length) return 0
  return x[i] + (x[i + 1] - x[i]) * (at - i)
}

/** Weighted (tricube) straight-line fit of the beats within [reach], evaluated at beat [i]. */
function lineAround(t: Float64Array, w: Float64Array, i: number, reach: number): number {
  let sw = 0
  let sx = 0
  let sy = 0
  let sxx = 0
  let sxy = 0
  for (let k = Math.max(0, i - reach); k <= Math.min(t.length - 1, i + reach); k++) {
    const d = k - i
    const v = w[k] * (1 - Math.abs(d / (reach + 1)) ** 3) ** 3
    sw += v
    sx += v * d
    sy += v * t[k]
    sxx += v * d * d
    sxy += v * d * t[k]
  }
  const det = sw * sxx - sx * sx
  return Math.abs(det) < 1e-9 ? t[i] : (sy * sxx - sx * sxy) / det
}

// ---- the whole song ---------------------------------------------------------------------------------------------------

/** Counts on at the edge tempo to the start and the end of the song, so every moment of it belongs to a bar. */
function extend(
  beats: Float64Array,
  position: Uint8Array,
  perBar: number,
  durationSec: number,
): { beats: Float64Array; position: Uint8Array } {
  const n = beats.length
  const span = Math.min(8, n - 1)
  const first = (beats[span] - beats[0]) / span
  const last = (beats[n - 1] - beats[n - 1 - span]) / span
  const before = Math.max(0, Math.floor(beats[0] / first))
  const after = Math.max(0, Math.floor((durationSec - beats[n - 1]) / last))
  const out = new Float64Array(before + n + after)
  const pos = new Uint8Array(out.length)
  for (let i = 0; i < before; i++) {
    out[i] = beats[0] - (before - i) * first
    pos[i] = (((position[0] - (before - i)) % perBar) + perBar) % perBar
  }
  out.set(beats, before)
  pos.set(position, before)
  for (let i = 0; i < after; i++) {
    out[before + n + i] = beats[n - 1] + (i + 1) * last
    pos[before + n + i] = (position[n - 1] + i + 1) % perBar
  }
  return { beats: out, position: pos }
}

/** The beat length most of the song's time is spent at. */
function mainStep(t: Float64Array): number {
  const d = Array.from(t.subarray(1), (x, i) => x - t[i]).sort((a, b) => a - b)
  const total = d.reduce((a, b) => a + b, 0)
  let run = 0
  for (const x of d) if ((run += x) >= total / 2) return x
  return d[d.length >> 1]
}

export function median(x: number[]): number {
  if (x.length === 0) return 0
  const s = [...x].sort((a, b) => a - b)
  return s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2
}

export function percentile(x: Float32Array, p: number): number {
  const sorted = x.slice().sort()
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0
}
