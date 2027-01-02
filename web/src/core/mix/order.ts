import type { Analysis } from '../analysis/analyze.ts'
import type { Key } from '../analysis/tonality.ts'
import { MAX_BEND, plan, tempoGap } from './planner.ts'

/** Tempo gap a crowd does not notice, and the one where the songs can still be bent to meet. */
const EASY = 0.03
const LIMIT = 0.13

/**
 * What it costs to go from one song to the next, before looking at the music in detail: mostly the tempo, then the key,
 * then the punch. Going up is a little cheaper than going down: that is what a night does.
 */
export function stepCost(a: Analysis, b: Analysis): number {
  const gap = tempoGap(a.grid.bpm, b.grid.bpm)
  const tempo = gap <= EASY ? gap * 3 : gap <= LIMIT ? 0.09 + (gap - EASY) * 9 : 1.5 + gap * 2
  const slower = b.grid.bpm < a.grid.bpm * 0.985 && gap > 0.015 ? 0.06 : 0
  const punch = Math.min(0.15, Math.abs(a.loudness - b.loudness) * 0.01)
  return tempo + slower + 0.16 * keySteps(a.key, b.key) + punch
}

const tried = new WeakMap<Analysis, WeakMap<Analysis, number>>()

/** What is wrong with the best mix there is between two songs, 0 (nothing) to 2, tried on paper. Remembered. */
export function misfit(a: Analysis, b: Analysis): number {
  let known = tried.get(a)
  if (!known) tried.set(a, (known = new WeakMap()))
  let cost = known.get(b)
  if (cost === undefined) {
    const far = a.beatless || b.beatless || tempoGap(a.grid.bpm, b.grid.bpm) > MAX_BEND
    const lead = Math.min(30, a.duration / 4)
    cost = far ? 2 : Math.min(2, Math.max(0, 1 - plan({ out: a, in: b, enteredAt: 0, freeFrom: lead, stay: 120 }).score))
    known.set(b, cost)
  }
  return cost
}

/** Steps between two keys on the DJ's wheel, 0..6; relative major and minor count as one place, unsure keys as half a step. */
export function keySteps(a: Key | null, b: Key | null): number {
  if (!a || !b || a.confidence < 0.3 || b.confidence < 0.3) return 1.5
  const place = (k: Key) => (((k.minor ? k.tonic + 3 : k.tonic) % 12) * 7) % 12
  const d = Math.abs(place(a) - place(b))
  return Math.min(d, 12 - d) + (a.minor !== b.minor ? 0.25 : 0)
}

/**
 * The order of songs with the cheapest chain of steps. Exact up to [EXACT] songs; beyond that, built by insertion and then
 * improved by moving songs and flipping stretches until nothing helps. With [first], that song opens the set (it is
 * already playing).
 */
export function bestOrder(count: number, cost: (from: number, to: number) => number, first?: number): number[] {
  if (count <= 1) return Array.from({ length: count }, (_, i) => i)
  const c = Array.from({ length: count }, (_, i) => Float64Array.from({ length: count }, (_, j) => (i === j ? 0 : cost(i, j))))
  return count <= EXACT ? exact(c, first) : improved(c, first)
}

const EXACT = 11

function exact(c: Float64Array[], first?: number): number[] {
  const n = c.length
  const size = 1 << n
  const best = new Float64Array(size * n).fill(Infinity)
  const from = new Int8Array(size * n).fill(-1)
  for (let i = 0; i < n; i++) if (first === undefined || i === first) best[(1 << i) * n + i] = 0
  for (let mask = 1; mask < size; mask++) {
    for (let last = 0; last < n; last++) {
      const so = best[mask * n + last]
      if (so === Infinity) continue
      for (let next = 0; next < n; next++) {
        if (mask & (1 << next)) continue
        const m = mask | (1 << next)
        if (so + c[last][next] < best[m * n + next]) {
          best[m * n + next] = so + c[last][next]
          from[m * n + next] = last
        }
      }
    }
  }
  let mask = size - 1
  let last = 0
  for (let i = 1; i < n; i++) if (best[mask * n + i] < best[mask * n + last]) last = i
  const order: number[] = []
  while (last >= 0) {
    order.push(last)
    const before = from[mask * n + last]
    mask ^= 1 << last
    last = before
  }
  return order.reverse()
}

function improved(c: Float64Array[], first?: number): number[] {
  const n = c.length
  const length = (o: number[]) => {
    let s = 0
    for (let i = 1; i < o.length; i++) s += c[o[i - 1]][o[i]]
    return s
  }
  const lock = first === undefined ? 0 : 1
  let best: number[] = []
  let bestLength = Infinity
  // A few starts: insertion depends on who goes first.
  const starts = first !== undefined ? [first] : Array.from({ length: Math.min(n, 6) }, (_, i) => Math.floor((i * n) / Math.min(n, 6)))
  for (const s of starts) {
    let order = [s]
    const rest = new Set(Array.from({ length: n }, (_, i) => i).filter((i) => i !== s))
    while (rest.size > 0) {
      let pick = -1
      let at = 0
      let cheapest = Infinity
      for (const x of rest) {
        for (let p = lock; p <= order.length; p++) {
          const before = order[p - 1]
          const after = order[p]
          const extra =
            (before !== undefined ? c[before][x] : 0) +
            (after !== undefined ? c[x][after] : 0) -
            (before !== undefined && after !== undefined ? c[before][after] : 0)
          if (extra < cheapest) {
            cheapest = extra
            pick = x
            at = p
          }
        }
      }
      order.splice(at, 0, pick)
      rest.delete(pick)
    }
    let now = length(order)
    for (let again = true; again;) {
      again = false
      for (let i = lock; i < n; i++) {
        for (let len = 1; len <= 3 && i + len <= n; len++) {
          const without = [...order.slice(0, i), ...order.slice(i + len)]
          const block = order.slice(i, i + len)
          for (let p = lock; p <= without.length; p++) {
            const moved = [...without.slice(0, p), ...block, ...without.slice(p)]
            const l = length(moved)
            if (l < now - 1e-9) {
              order = moved
              now = l
              again = true
            }
          }
        }
        for (let j = i + 1; j < n; j++) {
          const flipped = [...order.slice(0, i), ...order.slice(i, j + 1).reverse(), ...order.slice(j + 1)]
          const l = length(flipped)
          if (l < now - 1e-9) {
            order = flipped
            now = l
            again = true
          }
        }
      }
    }
    if (now < bestLength) {
      best = order
      bestLength = now
    }
  }
  return best
}
