import { useComputed } from '@preact/signals'
import { useRef } from 'preact/hooks'
import type { Booth } from '../../app/booth.ts'
import type { Tune } from '../../app/library.ts'
import { SAMPLE_RATE } from '../../core/audio.ts'
import { Icon } from '../bits/Icon.tsx'
import { Picture } from '../bits/Picture.tsx'
import { Wake } from '../bits/Wake.tsx'
import { inksOf, type Ink } from '../inks.ts'
import { useLibrary } from '../panels/useLibrary.ts'
import { pastOf, showPast } from '../past.ts'
import { open } from '../sheets.ts'
import { bars, clock, doing, keyInWords, plainTitle, STYLE_NAMES } from '../words.ts'
import { useSortable, useTravel } from './sortable.ts'

/** The set: songs in the order they play, and between each two, how one is hooked to the other. */
export function SetList({ booth }: { booth: Booth }) {
  useLibrary(booth.library)
  const list = useRef<HTMLOListElement>(null)
  const songs = booth.songs.value
  const plan = booth.plan.value
  const leading = booth.leading.value
  const leadingIndex = booth.leadingIndex.value
  const mixing = booth.isMixing.value
  const settled = booth.settled.value
  const inks = inksOf(songs)
  const past = pastOf(booth)
  useSortable(list, (id, row) => {
    const to = row + past
    booth.move(id, to)
    const tune = songs.find((s) => s.id === id)
    say(`${tune?.title ?? 'El tema'}, ahora en el lugar ${to + 1} de ${songs.length}`)
  })
  useTravel(list, songs.map((s) => s.id).join())
  // How long it is can only be told when it is all there, and a radio never is.
  const whole = useComputed(
    () =>
      !(booth.radio.on.value && booth.radio.able.value) &&
      booth.songs.value.every((s) => ['ready', 'failed'].includes(booth.hearing.value.get(s.id)?.state ?? '')),
  )
  const length = plan && whole.value ? plan.length / SAMPLE_RATE : 0

  return (
    <section class="set" aria-labelledby="set-title">
      <header class="set-head">
        <h2 id="set-title">El enganchado</h2>
        <p>
          {songs.length} {songs.length === 1 ? 'tema' : 'temas'}
          {length > 0 && plan!.songs.length > 1 && <>, {clock(length)}</>}
        </p>
        <label class="switch">
          <input
            type="checkbox"
            checked={booth.autoOrder.value}
            onChange={(e) => (e.currentTarget.checked ? booth.arrange() : (booth.autoOrder.value = false))}
          />
          <span>Lo ordena él</span>
        </label>
      </header>
      {booth.asleep().map((s) => (
        <p key={s.id} class="asleep">
          <span>
            {s.name}: {s.wake ? 'su programa está apagado' : (s.detail ?? 'hace falta que le des permiso de nuevo')}
          </span>
          {s.wake ? (
            <Wake booth={booth} source={s} />
          ) : (
            <button type="button" class="pill" onClick={() => void booth.wake(s.id)}>
              Dar permiso
            </button>
          )}
        </p>
      ))}
      {(past > 0 || showPast.value) && (
        <button type="button" class="past" aria-expanded={showPast.value} onClick={() => (showPast.value = !showPast.value)}>
          <Icon name={showPast.value ? 'up' : 'down'} size={20} />{' '}
          {showPast.value ? 'Esconder los que ya sonaron' : `Ver los ${past} que ya sonaron`}
        </button>
      )}
      <ol ref={list} class="songs" start={past + 1}>
        {songs.slice(past).map((song, row) => {
          const i = row + past
          const at = plan?.songs.indexOf(song.id) ?? -1
          // Nothing ties the first one in sight to a song that is out of it.
          const before = at > 0 && !(past > 0 && row === 0) ? songs.find((s) => s.id === plan!.songs[at - 1]) : undefined
          return (
            <li
              key={song.id}
              data-id={song.id}
              data-loose={i >= settled ? '' : undefined}
              class={song.id === leading ? 'playing' : at >= 0 && at < leadingIndex ? 'played' : undefined}
              style={{ '--ink': inks.get(song.id)!.main, '--ink-deep': inks.get(song.id)!.deep }}
            >
              {before && (
                <Joint
                  booth={booth}
                  index={at - 1}
                  from={before}
                  to={song}
                  inks={[inks.get(before.id)!, inks.get(song.id)!]}
                  now={mixing && leadingIndex === at - 1}
                />
              )}
              <Row booth={booth} song={song} loose={i >= settled} />
            </li>
          )
        })}
      </ol>
      <div class="after">
        {booth.radio.able.value && (
          <label class="switch endless">
            <input type="checkbox" checked={booth.radio.on.value} onChange={(e) => (booth.radio.on.value = e.currentTarget.checked)} />
            <span>
              <strong>Que no pare</strong>
              <small>
                <Icon name="radio" size={16} /> Cuando quedan pocos, suma parecidos
              </small>
            </span>
          </label>
        )}
        <button type="button" onClick={() => open({ kind: 'add' })}>
          <Icon name="plus" /> Sumar temas
        </button>
        <button type="button" onClick={() => open({ kind: 'save' })}>
          <Icon name="save" /> Guardar el enganchado
        </button>
      </div>
    </section>
  )
}

function Row({ booth, song, loose }: { booth: Booth; song: Tune; loose: boolean }) {
  // Each row hears about its own song and no other: in a long list, one that is listened to would draw hundreds again.
  const h = useComputed(() => booth.hearing.value.get(song.id)).value
  const a = h?.state === 'ready' ? h.analysis : null
  const busy = doing(h)
  const share = h?.state === 'listening' ? h.share : h?.state === 'opening' ? 0.02 : null
  const failed = h?.state === 'failed'
  return (
    <div class={failed ? 'row failed' : 'row'}>
      <button type="button" class="row-song" onClick={() => open({ kind: 'song', id: song.id })} aria-haspopup="dialog">
        <Cover song={song} booth={booth} />
        <span class="row-text">
          <strong>{plainTitle(song.title)}</strong>
          <span>
            {booth.fillers.value.has(song.id) && (
              <>
                <Icon name="radio" size={16} />
                <span class="unseen">Lo trajo él. </span>
              </>
            )}
            {busy ?? [song.artist, song.version].filter(Boolean).join(', ')}
          </span>
        </span>
        {a && (
          <span class="row-facts">
            <b>{Math.round(a.grid.bpm)}</b>
            <span>{keyInWords(a.key)}</span>
          </span>
        )}
      </button>
      {loose && (
        <button type="button" class="take-out" aria-label={`Quitar ${song.title}`} onClick={() => booth.remove(song.id)}>
          <Icon name="close" size={20} />
        </button>
      )}
      {loose && (
        <button type="button" class="grip" data-grip aria-label={`Mover ${song.title}: flechas arriba y abajo`}>
          <Icon name="grip" />
        </button>
      )}
      {share !== null && <span class="row-share" style={{ scale: `${Math.max(0.02, share)} 1` }} />}
    </div>
  )
}

/** The song's cover, or a little piece of its own wave printed in its ink. */
function Cover({ song, booth }: { song: Tune; booth: Booth }) {
  const wave = useComputed(() => booth.waveOf(song.id)).value
  return <Picture className="cover" src={song.cover} instead={<Sketch wave={wave} />} />
}

function Sketch({ wave }: { wave: Uint8Array | null }) {
  return (
    <svg class="cover" viewBox="0 0 48 48" width="48" height="48" aria-hidden="true">
      {sketchOf(wave).map((v, i) => (
        <rect key={i} x={7 + i * 5} y={24 - v * 17} width="3.6" height={v * 34} rx="1.8" />
      ))}
    </svg>
  )
}

/** Seven strokes that follow how the song goes: its quiet parts short, its loud ones tall. */
function sketchOf(wave: Uint8Array | null): number[] {
  if (!wave || wave.length < 300) return [0.34, 0.62, 0.46, 0.9, 0.5, 0.7, 0.36]
  const columns = wave.length / 3
  const level = Array.from({ length: 7 }, (_, i) => {
    let sum = 0
    const from = Math.floor((i / 7) * columns)
    const to = Math.floor(((i + 1) / 7) * columns)
    for (let k = from; k < to; k++) sum += (wave[k * 3] + 0.6 * wave[k * 3 + 1]) ** 2
    return sum / (to - from)
  })
  const low = Math.min(...level)
  const high = Math.max(...level)
  return level.map((v) => 0.26 + 0.74 * ((v - low) / (high - low || 1)))
}

function Joint({
  booth,
  index,
  from,
  to,
  inks,
  now,
}: {
  booth: Booth
  index: number
  from: Tune
  to: Tune
  inks: [Ink, Ink]
  now: boolean
}) {
  const t = booth.plan.value!.transitions[index]
  const change = booth.changes.value[index]
  const mine = booth.isMine(index)
  const when = change.enters / SAMPLE_RATE
  return (
    <button
      type="button"
      class={now ? 'joint now' : 'joint'}
      onClick={() => open({ kind: 'joint', from: from.id, to: to.id })}
      aria-haspopup="dialog"
    >
      <svg viewBox="0 0 48 48" width="48" height="48" aria-hidden="true">
        <g fill="none" stroke-width="4.5" stroke-linecap="round">
          <path d="M28 50V21a6.5 6.5 0 0 0-13 0v5" stroke={inks[1].main} />
          <path d="M20 -2V27a6.5 6.5 0 0 0 13 0v-5" stroke={inks[0].main} />
        </g>
      </svg>
      <span class="joint-text">
        <span class="unseen">
          Enganche de {from.title} a {to.title}:
        </span>
        <strong>{STYLE_NAMES[t.style]}</strong>
        {t.beats > 0 && <span>{bars(t.beats / t.perBar)}</span>}
        {mine && <span class="mine">a tu gusto</span>}
      </span>
      <span class="joint-when">{clock(when)}</span>
    </button>
  )
}

/** For screen readers: what just changed, once. */
export function say(text: string): void {
  const box = document.getElementById('said')
  if (!box) return
  box.textContent = ''
  setTimeout(() => (box.textContent = text), 120)
}
