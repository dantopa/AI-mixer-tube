import { useSignalEffect } from '@preact/signals'
import { useEffect, useRef } from 'preact/hooks'
import type { Booth } from '../../app/booth.ts'
import { SAMPLE_RATE } from '../../core/audio.ts'
import type { Clip, Segment } from '../../core/engine/timeline.ts'
import type { Transition } from '../../core/mix/transition.ts'
import type { Ink } from '../inks.ts'
import { STYLE_NAMES } from '../words.ts'
import { CREAM, paintCut, paintHook, paintSong, write } from './paint.ts'

/** Bars shown on each side of the change. */
const AROUND = 5

/**
 * The whole change at once, one song on each bank: bright where it sounds, a shadow where the music is but the mixer does
 * not let it through. Either song can be slid under the other; it snaps to bars.
 */
export function Zip({
  booth,
  index,
  inks,
  onSlide,
}: {
  booth: Booth
  index: number
  inks: [Ink, Ink]
  onSlide: (song: 0 | 1, bars: number) => void
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const slide = useRef<{ song: 0 | 1; x: number; by: number; pointer: number } | null>(null)
  const latest = useRef({ index, inks, onSlide })
  latest.current = { index, inks, onSlide }
  const draw = useRef(() => {})

  useEffect(() => {
    const c = ref.current!
    const g = c.getContext('2d')!
    let w = 0
    let h = 0
    let frame = 0
    const view = () => {
      const { index } = latest.current
      const set = booth.set.peek()
      const t = booth.plan.peek()?.transitions[index]
      const clock = set?.clocks[index]
      if (!set || !t || !clock || w === 0) return null
      const { enters, alone } = set.spans[index + 1]
      const bar = t.perBar * clock.beatFrames(0)
      const from = enters - AROUND * bar
      const to = Math.max(alone, enters) + AROUND * bar
      const perFrame = w / (to - from)
      return { set, t, clock, from, to, perFrame, bar: bar * perFrame }
    }
    const paint = () => {
      frame = 0
      g.clearRect(0, 0, w, h)
      const v = view()
      if (v) {
        const { set, t, clock, from, to, perFrame } = v
        const middle = h / 2
        const half = h / 2 - 22
        const x = (f: number) => (f - from) * perFrame
        for (const k of [0, 1] as const) {
          const clip = set.timeline.clips[latest.current.index + k]
          const analysis = booth.playsWith(clip.track)
          const wave = booth.waveOf(clip.track)
          if (!analysis || !wave) continue
          const by = slide.current?.song === k ? slide.current.by : 0
          const brush = {
            from: from - by / perFrame,
            to: to - by / perFrame,
            x: (f: number) => x(f) + by,
            perSecond: perFrame * SAMPLE_RATE,
            middle,
            half,
            bank: () => k,
          }
          g.globalAlpha = 0.24
          paintSong(g, wholeSong(clip, brush.from, brush.to), analysis, wave, latest.current.inks[k], { ...brush, dry: true })
          g.globalAlpha = 1
          paintSong(g, clip, analysis, wave, latest.current.inks[k], brush)
        }
        bars(g, t, clock.frame.bind(clock), x, middle, w)
        const cut = x(t.beats > 0 ? clock.frame(t.swap) : set.spans[latest.current.index + 1].enters)
        paintCut(g, cut, middle, half)
        paintHook(g, cut, 11, false)
        write(g, STYLE_NAMES[t.style], cut + 11, 11, { colour: CREAM, size: 13, weight: 600 })
        const at = x(booth.heard())
        if (at > 0 && at < w) {
          g.fillStyle = CREAM
          g.fillRect(at - 1.5, middle - half - 4, 3, 2 * half + 8)
        }
      }
      if (booth.playing.peek()) ask()
    }
    const ask = () => {
      if (!frame) frame = requestAnimationFrame(paint)
    }
    draw.current = ask
    const size = new ResizeObserver(() => {
      const ratio = Math.min(2.5, devicePixelRatio || 1)
      w = c.clientWidth
      h = c.clientHeight
      c.width = Math.round(w * ratio)
      c.height = Math.round(h * ratio)
      g.setTransform(ratio, 0, 0, ratio, 0, 0)
      ask()
    })
    size.observe(c)

    const down = (e: PointerEvent) => {
      if (slide.current || e.button !== 0) return
      const song = e.offsetY < h / 2 ? 0 : 1
      c.setPointerCapture(e.pointerId)
      slide.current = { song, x: e.clientX, by: 0, pointer: e.pointerId }
      c.dataset.sliding = String(song)
    }
    const move = (e: PointerEvent) => {
      if (slide.current?.pointer !== e.pointerId) return
      slide.current.by = e.clientX - slide.current.x
      ask()
    }
    const up = (e: PointerEvent) => {
      const s = slide.current
      if (s?.pointer !== e.pointerId) return
      const bars = Math.round(s.by / (view()?.bar ?? Infinity))
      slide.current = null
      delete c.dataset.sliding
      // What is pulled to the right is heard later: that song is taken from earlier on.
      if (bars !== 0 && e.type === 'pointerup') latest.current.onSlide(s.song, -bars)
      ask()
    }
    c.addEventListener('pointerdown', down)
    c.addEventListener('pointermove', move)
    c.addEventListener('pointerup', up)
    c.addEventListener('pointercancel', up)
    return () => {
      size.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [])

  useSignalEffect(() => {
    void booth.set.value
    void booth.playing.value
    void booth.now.value
    draw.current()
  })

  return <canvas ref={ref} class="zip" aria-hidden="true" />
}

/** Ticks on the bars the two songs share, stronger at the ends of the mix. */
function bars(
  g: CanvasRenderingContext2D,
  t: Transition,
  frame: (beat: number) => number,
  x: (f: number) => number,
  middle: number,
  w: number,
): void {
  g.fillStyle = CREAM
  g.beginPath()
  for (let b = -t.perBar * AROUND; b <= t.beats + t.perBar * AROUND; b += t.perBar) {
    const px = x(frame(b))
    if (px < 0 || px > w) continue
    const r = b === 0 || b === t.beats ? 3.4 : 1.7
    g.moveTo(px + r, middle)
    g.arc(px, middle, r, 0, 2 * Math.PI)
  }
  g.fill()
}

/** The same song going on, at its own speed, before it comes in and after it is gone. */
function wholeSong(clip: Clip, from: number, to: number): Clip {
  const first = clip.segments[0]
  const last = clip.segments[clip.segments.length - 1]
  const end = last.at + last.length
  const segments: Segment[] = [...clip.segments]
  if (from < first.at) segments.unshift({ at: from, length: first.at - from, from: first.from - (first.at - from), span: first.at - from })
  if (to > end) segments.push({ at: end, length: to - end, from: last.from + last.span, span: to - end })
  return { ...clip, segments, start: Math.min(from, clip.start), end: Math.max(to, clip.end) }
}
