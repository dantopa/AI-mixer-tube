import type { BeatLogits } from './beatNet.ts'
import { MEL_FPS } from './mel.ts'

/**
 * From "how much the network believes there is a beat here" to one steady grid of beats and bars for the whole song.
 *
 * Picking the peaks is not enough on the music this app is for: on cumbia the network drops beats and locks for a while
 * onto the tresillo (3/2 of the tempo), and its bar line jumps between beats 1 and 3. So the grid is decoded for the song
 * as a whole, as the most likely sequence of beats, positions in the bar and tempo:
 *
 *  - a beat placed on a frame earns that frame's log-odds (negative where the network hears none), so a tempo twice too
 *    fast pays for the beats nobody plays and one twice too slow misses half of the ones that are there;
 *  - a bar line earns the frame's downbeat log-odds;
 *  - the period may breathe around a few tempo hypotheses taken from the song itself. Changing hypothesis is dear, and
 *    not allowed between tempos in a 3:2, 4:3 or 2:1 ratio: that is never the band, it is the tracker changing its mind;
 *  - bars of a wrong length exist (a stretched break, a two-beat pickup) but cost a lot;
 *  - where the network hears no beat at all (a drumless break) it is not evidence against the grid: counting on is free.
 */
export interface RawGrid {
  /** Seconds. */
  beats: Float64Array
  /** Position of each beat in its bar, 0 = the 1. */
  position: Uint8Array
  beatsPerBar: 3 | 4
  /** Beats where the bar count was broken to follow the evidence. */
  slips: number
  /** Mean log-odds per beat: how well the grid explains what the network heard. */
  support: number
}

/** Decoding resolution, frames per second. */
const FPS = 100
const BEAT_CLIP = 5
const BAR_CLIP = 6
const TIGHTNESS = 900
/** Farthest a beat interval may be from its tempo hypothesis. */
const STRETCH = 0.1
const TEMPO_CHANGE = 24
const SLIP = 14
/** A 3/4 reading must explain the song this much better (log-odds per bar) than 4/4 to be believed. */
const WALTZ_MARGIN = 1.0
const MIN_PERIOD = 60 / 185
const MAX_PERIOD = 60 / 62
const MAX_HYPOTHESES = 7

const clip = (x: number, limit: number) => (x > limit ? limit : x < -limit ? -limit : x)

/** Frames whose logit is positive and the largest within 70 ms, with a parabolic guess of where the peak lies. */
export function peaks(x: Float32Array, threshold = 0): number[] {
  const out: number[] = []
  for (let i = 0; i < x.length; i++) {
    const v = x[i]
    if (v <= threshold) continue
    let isMax = true
    for (let k = Math.max(0, i - 3); k <= Math.min(x.length - 1, i + 3); k++) {
      if (x[k] > v || (x[k] === v && k < i)) {
        isMax = false
        break
      }
    }
    if (isMax) out.push(i + parabola(x, i))
  }
  return out
}

/** Offset (-0.5..0.5) of the vertex of the parabola through a local maximum and its neighbours. */
export function parabola(x: ArrayLike<number>, i: number): number {
  if (i <= 0 || i >= x.length - 1) return 0
  const d = x[i - 1] - 2 * x[i] + x[i + 1]
  return d < -1e-9 ? clip((0.5 * (x[i - 1] - x[i + 1])) / d, 0.5) : 0
}

/** Tempo hypotheses (beat periods, seconds): what the picked beats and bars repeat at, and their simple relatives. */
function hypotheses(beatTimes: number[], barTimes: number[]): number[] {
  const votes = new Map<number, number>()
  const vote = (period: number, weight: number) => {
    if (period < MIN_PERIOD || period > MAX_PERIOD) return
    // 1.5 % wide bins on a logarithmic axis, shared with the neighbours.
    const bin = Math.round(Math.log(period) / 0.015)
    for (const [k, w] of [
      [-1, 0.5],
      [0, 1],
      [1, 0.5],
    ])
      votes.set(bin + k, (votes.get(bin + k) ?? 0) + w * weight)
  }
  for (let i = 1; i < beatTimes.length; i++) {
    const d = beatTimes[i] - beatTimes[i - 1]
    for (const [ratio, w] of [
      [1, 1],
      [2, 0.3],
      [0.5, 0.3],
      [1.5, 0.35],
      [2 / 3, 0.35],
    ])
      vote(d * ratio, w)
  }
  for (let i = 1; i < barTimes.length; i++) {
    const d = barTimes[i] - barTimes[i - 1]
    for (const div of [2, 3, 4, 8]) vote(d / div, div === 4 ? 1.5 : 0.75)
  }
  const all = [...beatTimes.slice(1).map((t, i) => t - beatTimes[i]), ...barTimes.slice(1).map((t, i) => (t - barTimes[i]) / 4)]
  const picked: number[] = []
  for (const [bin] of [...votes].sort((a, b) => b[1] - a[1])) {
    const centre = Math.exp(bin * 0.015)
    if (picked.some((p) => Math.abs(Math.log(p / centre)) < 0.06)) continue
    // Sharpen the bin with the real intervals that support it, at any of its simple ratios.
    const near = all.flatMap((d) => [d, d * 2, d / 2, d * 1.5, (d * 2) / 3]).filter((d) => Math.abs(Math.log(d / centre)) < 0.025)
    picked.push(near.length ? near.reduce((a, b) => a + b, 0) / near.length : centre)
    if (picked.length >= MAX_HYPOTHESES) break
  }
  return picked
}

/** Two tempos of one same pulse, counted differently: 2:1, 3:2 or 4:3 within [tolerance]. */
const isTrackerRatio = (a: number, b: number, tolerance: number) => {
  const r = Math.max(a, b) / Math.min(a, b)
  return [4 / 3, 3 / 2, 2, 8 / 3, 3, 4].some((x) => Math.abs(Math.log(r / x)) < tolerance)
}

/** Beat periods of the stretches between tempo changes, longest first. */
function tempoRuns(beats: Float64Array): { period: number; seconds: number }[] {
  const gaps = Array.from(beats.subarray(1), (t, i) => t - beats[i])
  const local = gaps.map((_, i) => median(gaps.slice(Math.max(0, i - 3), i + 4)))
  const runs: { period: number; seconds: number }[] = []
  for (let i = 0; i < gaps.length;) {
    let j = i + 1
    while (j < gaps.length && Math.abs(local[j] / local[j - 1] - 1) < 0.06) j++
    runs.push({ period: median(gaps.slice(i, j)), seconds: beats[j] - beats[i] })
    i = j
  }
  return runs.sort((a, b) => b.seconds - a.seconds)
}

const median = (x: number[]) => {
  const s = [...x].sort((a, b) => a - b)
  return s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2
}

export function decodeGrid(logits: BeatLogits): RawGrid | null {
  const beatPeaks = peaks(logits.beat).map((f) => f / MEL_FPS)
  const barPeaks = peaks(logits.downbeat).map((f) => f / MEL_FPS)
  if (beatPeaks.length < 8) return null
  let periods = hypotheses(beatPeaks, barPeaks)
  if (periods.length === 0) return null

  // Evidence at the decoding resolution. The network answers with narrow peaks: a beat 10 ms off must still find them.
  const up = FPS / MEL_FPS
  const n = (logits.beat.length - 1) * up + 1
  const heard = audibility(logits.beat)
  const beat = upsample(logits.beat, heard, n, up, BEAT_CLIP)
  const bar = upsample(logits.downbeat, heard, n, up, BAR_CLIP)

  let best: RawGrid | null = null
  for (let pass = 0; pass < 4; pass++) {
    const four = decode(beat, bar, periods, 4)
    const three = decode(beat, bar, periods, 3)
    best = three.score > four.score + (WALTZ_MARGIN * three.beats.length) / 3 ? three : four
    // A stretch at exactly 2:1, 3:2 or 4:3 of the main tempo is the same pulse counted differently: take that count away
    // and decode again. A band that really changes tempo does not land on those ratios to the second decimal.
    const [main, ...others] = tempoRuns(best.beats)
    const wrong = others.filter((r) => r.seconds > 3 && isTrackerRatio(r.period, main.period, 0.035))
    if (wrong.length === 0) break
    const kept = periods.filter((p) => !wrong.some((r) => Math.abs(Math.log(p / r.period)) < 0.12))
    if (kept.length === periods.length || kept.length === 0) break
    periods = kept
  }
  return best
}

/** Per frame, 0..1: whether the network hears any beat within a second. Scales the evidence, for and against. */
function audibility(beat: Float32Array): Float32Array {
  const n = beat.length
  const out = new Float32Array(n)
  const reach = MEL_FPS
  for (let block = 0; block < n; block += 10) {
    let top = -Infinity
    for (let i = Math.max(0, block - reach); i < Math.min(n, block + 10 + reach); i++) if (beat[i] > top) top = beat[i]
    out.fill(Math.min(1, Math.max(0.04, (top + 2) / 3)), block, Math.min(n, block + 10))
  }
  return out
}

function upsample(x: Float32Array, weight: Float32Array, n: number, up: number, limit: number): Float32Array {
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const p = i / up
    const a = Math.floor(p)
    const b = Math.min(a + 1, x.length - 1)
    const f = p - a
    out[i] = clip(x[a], limit) * weight[a] * (1 - f) + clip(x[b], limit) * weight[b] * f
  }
  return out
}

function decode(beat: Float32Array, bar: Float32Array, periods: number[], perBar: 3 | 4): RawGrid & { score: number } {
  const n = beat.length
  const H = periods.length
  const S = H * perBar
  const score = new Float64Array(n * S)
  // Back pointer: previous frame * S + previous state, -1 = the song starts here.
  const from = new Int32Array(n * S).fill(-1)
  const p = periods.map((s) => s * FPS)
  const lo = p.map((x) => Math.max(1, Math.round(x * (1 - STRETCH))))
  const hi = p.map((x) => Math.round(x * (1 + STRETCH)))
  const cost = p.map((x, h) => Float64Array.from({ length: hi[h] - lo[h] + 1 }, (_, i) => TIGHTNESS * Math.log((lo[h] + i) / x) ** 2))
  const canSwitch = periods.map((a) => periods.map((b) => a !== b && !isTrackerRatio(a, b, 0.05)))

  // best[h * perBar + pos] at every frame of the best way to have placed a beat on that frame
  for (let t = 0; t < n; t++) {
    for (let h = 0; h < H; h++) {
      for (let pos = 0; pos < perBar; pos++) {
        const s = h * perBar + pos
        const prevPos = pos === 0 ? perBar - 1 : pos - 1
        let best = 0
        let arg = -1
        for (let d = lo[h]; d <= hi[h] && d <= t; d++) {
          const row = (t - d) * S
          const c = cost[h][d - lo[h]]
          const straight = score[row + h * perBar + prevPos] - c
          if (straight > best) {
            best = straight
            arg = row + h * perBar + prevPos
          }
          // The bar restarts early (any position back to the 1) or lasts one beat more (the last position again).
          if (pos === 0) {
            for (let q = 0; q < perBar - 1; q++) {
              const early = score[row + h * perBar + q] - c - SLIP
              if (early > best) {
                best = early
                arg = row + h * perBar + q
              }
            }
            for (let g = 0; g < H; g++) {
              if (!canSwitch[g][h]) continue
              const change = score[row + g * perBar + prevPos] - c - TEMPO_CHANGE
              if (change > best) {
                best = change
                arg = row + g * perBar + prevPos
              }
            }
          } else if (pos === perBar - 1) {
            const late = score[row + h * perBar + pos] - c - SLIP
            if (late > best) {
              best = late
              arg = row + h * perBar + pos
            }
          }
        }
        score[t * S + s] = best + beat[t] + (pos === 0 ? bar[t] : 0)
        from[t * S + s] = arg
      }
    }
  }

  let end = -1
  let top = -Infinity
  for (let i = Math.max(0, n - Math.max(...hi)) * S; i < n * S; i++) {
    if (score[i] > top) {
      top = score[i]
      end = i
    }
  }
  const frames: number[] = []
  const positions: number[] = []
  let support = 0
  for (let i = end; i >= 0; i = from[i]) {
    const t = Math.floor(i / S)
    frames.push(t)
    positions.push((i % S) % perBar)
    support += beat[t]
  }
  frames.reverse()
  positions.reverse()
  let slips = 0
  for (let i = 1; i < positions.length; i++) if (positions[i] !== (positions[i - 1] + 1) % perBar) slips++
  return {
    beats: Float64Array.from(frames, (f) => f / FPS),
    position: Uint8Array.from(positions),
    beatsPerBar: perBar,
    slips,
    support: support / Math.max(1, frames.length),
    score: top,
  }
}
