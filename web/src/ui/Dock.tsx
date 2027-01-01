import { useSignal } from '@preact/signals'
import { useEffect, useRef } from 'preact/hooks'
import type { Booth } from '../app/booth.ts'
import { SAMPLE_RATE } from '../core/audio.ts'
import { Icon } from './bits/Icon.tsx'
import face from './brand/face.svg'
import { inksOf } from './inks.ts'
import { pastOf } from './past.ts'
import { clock, plainTitle, spoken } from './words.ts'

/** Always under the thumb: the whole set as a ribbon, play, and "hook the next one now". */
export function Dock({ booth }: { booth: Booth }) {
  const now = booth.now.value
  const songs = booth.songs.value
  const plan = booth.plan.value
  const playing = booth.playing.value
  const next = plan ? songs.find((s) => s.id === plan.songs[now.index + 1]) : undefined
  const song = songs.find((s) => s.id === now.id) ?? songs[0]
  const pressed = useSignal(false)
  // The answer to "now" is a nearer change, not a different button.
  useEffect(() => {
    if (now.mixing !== null) pressed.value = false
  }, [now.mixing !== null])

  return (
    <footer class="dock">
      <Ribbon booth={booth} />
      <div class="dock-row">
        <button
          type="button"
          class="play"
          onClick={() => void (playing ? booth.pause() : booth.play())}
          aria-label={playing ? 'Pausa' : 'Play'}
          aria-keyshortcuts="Space"
        >
          <Icon name={playing ? 'pause' : 'play'} size={32} />
        </button>
        <div class="dock-text">
          <strong>{song ? plainTitle(song.title) : ''}</strong>
          <span>
            {now.mixing !== null && next
              ? `Enganchando con ${plainTitle(next.title)}`
              : next && now.nextIn !== null
                ? `${clock(now.nextIn)} para ${plainTitle(next.title)}`
                : plan
                  ? clock(booth.heard() / SAMPLE_RATE)
                  : ''}
          </span>
        </div>
        {booth.cameFrom.value !== null ? (
          <button type="button" class="hook-now back" onClick={() => booth.goBack()}>
            <Icon name="back" /> Volver a {clock(booth.cameFrom.value / SAMPLE_RATE)}
          </button>
        ) : (
          <button
            type="button"
            class="hook-now"
            disabled={!next || now.mixing !== null || !playing || pressed.value}
            onClick={() => {
              pressed.value = true
              booth.mixNow()
              setTimeout(() => (pressed.value = false), 4000)
            }}
          >
            <Icon name="hook" /> Enganchá ya
          </button>
        )}
      </div>
    </footer>
  )
}

/**
 * The set from end to end: a stripe per song in its ink, the seams where they mix. The fish swims along it. What the list
 * keeps out of sight is not here either: with hours behind, the song that plays would be a hair.
 */
function Ribbon({ booth }: { booth: Booth }) {
  const plan = booth.plan.value
  const slider = useRef<HTMLInputElement>(null)
  const held = useSignal<number | null>(null)
  const songs = booth.songs.value
  const inks = inksOf(songs)
  // Read so that it moves along with the clock.
  void booth.now.value.second
  if (!plan || plan.length === 0) return <div class="ribbon empty" />
  const length = plan.length
  const shown = new Set(songs.slice(pastOf(booth)).map((s) => s.id))
  const first = Math.max(
    0,
    plan.songs.findIndex((id) => shown.has(id)),
  )
  const from = plan.spans[first].enters
  const at = Math.min(length, Math.max(from, held.value ?? booth.heard()))
  const share = (at - from) / (length - from)
  const x = (f: number) => (((f - from) / (length - from)) * 1000).toFixed(2)
  const song = songs.find((s) => s.id === plan.songs[plan.spans.findLastIndex((p) => p.enters <= at)])

  return (
    <div class="ribbon" style={{ '--at': share }}>
      <svg viewBox="0 0 1000 20" preserveAspectRatio="none" aria-hidden="true">
        {plan.spans.slice(first).map((s, k) => {
          const i = first + k
          const n = plan.spans[i + 1]
          const end = n ? `${x(n.alone)},0 ${x(n.enters)},20` : `1000,0 1000,20`
          return (
            <polygon
              key={plan.songs[i]}
              points={`${x(s.enters)},20 ${x(s.alone)},0 ${end}`}
              fill={inks.get(plan.songs[i])?.main ?? '#39485e'}
            />
          )
        })}
      </svg>
      <img src={face} alt="" width="44" height="36" />
      <input
        ref={slider}
        type="range"
        min={Math.round(from / SAMPLE_RATE)}
        max={Math.round(length / SAMPLE_RATE)}
        step={1}
        value={Math.round(at / SAMPLE_RATE)}
        aria-label="Moverse por el enganchado"
        aria-valuetext={`${spoken(at / SAMPLE_RATE)}, ${song?.title ?? ''}`}
        onInput={(e) => (held.value = e.currentTarget.valueAsNumber * SAMPLE_RATE)}
        onChange={(e) => {
          booth.cameFrom.value = null
          booth.seek(e.currentTarget.valueAsNumber * SAMPLE_RATE)
          setTimeout(() => (held.value = null), 150)
        }}
      />
      {held.value !== null && (
        <output class="ribbon-tip">
          {clock(at / SAMPLE_RATE)} {song && plainTitle(song.title)}
        </output>
      )}
    </div>
  )
}
