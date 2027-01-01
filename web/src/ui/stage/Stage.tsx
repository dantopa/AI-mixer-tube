import { useComputed, useSignalEffect } from '@preact/signals'
import { useEffect, useRef } from 'preact/hooks'
import type { Booth } from '../../app/booth.ts'
import { Needle } from '../../app/needle.ts'
import { SAMPLE_RATE } from '../../core/audio.ts'
import { inksOf } from '../inks.ts'
import { clock, doing, keyInWords, plainTitle } from '../words.ts'
import { Fish } from './fish.ts'
import { River, type RiverScene } from './river.ts'

/** The poster and the river: what is playing, and what is about to. */
export function Stage({ booth }: { booth: Booth }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const scene = useComputed<RiverScene | null>(() => {
    const plan = booth.plan.value
    const set = booth.set.value
    if (!plan || !set || plan.songs.length === 0) return null
    const inks = inksOf(booth.songs.value)
    const tunes = new Map(booth.songs.value.map((s) => [s.id, s]))
    const songs = plan.songs.map((id, i) => ({
      title: plainTitle(tunes.get(id)?.title ?? ''),
      ink: inks.get(id) ?? { main: '#fcf4ea', deep: '#39485e', light: '#fcf4ea' },
      analysis: booth.playsWith(id)!,
      wave: booth.waveOf(id),
      i,
    }))
    return { set, songs, transitions: plan.transitions }
  })
  const redraw = useRef(() => {})

  useEffect(() => {
    const c = canvas.current!
    const g = c.getContext('2d')!
    const river = new River(new Fish())
    const needle = new Needle()
    const calm = matchMedia('(prefers-reduced-motion: reduce)')
    let w = 0
    let h = 0
    let last = 0
    let frame = 0
    let pending = 0
    const draw = (time: number) => {
      frame = 0
      // Screens that refresh faster get nothing better from drawing more often, only a warmer phone.
      if (time - last < 12 && booth.playing.value) return ask()
      const dt = Math.min(0.1, (time - last) / 1000)
      last = time
      const at = needle.follow(booth.heard(), time, booth.playing.value, SAMPLE_RATE)
      const still = calm.matches || !booth.playing.value
      river.draw(g, w, h, scene.peek(), at, dt, still)
      if (booth.playing.value || pending-- > 0) ask()
    }
    const ask = () => {
      if (!frame) frame = requestAnimationFrame(draw)
    }
    redraw.current = () => {
      // A few frames more than one: what a jump changes takes a moment to come back from the DJ.
      pending = 20
      ask()
    }
    const size = new ResizeObserver(() => {
      const ratio = Math.min(2.5, devicePixelRatio || 1)
      w = c.clientWidth
      h = c.clientHeight
      c.width = Math.round(w * ratio)
      c.height = Math.round(h * ratio)
      g.setTransform(ratio, 0, 0, ratio, 0, 0)
      redraw.current()
    })
    size.observe(c)
    return () => {
      size.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [])

  useSignalEffect(() => {
    void scene.value
    void booth.playing.value
    void booth.now.value.second
    redraw.current()
  })

  const songs = booth.songs.value
  const inks = inksOf(songs)
  const song = songs.find((s) => s.id === booth.leading.value) ?? songs[0]
  const next = nextOf(booth)
  if (!song) return null
  const ink = inks.get(song.id)!
  const a = booth.analysisOf(song.id)
  const title = plainTitle(song.title)
  const longest = Math.max(7, ...title.split(/\s+/).map((x) => x.length), Math.ceil(title.length / 2) + 1)

  return (
    <section class="stage" style={{ '--ink': ink.main, '--ink-light': ink.light }} aria-label="Lo que suena">
      <div class="bill">
        <h2 key={song.id} style={{ '--n': longest }}>
          {title}
        </h2>
        <p>
          <strong>{song.artist || 'Sin firma'}</strong>
          {song.version && <span>{song.version}</span>}
          {a && <span>{Math.round(a.grid.bpm)} bpm</span>}
          {a && keyInWords(a.key) && <span>{keyInWords(a.key)}</span>}
          {!a && <span>{doing(booth.hearing.value.get(song.id))}</span>}
        </p>
      </div>
      <canvas ref={canvas} class="river" role="img" aria-label={next ? `${title}. Después viene ${next.title}.` : title} />
      <Coming booth={booth} />
    </section>
  )
}

function nextOf(booth: Booth) {
  const id = booth.plan.value?.songs[booth.leadingIndex.value + 1]
  return id === undefined ? undefined : booth.songs.value.find((s) => s.id === id)
}

/** What happens next and when: the only words on the stage that move with the clock. */
function Coming({ booth }: { booth: Booth }) {
  const now = booth.now.value
  const songs = booth.songs.value
  const inks = inksOf(songs)
  const next = nextOf(booth)
  return (
    <p class="coming">
      {now.mixing !== null && next ? (
        <>
          Enganchando con <strong style={{ color: inks.get(next.id)?.main }}>{plainTitle(next.title)}</strong>
        </>
      ) : next && now.nextIn !== null ? (
        <>
          <b class="count">{clock(now.nextIn)}</b> para enganchar{' '}
          <strong style={{ color: inks.get(next.id)?.main }}>{plainTitle(next.title)}</strong>
        </>
      ) : booth.waitingFor.value ? (
        'Un segundo, que lo estoy trayendo'
      ) : songs.length > 1 && songs.some((s) => ['queued', 'opening', 'listening'].includes(booth.hearing.value.get(s.id)?.state ?? '')) ? (
        'El bagre está escuchando los demás para ver cómo engancharlos'
      ) : songs.every((s) => booth.hearing.value.get(s.id)?.state === 'failed') ? (
        'Tocá el tema en la lista para probar de nuevo, o sumá otro'
      ) : booth.radio.on.value && booth.radio.able.value ? (
        booth.playing.value ? (
          'Buscando otro parecido para seguir'
        ) : (
          'Dale play y te sigo con temas parecidos'
        )
      ) : (
        'Es el último. Tirale más temas y sigue'
      )}
    </p>
  )
}
