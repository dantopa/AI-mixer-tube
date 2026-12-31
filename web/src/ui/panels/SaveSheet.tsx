import { useSignal } from '@preact/signals'
import type { Booth } from '../../app/booth.ts'
import type { Tape } from '../../app/tape.ts'
import { SAMPLE_RATE } from '../../core/audio.ts'
import { canSend, give } from '../../platform/give.ts'
import type { TapeFormat } from '../../platform/workers/tape.protocol.ts'
import { Icon } from '../bits/Icon.tsx'
import { Sheet } from '../bits/Sheet.tsx'
import face from '../brand/face.svg'
import { close } from '../sheets.ts'
import { clock, plainTitle } from '../words.ts'

/** The whole set in one file, to keep or to send. */
export function SaveSheet({ booth, tape }: { booth: Booth; tape: Tape }) {
  const format = useSignal<TapeFormat>('mp3')
  const plan = booth.plan.value
  const now = tape.state.value
  const file = now.state === 'done' ? now.file : null
  const { ready } = tape
  const waiting = booth.songs.value.filter((s) => {
    const state = booth.hearing.value.get(s.id)?.state
    return state === 'queued' || state === 'opening' || state === 'listening'
  }).length
  // Each one once: a whole record may be in the set.
  const credits = new Set(
    booth.songs.value.flatMap((s) =>
      s.credit && plan?.songs.includes(s.id) ? [s.credit.text + (s.credit.licence ? ` (${s.credit.licence})` : '')] : [],
    ),
  )
  const send = file && canSend(file) ? () => void navigator.share({ files: [file], title: file.name }).catch(() => {}) : null

  return (
    <Sheet title="Guardar el enganchado" onClose={close}>
      {now.state === 'recording' ? (
        <>
          <p class="lead">Lo está grabando de punta a punta. Podés seguir escuchando.</p>
          <div
            class="recording"
            style={{ '--at': now.share }}
            role="progressbar"
            aria-label="Grabando"
            aria-valuenow={Math.round(now.share * 100)}
          >
            <img src={face} alt="" width="54" height="44" />
          </div>
          <div class="actions">
            <button type="button" onClick={() => tape.cancel()}>
              <Icon name="close" /> Cancelar
            </button>
          </div>
        </>
      ) : file ? (
        <>
          <p class="lead">
            Listo: {file.name}, {size(file.size)}.
          </p>
          <div class="try">
            {send && (
              <button type="button" class="big" onClick={send}>
                <Icon name="share" /> Mandarlo
              </button>
            )}
            <button type="button" class={send ? 'big ghost' : 'big'} onClick={() => void give(file).catch(() => {})}>
              <Icon name="save" /> Bajarlo
            </button>
          </div>
          {credits.size > 0 && <p class="credit">Si lo compartís, nombrá a: {[...credits].join('; ')}.</p>}
          <div class="actions">
            <button type="button" onClick={() => tape.cancel()}>
              <Icon name="back" /> Grabar otro
            </button>
          </div>
        </>
      ) : (
        <>
          <p class="lead">
            {plan && plan.songs.length > 0
              ? `${plan.songs.length === 1 ? 'Un tema' : `${plan.songs.length} temas`}, ${clock(plan.length / SAMPLE_RATE)} de corrido.`
              : 'Todavía no hay nada para grabar.'}{' '}
            Queda tal cual suena acá, con tus retoques.
          </p>
          <fieldset class="choice">
            <legend>En qué formato</legend>
            {(
              [
                ['mp3', 'MP3'],
                ['wav', 'WAV'],
              ] as const
            ).map(([id, name]) => (
              <label key={id}>
                <input type="radio" name="format" checked={format.value === id} onChange={() => (format.value = id)} />
                <span>{name}</span>
              </label>
            ))}
            <p>
              {format.value === 'mp3'
                ? 'Liviano y suena en todos lados.'
                : 'Sin comprimir, para seguir trabajándolo. Pesa unas diez veces más.'}
            </p>
          </fieldset>
          {now.state === 'failed' && (
            <p class="wrong">
              {now.missing
                ? `No pude volver a traer ${plainTitle(now.missing)}, y sin ese no hay enganchado.`
                : 'No se pudo grabar. Fijate que haya lugar en el aparato y probá de nuevo.'}
            </p>
          )}
          <div class="try">
            <button type="button" class="big" disabled={!ready} onClick={() => tape.start(format.value)}>
              <Icon name="save" /> Grabarlo
            </button>
          </div>
          {waiting > 0 && (
            <p class="credit">
              {!ready
                ? 'Falta que termine de escuchar los temas.'
                : `Todavía está escuchando ${waiting === 1 ? 'otro' : `otros ${waiting}`}: si esperás, ${waiting === 1 ? 'entra' : 'entran'} también.`}
            </p>
          )}
        </>
      )}
    </Sheet>
  )
}

const size = (bytes: number) =>
  bytes > 1e9 ? `${(bytes / 1e9).toFixed(1).replace('.', ',')} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`
