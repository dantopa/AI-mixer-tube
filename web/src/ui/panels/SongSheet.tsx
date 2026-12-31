import type { Booth } from '../../app/booth.ts'
import { Icon } from '../bits/Icon.tsx'
import { Sheet } from '../bits/Sheet.tsx'
import { close } from '../sheets.ts'
import { clock, doing, keyInWords, plainTitle } from '../words.ts'

export function SongSheet({ booth, id }: { booth: Booth; id: string }) {
  const song = booth.songs.value.find((s) => s.id === id)
  if (!song) return null
  const a = booth.analysisOf(id)
  const h = booth.hearing.value.get(id)
  const loose = booth.canMove(id)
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
      <div class="actions">
        <button type="button" disabled={!booth.plan.value?.songs.includes(id)} onClick={act(() => booth.jumpTo(id))}>
          <Icon name="jump" /> Saltar a este tema
        </button>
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
