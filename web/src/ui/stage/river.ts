import { hasPulse, type Analysis } from '../../core/analysis/analyze.ts'
import { SAMPLE_RATE } from '../../core/audio.ts'
import { sourceTime } from '../../core/mix/director.ts'
import { beatAt, type CompiledSet } from '../../core/mix/set.ts'
import type { Transition } from '../../core/mix/transition.ts'
import type { Ink } from '../inks.ts'
import { STYLE_NAMES } from '../words.ts'
import type { Fish } from './fish.ts'
import { CREAM, paintCut, paintHook, paintSong, write } from './paint.ts'
import { eachTooth, PER_BEAT } from './teeth.ts'

export interface RiverSong {
  title: string
  ink: Ink
  analysis: Analysis
  wave: Uint8Array | null
}

export interface RiverScene {
  set: CompiledSet
  songs: RiverSong[]
  transitions: Transition[]
}

/**
 * The river: the set flows from right to left and the fish eats it. A song alone is a ribbon as thick as it is loud; in a
 * mix each song keeps one bank, and since both are cut on the beat, their teeth mesh.
 */
export class River {
  private readonly fish: Fish
  /** Levels at the needle for the two banks, 0..1: what the whiskers feel. */
  private readonly level = [0, 0]

  constructor(fish: Fish) {
    this.fish = fish
  }

  draw(g: CanvasRenderingContext2D, w: number, h: number, scene: RiverScene | null, now: number, dt: number, still: boolean): void {
    g.clearRect(0, 0, w, h)
    const needle = Math.min(340, Math.max(126, w * 0.34))
    const labels = 22
    const middle = Math.round(h * 0.53)
    const half = Math.min(middle - labels, h - middle - labels)
    const perSecond = Math.min(86, Math.max(36, w * 0.095))
    this.level[0] = this.level[1] = 0
    let phase = 0
    let bass = 0

    if (scene && scene.songs.length > 0) {
      const { set, songs } = scene
      const first = now - (needle / perSecond) * SAMPLE_RATE
      const last = now + ((w - needle) / perSecond) * SAMPLE_RATE
      const x = (frame: number) => needle + ((frame - now) / SAMPLE_RATE) * perSecond
      for (let i = 0; i < songs.length; i++) {
        const clip = set.timeline.clips[i]
        if (!clip || clip.end <= first || clip.start >= last) continue
        this.ribbon(g, scene, i, first, last, now, x, needle, middle, half, perSecond)
      }
      this.beats(g, scene, first, last, x, middle, needle)
      this.signs(g, scene, first, last, x, middle, half, w, needle)

      // Where in the beat the song that leads is: the fish nods to it.
      let lead = 0
      for (let i = 0; i < songs.length; i++) if (set.spans[i]?.alone <= now) lead = i
      const a = songs[lead].analysis
      if (hasPulse(a) && now < set.timeline.length) {
        const beat = beatAt(a, sourceTime(set, lead, now))
        phase = beat - Math.floor(beat)
        bass = Math.max(this.level[0], this.level[1])
      }
    } else {
      this.calm(g, w, middle, half, needle, still ? 0 : performance.now() / 1000)
    }
    this.fish.draw(g, { needle, middle, half, w, phase, bass, levels: this.level, dt, still })
  }

  /** One song: both banks while it is alone, its own while it is being mixed. */
  private ribbon(
    g: CanvasRenderingContext2D,
    scene: RiverScene,
    i: number,
    from: number,
    to: number,
    now: number,
    x: (f: number) => number,
    needle: number,
    middle: number,
    half: number,
    perSecond: number,
  ): void {
    const { set, songs } = scene
    const { analysis, wave, ink } = songs[i]
    if (!wave || wave.length === 0) return
    const own = set.spans[i]
    const next = set.spans[i + 1]
    const bank = (i % 2) as 0 | 1
    const alone = (at: number) => at >= own.alone && (!next || at < next.enters)
    paintSong(g, set.timeline.clips[i], analysis, wave, ink, {
      from,
      to,
      x,
      perSecond,
      middle,
      half,
      bank: (at) => (alone(at) ? 2 : bank),
      // What has been heard is sucked into the mouth.
      squeeze: (px) => {
        const p = px < needle ? Math.max(0, 1 - (needle - px) / 46) : 1
        return p * p * (3 - 2 * p)
      },
      tooth: (at, length, level) => {
        if (at > now || at + length <= now) return
        if (alone(at)) this.level[0] = this.level[1] = level
        else this.level[bank] = level
      },
    })
  }

  /** A dot on the 1 of every bar, a bigger one where a 16-bar block starts. */
  private beats(
    g: CanvasRenderingContext2D,
    scene: RiverScene,
    first: number,
    last: number,
    x: (f: number) => number,
    middle: number,
    needle: number,
  ): void {
    const { set, songs } = scene
    g.fillStyle = CREAM
    g.beginPath()
    for (let i = 0; i < songs.length; i++) {
      const a = songs[i].analysis
      if (!hasPulse(a)) continue
      const from = Math.max(first, set.spans[i].alone)
      const to = Math.min(last, set.spans[i + 1]?.alone ?? set.spans[i].ends)
      if (from >= to) continue
      eachTooth(set.timeline.clips[i], a, from, to, PER_BEAT, (at, _, index) => {
        const beat = index / PER_BEAT
        const px = x(at)
        if (a.grid.position[beat] !== 0 || px < needle) return
        const bar = a.bars.beat.indexOf(beat)
        const r = bar >= 0 && a.phrases.position[bar] === 0 ? 3.4 : 1.7
        g.moveTo(px + r, middle)
        g.arc(px, middle, r, 0, 2 * Math.PI)
      })
    }
    g.fill()
  }

  /** What is coming, written on the water: the next song's name where it comes in, the trick where the hands change. */
  private signs(
    g: CanvasRenderingContext2D,
    scene: RiverScene,
    first: number,
    last: number,
    x: (f: number) => number,
    middle: number,
    half: number,
    w: number,
    needle: number,
  ): void {
    const { set, songs, transitions } = scene
    for (let i = 0; i < transitions.length; i++) {
      const enters = set.spans[i + 1].enters
      const t = transitions[i]
      const swap = t.beats > 0 ? set.clocks[i].frame(t.swap) : enters
      if (swap < first || enters > last) continue
      const { ink, title } = songs[i + 1]
      const up = (i + 1) % 2 === 0
      const below = middle + half + 12
      const above = middle - half - 11
      // The name goes under with its song.
      g.globalAlpha = Math.min(1, Math.max(0, 1 + (x(enters) - needle) / 70))
      write(g, title.toUpperCase(), x(enters), up ? above : below, {
        colour: ink.main,
        size: 14,
        weight: 800,
        condensed: true,
        most: Math.max(60, w * 0.6),
      })
      g.globalAlpha = 1
      const cut = x(swap)
      paintCut(g, cut, middle, half)
      paintHook(g, cut, up ? below : above, up)
      write(g, STYLE_NAMES[t.style], cut + 12, up ? below : above, { colour: CREAM, size: 13, weight: 600 })
    }
  }

  /** Nothing to play yet: still water. */
  private calm(g: CanvasRenderingContext2D, w: number, middle: number, half: number, needle: number, time: number): void {
    g.lineWidth = 1.5
    for (let line = -2; line <= 2; line++) {
      g.strokeStyle = `rgb(120 146 184 / ${0.5 - Math.abs(line) * 0.17})`
      g.beginPath()
      for (let px = needle; px <= w + 8; px += 8) {
        const y =
          middle +
          line * half * 0.3 +
          Math.sin(px * 0.021 + time * (0.7 + line * 0.13) + line) * (4 - Math.abs(line)) * Math.min(1, (px - needle) / 60)
        if (px === needle) g.moveTo(px, y)
        else g.lineTo(px, y)
      }
      g.stroke()
    }
  }
}
