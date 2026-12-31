import type { Analysis } from '../../core/analysis/analyze.ts'
import { SAMPLE_RATE } from '../../core/audio.ts'
import { bandGains, type Clip } from '../../core/engine/timeline.ts'
import type { Ink } from '../inks.ts'
import { eachTooth, PER_BEAT, teethOf } from './teeth.ts'

export const CREAM = '#fcf4ea'
export const FONT = '"Archivo Variable", system-ui, sans-serif'

/** How much of the ribbon's half height each band can take. */
const SHARE = [0.5, 0.34, 0.16]
/** Quiet things thinner and loud things as they are: what makes the beat stand out. */
const SHAPE = Float32Array.from({ length: 256 }, (_, v) => (v / 255) ** 1.7)

export interface Brush {
  /** Set frames to paint. */
  from: number
  to: number
  /** Frame to pixel, and pixels per second. */
  x(frame: number): number
  perSecond: number
  /** The line both banks stand on, and how far they reach. */
  middle: number
  half: number
  /** Which bank a tooth stands on: 0 up, 1 down, 2 both. */
  bank(at: number): 0 | 1 | 2
  /** 0..1, thinner near the mouth. */
  squeeze?(px: number): number
  /** As it was recorded, whatever the mixer does with it. */
  dry?: boolean
  /** Every tooth, with what gets through of its bass and its middle. */
  tooth?(at: number, length: number, level: number): void
}

/** A song as teeth cut on its own beats: bass at the root, then the middle of the sound, the top at the tip. */
export function paintSong(g: CanvasRenderingContext2D, clip: Clip, analysis: Analysis, wave: Uint8Array, ink: Ink, brush: Brush): void {
  const { x, perSecond, middle, half, bank, squeeze, dry, tooth } = brush
  const teeth = teethOf(analysis, wave)
  const beat = (60 / analysis.grid.bpm) * perSecond
  let every = 1
  while (every < PER_BEAT && (beat * every) / PER_BEAT < 4.2) every *= 2
  const layers = [new Path2D(), new Path2D(), new Path2D()]
  eachTooth(clip, analysis, Math.max(brush.from, clip.start), Math.min(brush.to, clip.end), every, (at, length, index) => {
    let low = 0
    let mid = 0
    let high = 0
    // A song has a little music before its first beat and after its last.
    for (let k = Math.max(0, index * 3); k < (index + every) * 3 && k < teeth.length; k += 3) {
      const [l, m, h] = [SHAPE[teeth[k]], SHAPE[teeth[k + 1]], SHAPE[teeth[k + 2]]]
      if (every < 4) {
        low = Math.max(low, l)
        mid = Math.max(mid, m)
        high = Math.max(high, h)
      } else {
        // From afar, how full it is says more than how high it peaks: every beat of a cumbia peaks.
        low += (1.5 * l) / every
        mid += (1.5 * m) / every
        high += (1.5 * h) / every
      }
    }
    if (every >= 4) [low, mid, high] = [Math.min(1, low), Math.min(1, mid), Math.min(1, high)]
    const [gl, gm, gh] = dry ? [1, 1, 1] : bandGains(clip.knobs, at)
    tooth?.(at, length, low * gl * 0.7 + mid * gm * 0.3)
    const px = x(at)
    const thin = squeeze ? squeeze(px) : 1
    if (thin <= 0) return
    const root = low * gl * SHARE[0] * half * thin
    const body = root + mid * gm * SHARE[1] * half * thin
    const tip = Math.max(1.2 * thin, body + high * gh * SHARE[2] * half * thin)
    const width = Math.max(1.4, (length / SAMPLE_RATE) * perSecond * 0.7)
    const r = Math.min(width / 2, 4)
    const side = bank(at)
    const heights = [tip, body, root]
    for (let l = 0; l < 3; l++) {
      const y = heights[l]
      if (y < 0.4) continue
      const c = Math.min(r, y)
      if (side !== 1) layers[l].roundRect(px, middle - 1 - y, width, y, [c, c, 0, 0])
      if (side !== 0) layers[l].roundRect(px, middle + 1, width, y, [0, 0, c, c])
    }
  })
  g.fillStyle = ink.light
  g.fill(layers[0])
  g.fillStyle = ink.main
  g.fill(layers[1])
  g.fillStyle = ink.deep
  g.fill(layers[2])
}

/** The little fish hook that marks a change. */
export function paintHook(g: CanvasRenderingContext2D, x: number, y: number, down: boolean): void {
  g.save()
  g.translate(x, y)
  if (down) g.scale(1, -1)
  g.strokeStyle = CREAM
  g.lineWidth = 2
  g.lineCap = 'round'
  g.lineJoin = 'round'
  g.beginPath()
  g.moveTo(0, 8)
  g.lineTo(0, -1)
  g.arc(-4, -1, 4, 0, Math.PI, true)
  g.lineTo(-5.5, 1.5)
  g.stroke()
  g.restore()
}

/** A line across both banks where the songs change hands. */
export function paintCut(g: CanvasRenderingContext2D, x: number, middle: number, half: number): void {
  g.strokeStyle = CREAM
  g.lineWidth = 1.5
  g.setLineDash([3, 4])
  g.beginPath()
  g.moveTo(x, middle - half)
  g.lineTo(x, middle + half)
  g.stroke()
  g.setLineDash([])
}

export function write(
  g: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  style: { colour: string; size: number; weight: number; condensed?: boolean; align?: CanvasTextAlign; most?: number },
): void {
  g.font = `${style.weight} ${style.size}px ${FONT}`
  if ('fontStretch' in g) (g as { fontStretch: string }).fontStretch = style.condensed ? 'condensed' : 'normal'
  g.textAlign = style.align ?? 'start'
  g.textBaseline = 'middle'
  g.fillStyle = style.colour
  g.fillText(text, x, y, style.most)
}
