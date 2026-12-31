import { TIMBRE, type Bars } from './bars.ts'

/**
 * Where the phrases start. Dance music is written in blocks of 8 and 16 bars, and a mix that crosses a phrase line in the
 * middle sounds wrong even when every beat matches. Counting from the first bar breaks on the first pickup or odd intro,
 * so the lines are found from what changes at them: the bass coming back after a fill, a crash, the bars after the line
 * sounding unlike the bars before, a section that had already been played starting again.
 *
 * Per bar that gives a score; the most likely way to lay 16-bar blocks over the song follows from it. A block may be cut
 * short at 8 bars (cheap), at 4 or 12 (dear) or anywhere (very dear), so one odd spot does not shift the rest.
 */
export interface Phrases {
  /** Position of every bar in its 16-bar block, 0 = the block's first bar; multiples of 8 are phrase lines. */
  position: Uint8Array
  /** How much changes at each bar's start, standard deviations over the song. */
  change: Float32Array
  /** How sure the 8-bar lines are, in standard deviations over the same song with its bars shuffled. 3 and up is solid. */
  certainty: number
  /** Same, for telling the 16-bar line from its half. */
  blockCertainty: number
}

export const BLOCK = 16
const WEIGHT = Float64Array.from({ length: BLOCK }, (_, i) => (i === 0 ? 1 : i === 8 ? 0.6 : i % 4 === 0 ? 0.25 : 0))
const cutCost = (after: number) => (after === 8 ? 2 : after === 4 || after === 12 ? 4 : 8)

export function findPhrases(bars: Bars): Phrases {
  const n = bars.count
  if (n < 12)
    return {
      position: Uint8Array.from({ length: n }, (_, i) => i % BLOCK),
      change: new Float32Array(n),
      certainty: 0,
      blockCertainty: 0,
    }
  const rows = features(bars)
  const change = evidence(rows)
  const position = layBlocks(change)
  // The best of many lattices always beats its own shifts by something, on noise too. What counts is how much more it beats
  // them by than the same bars do in random order.
  const [phrase, block] = lead(change, position)
  const nullPhrase: number[] = []
  const nullBlock: number[] = []
  let seed = 16
  const random = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff
  for (let run = 0; run < 24; run++) {
    const order = Array.from({ length: n }, (_, i) => i)
    for (let i = n - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1))
      ;[order[i], order[j]] = [order[j], order[i]]
    }
    const e = evidence(shuffled(rows, order))
    const [p, b] = lead(e, layBlocks(e))
    nullPhrase.push(p)
    nullBlock.push(b)
  }
  return {
    position,
    change: Float32Array.from(change),
    certainty: (phrase - mean(nullPhrase)) / deviation(nullPhrase),
    blockCertainty: (block - mean(nullBlock)) / deviation(nullBlock),
  }
}

// ---- per-bar evidence -------------------------------------------------------------------------------------------------

interface Rows {
  loud: Float64Array
  low: Float64Array
  high: Float64Array
  lowStep: Float64Array
  highStep: Float64Array
  /** One vector per bar, every dimension with zero mean and unit deviation over the song. */
  notes: Float64Array[]
  colour: Float64Array[]
}

function features(b: Bars): Rows {
  const n = b.count
  const vectors = (x: Float32Array, dim: number) => {
    const out = Array.from({ length: n }, (_, i) => Float64Array.from(x.subarray(i * dim, (i + 1) * dim)))
    for (let d = 0; d < dim; d++) {
      const col = out.map((v) => v[d])
      const m = mean(col)
      const s = deviation(col)
      for (const v of out) v[d] = (v[d] - m) / s
    }
    return out
  }
  return {
    loud: Float64Array.from({ length: n }, (_, i) => Math.max(b.low[i], b.mid[i], b.high[i])),
    low: Float64Array.from(b.low),
    high: Float64Array.from(b.high),
    lowStep: Float64Array.from(b.lowStep),
    highStep: Float64Array.from(b.highStep),
    notes: vectors(b.chroma, 12),
    colour: vectors(b.timbre, TIMBRE),
  }
}

function shuffled(r: Rows, order: number[]): Rows {
  const pick = (x: Float64Array) => Float64Array.from(order, (i) => x[i])
  return {
    loud: pick(r.loud),
    low: pick(r.low),
    high: pick(r.high),
    lowStep: pick(r.lowStep),
    highStep: pick(r.highStep),
    notes: order.map((i) => r.notes[i]),
    colour: order.map((i) => r.colour[i]),
  }
}

const SPANS: [number, number][] = [
  [1, 0.5],
  [2, 1],
  [4, 1],
  [8, 0.7],
]

function evidence(r: Rows): Float64Array {
  const n = r.loud.length
  const sd = {
    loud: deviation(r.loud),
    low: deviation(r.low),
    high: deviation(r.high),
    lowStep: deviation(r.lowStep),
    highStep: deviation(r.highStep),
  }
  const again = zscore(repetition(r))
  const total = SPANS.reduce((a, [, w]) => a + w, 0)
  const raw = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    let sum = 0
    let weight = 0
    for (const [span, w] of SPANS) {
      if (i - span < 0 || i + span > n) continue
      const jump = (x: Float64Array) => Math.abs(average(x, i, i + span) - average(x, i - span, i))
      sum +=
        w *
        (jump(r.loud) / sd.loud +
          jump(r.low) / sd.low +
          0.7 * (jump(r.high) / sd.high) +
          0.8 * distance(r.notes, i, span) +
          0.8 * distance(r.colour, i, span))
      weight += w
    }
    let v = weight > 0 ? (sum * total) / weight : 0
    // The line is where the bass comes back, not where it leaves: a fill changes the level at both of its edges.
    const step = r.lowStep[i] / sd.lowStep
    v += step > 0 ? step : 0.2 * -step
    v += 0.5 * Math.max(0, r.highStep[i] / sd.highStep)
    v += 5 * Math.max(0, again[i])
    if (i >= 2) v += Math.max(0, Math.min(r.low[i - 2], r.low[i]) - r.low[i - 1]) / sd.low
    if (i >= 1 && i + 1 < n) v -= Math.max(0, Math.min(r.low[i - 1], r.low[i + 1]) - r.low[i]) / sd.low
    raw[i] = v
  }
  // The spans smear a change over the bars next to it: keep the bar that stands out from its neighbours.
  const sharp = raw.map((v, i) => v - 0.5 * Math.max(raw[i - 1] ?? 0, raw[i + 1] ?? 0))
  return zscore(sharp).map((v) => Math.min(4, Math.max(-2, v)))
}

/**
 * How much the pattern of repetition changes at each bar: bars that suddenly resemble the ones a verse and a chorus ago
 * mean a section has started again. Loudness and bass hardly move in a cumbia; what repeats is the melody.
 */
function repetition(r: Rows): Float64Array {
  const n = r.notes.length
  const window = 4
  const out = new Float64Array(n)
  const unit = r.notes.map((v, i) => {
    const x = Float64Array.from([...v, ...r.colour[i]])
    const norm = Math.hypot(...x) || 1
    return x.map((q) => q / norm)
  })
  const like = (i: number, j: number) => {
    if (j < 0) return 0
    let d = 0
    for (let k = 0; k < unit[i].length; k++) d += unit[i][k] * unit[j][k]
    return d
  }
  for (let lag = 4; lag <= Math.min(64, n - 1); lag++) {
    const s = Float64Array.from({ length: n }, (_, i) => like(i, i - lag))
    for (let i = window; i + window <= n; i++) {
      let after = 0
      let before = 0
      for (let k = 0; k < window; k++) {
        after += s[i + k]
        before += s[i - 1 - k]
      }
      out[i] = Math.max(out[i], Math.abs(after - before) / window)
    }
  }
  return out
}

function distance(v: Float64Array[], i: number, span: number): number {
  const dim = v[0].length
  let sum = 0
  for (let d = 0; d < dim; d++) {
    let diff = 0
    for (let k = 0; k < span; k++) diff += v[i + k][d] - v[i - 1 - k][d]
    sum += (diff / span) ** 2
  }
  return Math.sqrt(sum / dim)
}

// ---- the lattice ------------------------------------------------------------------------------------------------------

function layBlocks(change: Float64Array): Uint8Array {
  const n = change.length
  const best = Array.from({ length: n }, () => new Float64Array(BLOCK).fill(-Infinity))
  const from = Array.from({ length: n }, () => new Uint8Array(BLOCK))
  for (let q = 0; q < BLOCK; q++) best[0][q] = WEIGHT[q] * change[0]
  for (let i = 1; i < n; i++) {
    for (let q = 0; q < BLOCK; q++) {
      const straight = (q + BLOCK - 1) % BLOCK
      let top = best[i - 1][straight]
      let arg = straight
      if (q === 0) {
        for (let p = 0; p < BLOCK - 1; p++) {
          const v = best[i - 1][p] - cutCost(p + 1)
          if (v > top) {
            top = v
            arg = p
          }
        }
      }
      best[i][q] = top + WEIGHT[q] * change[i]
      from[i][q] = arg
    }
  }
  const position = new Uint8Array(n)
  position[n - 1] = best[n - 1].indexOf(Math.max(...best[n - 1]))
  for (let i = n - 1; i > 0; i--) position[i - 1] = from[i][position[i]]
  return position
}

/** How much more evidence the lattice collects than its closest rival shift: [any other phase of 8, the half block]. */
function lead(change: Float64Array, position: Uint8Array): [number, number] {
  const over = (d: number) => {
    let diff = 0
    let norm = 0
    for (let i = 0; i < change.length; i++) {
      const w = WEIGHT[position[i]] - WEIGHT[(position[i] + d) % BLOCK]
      diff += w * change[i]
      norm += w * w
    }
    return norm > 0 ? diff / Math.sqrt(norm) : 0
  }
  let worst = Infinity
  for (let d = 1; d < BLOCK; d++) if (d !== BLOCK / 2) worst = Math.min(worst, over(d))
  return [worst, over(BLOCK / 2)]
}

// ---- small sums -------------------------------------------------------------------------------------------------------

const mean = (x: ArrayLike<number>) => {
  let s = 0
  for (let i = 0; i < x.length; i++) s += x[i]
  return s / Math.max(1, x.length)
}

const deviation = (x: ArrayLike<number>) => {
  const m = mean(x)
  let s = 0
  for (let i = 0; i < x.length; i++) s += (x[i] - m) ** 2
  return Math.max(1e-3, Math.sqrt(s / Math.max(1, x.length)))
}

const zscore = (x: Float64Array) => {
  const m = mean(x)
  const s = deviation(x)
  return x.map((v) => (v - m) / s)
}

const average = (x: Float64Array, from: number, to: number) => {
  let s = 0
  for (let i = from; i < to; i++) s += x[i]
  return s / (to - from)
}
