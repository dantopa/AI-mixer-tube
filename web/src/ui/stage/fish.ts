import headUrl from '../brand/head.svg'
import jawUrl from '../brand/jaw.svg'
import { Whisker } from './whisker.ts'

/** The artwork's own coordinates (the frame both drawings share) and the places that matter in it. */
const ART = { x: 74, y: 44, width: 264, height: 216 }
const SNOUT = { x: 330, y: 206 }
const LIP = { x: 316, y: 200 }
const CHIN = { x: 296, y: 230 }
const JAW = { x: 192, y: 230 }

export interface FishPose {
  /** Where the music is being heard: x of the needle, and the middle and half height of the ribbon. */
  needle: number
  middle: number
  half: number
  w: number
  /** 0..1 within the beat, and how hard the bass is hitting. */
  phase: number
  bass: number
  levels: readonly number[]
  dt: number
  /** The person asked for less movement, or there is no music. */
  still: boolean
}

const CREAM = '#fcf4ea'
const INK = '#06060d'

/** The bagre. It nods to the beat, bites on it, and feels one song with each whisker: they are the needle. */
export class Fish {
  private readonly head = picture(headUrl)
  private readonly jaw = picture(jawUrl)
  private readonly whiskers = [new Whisker(), new Whisker()]
  private nod = 0

  draw(g: CanvasRenderingContext2D, pose: FishPose): void {
    const { needle, middle, half, w, phase, bass, levels, dt, still } = pose
    // It has to fit above the water too: a phone on its side leaves little sky.
    const width = Math.min(300, Math.max(112, w * 0.29), middle * 1.55)
    const s = width / ART.width
    // Down on the beat and back up through it.
    const target = still ? 0 : bass * Math.exp(-4.5 * phase)
    this.nod += (target - this.nod) * Math.min(1, dt * 28)
    const bite = still ? 0 : bass * Math.max(0, (phase - 0.55) / 0.45) ** 1.5

    g.save()
    g.translate(needle - 24 * Math.max(1, s * 1.4), middle)
    g.rotate(this.nod * 0.07)
    g.scale(s, s)
    g.translate(-SNOUT.x, -SNOUT.y + this.nod * 9)
    g.drawImage(this.head, ART.x, ART.y, ART.width, ART.height)
    g.save()
    g.translate(JAW.x, JAW.y)
    g.rotate(bite * 0.17)
    g.translate(-JAW.x, -JAW.y)
    g.drawImage(this.jaw, ART.x, ART.y, ART.width, ART.height)
    g.restore()
    const m = g.getTransform()
    g.restore()

    const ratio = g.getTransform().a
    const onCanvas = (p: { x: number; y: number }) => ({
      x: (m.a * p.x + m.c * p.y + m.e) / ratio,
      y: (m.b * p.x + m.d * p.y + m.f) / ratio,
    })
    for (const [k, root] of [LIP, CHIN].entries()) {
      const whisker = this.whiskers[k]
      if (still) whisker.rest()
      else whisker.feel(levels[k], dt)
      const from = onCanvas(root)
      const up = k === 0 ? -1 : 1
      this.strand(
        g,
        whisker,
        from,
        { x: needle + 5, y: middle + up * half * 0.18 },
        { x: needle - 3, y: middle + up * half * 0.6 },
        { x: needle + 2, y: middle + up * half * 1.02 },
        Math.max(4.6, 11 * s),
      )
    }
  }

  /** A whisker along its curve, thick at the lip and thin at the tip, outlined so that it reads over any colour. */
  private strand(g: CanvasRenderingContext2D, whisker: Whisker, a: P, b: P, c: P, d: P, thick: number): void {
    const n = 22
    const points: P[] = []
    for (let i = 0; i <= n; i++) {
      const t = i / n
      const u = 1 - t
      const x = u * u * u * a.x + 3 * u * u * t * b.x + 3 * u * t * t * c.x + t * t * t * d.x
      const y = u * u * u * a.y + 3 * u * u * t * b.y + 3 * u * t * t * c.y + t * t * t * d.y
      points.push({ x: x + whisker.bend(t) * Math.min(1, t * 2.2), y })
    }
    g.lineCap = 'round'
    for (const [colour, extra] of [
      [INK, 4],
      [CREAM, 0],
    ] as const) {
      g.strokeStyle = colour
      for (let i = 0; i < n; i++) {
        g.lineWidth = thick * (1 - (0.72 * (i + 0.5)) / n) + extra
        g.beginPath()
        g.moveTo(points[i].x, points[i].y)
        g.lineTo(points[i + 1].x, points[i + 1].y)
        g.stroke()
      }
    }
  }
}

interface P {
  x: number
  y: number
}

/** Vector art drawn once at a size that is enough for any screen, so that no frame has to parse it. */
function picture(url: string): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = ART.width * 2.6
  canvas.height = ART.height * 2.6
  const image = new Image()
  image.onload = () => canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height)
  image.width = canvas.width
  image.height = canvas.height
  image.src = url
  return canvas
}
