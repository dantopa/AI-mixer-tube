import { useSignal } from '@preact/signals'
import { worthRetrying, type Booth } from '../../app/booth.ts'
import type { Library, Scope, Tune } from '../../app/library.ts'
import { Icon } from '../bits/Icon.tsx'
import { Sheet } from '../bits/Sheet.tsx'
import { close } from '../sheets.ts'
import { clock, doing, keyInWords, plainTitle } from '../words.ts'
import { useLibrary } from './useLibrary.ts'

export function SongSheet({ booth, id }: { booth: Booth; id: string }) {
  const library = useLibrary(booth.library)
  const song = booth.songs.value.find((s) => s.id === id)
  if (!song) return null
  const a = booth.analysisOf(id)
  const h = booth.hearing.value.get(id)
  const loose = booth.canMove(id)
  const looking = useSignal(false)
  const more = async () => {
    looking.value = true
    try {
      const n = await booth.radio.more(id)
      booth.notice.value =
        n === 0 ? 'No encontré parecidos' : `Sumé ${n} ${n === 1 ? 'parecido' : 'parecidos'} a ${plainTitle(song!.title)}`
      if (n > 0) close()
    } catch (e) {
      booth.notice.value = e instanceof Error ? e.message : 'No encontré parecidos'
    }
    looking.value = false
  }
  const act = (f: () => void) => () => {
    f()
    close()
  }
  return (
    <Sheet title={plainTitle(song.title)} onClose={close}>
      <p class="lead">{[song.artist, song.version, song.album].filter(Boolean).join(', ') || 'Sin firma'}</p>
      {a ? (
        <dl class="facts">
          <div>
            <dt>Tempo</dt>
            <dd>{a.grid.bpm.toFixed(1).replace('.', ',')} bpm</dd>
          </div>
          <div>
            <dt>Tono</dt>
            <dd>{keyInWords(a.key) ?? 'no está claro'}</dd>
          </div>
          <div>
            <dt>Dura</dt>
            <dd>{clock(a.duration)}</dd>
          </div>
        </dl>
      ) : (
        <p>{doing(h)}</p>
      )}
      {song.credit && (
        <p class="credit">
          {song.credit.url ? (
            <a href={song.credit.url} target="_blank" rel="noreferrer">
              {song.credit.text}
            </a>
          ) : (
            song.credit.text
          )}
          {song.credit.licence && ` (${song.credit.licence})`}
        </p>
      )}
      {song.offers.length > 0 && <From library={library} tune={song} />}
      <div class="actions">
        <button type="button" disabled={!booth.plan.value?.songs.includes(id)} onClick={act(() => booth.jumpTo(id))}>
          <Icon name="jump" /> Saltar a este tema
        </button>
        {booth.radio.able.value && (
          <button type="button" disabled={looking.value} onClick={() => void more()}>
            <Icon name="radio" /> {looking.value ? 'Buscando parecidos' : 'Sumar parecidos'}
          </button>
        )}
        {h?.state === 'failed' && worthRetrying(h.why) && (
          <button type="button" onClick={act(() => booth.retry(id))}>
            <Icon name="again" /> Probar de nuevo
          </button>
        )}
        {loose && (
          <button type="button" onClick={act(() => booth.move(id, booth.settled.value))}>
            <Icon name="up" /> Que sea el que sigue
          </button>
        )}
        {loose && (
          <button type="button" onClick={act(() => booth.remove(id))}>
            <Icon name="out" /> Sacarlo del enganchado
          </button>
        )}
      </div>
    </Sheet>
  )
}

const SCOPES: [Scope, string][] = [
  ['recording', 'este tema'],
  ['album', 'todo el disco'],
  ['artist', 'todo el artista'],
]

/** Where the song comes from, and a way to have it come from somewhere else. */
function From({ library, tune }: { library: Library; tune: Tune }) {
  const several = tune.offers.length > 1
  const chosen = tune.offers.find((o) => o.chosenFor)
  return (
    <section class="from">
      <h2>De dónde sale</h2>
      <ul>
        {tune.offers.map((o, i) => (
          <li key={o.source}>
            <span>
              <strong>{o.name}</strong>
              <small>
                {o.why ??
                  (chosen === o
                    ? `La elegiste para ${SCOPES.find(([s]) => s === o.chosenFor)![1]}`
                    : i === 0
                      ? 'La que se usa'
                      : 'De repuesto')}
              </small>
            </span>
            {several && o.available && chosen !== o && (
              <span class="from-for">
                {SCOPES.filter(([s]) => s !== 'album' || tune.album).map(([scope, name]) => (
                  <button key={scope} type="button" class="pill" onClick={() => library.choose(tune.id, scope, o.source)}>
                    Para {name}
                  </button>
                ))}
              </span>
            )}
            {chosen === o && (
              <button type="button" class="pill" onClick={() => library.choose(tune.id, o.chosenFor!, null)}>
                Volver al orden general
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}
