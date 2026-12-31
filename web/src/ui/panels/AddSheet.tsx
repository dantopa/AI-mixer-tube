import { signal, useSignal } from '@preact/signals'
import { useEffect, useRef } from 'preact/hooks'
import type { Booth } from '../../app/booth.ts'
import type { Finding, Source, Tune } from '../../app/library.ts'
import type { Listener } from '../../app/listener.ts'
import { Icon } from '../bits/Icon.tsx'
import { Sheet } from '../bits/Sheet.tsx'
import { close, open } from '../sheets.ts'
import { clock, plainTitle } from '../words.ts'
import { useLibrary } from './useLibrary.ts'

/** Where songs come into the set: this device, a search in every source at once, or a source's own chooser. */
export function AddSheet({ booth, listener }: { booth: Booth; listener: Listener }) {
  const library = useLibrary(booth.library)
  const text = useSignal('')
  const finding = useSignal<Finding | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const query = text.value.trim()
  useEffect(() => () => listener.stop(), [])

  // A new word cancels the search of the one before.
  useEffect(() => {
    if (query.length < 2) {
      finding.value = null
      return
    }
    const stop = new AbortController()
    const wait = setTimeout(() => {
      library
        .search(query, stop.signal, (f) => (finding.value = f))
        .catch((e: unknown) => {
          if (!stop.signal.aborted) console.error('[search]', e)
        })
    }, 280)
    return () => {
      clearTimeout(wait)
      stop.abort()
    }
  }, [query])

  const sources = library.sources().filter((s) => s.enabled)
  // One that nobody has set up yet would only be a dead end here; the list of sources tells its story.
  const choosers = sources.filter((s) => s.picks && s.state !== 'needs-setup').sort((a, b) => Number(b.here) - Number(a.here))
  const searchable = sources.some((s) => s.searches && s.state === 'ready')
  const f = finding.value
  const tunes = f ? f.tunes : library.recent(40)

  return (
    <Sheet title="Sumar temas" onClose={close} wide>
      <div class="ways">
        {choosers.map((s) => (
          <button
            key={s.id}
            type="button"
            class={s.here ? 'big' : 'big ghost'}
            disabled={taking.value !== null}
            onClick={() => void choose(booth, s)}
          >
            {s.here && <Icon name="folder" />} {taking.value === s.id ? 'Un segundo' : s.here ? 'De este aparato' : s.name}
          </button>
        ))}
      </div>
      <label class="search">
        <Icon name="search" />
        <input
          ref={input}
          type="search"
          enterkeyhint="search"
          autocomplete="off"
          placeholder={searchable ? 'Buscá un tema o un artista' : 'Buscá entre lo que ya sumaste'}
          aria-label="Buscar"
          value={text.value}
          onInput={(e) => (text.value = e.currentTarget.value)}
        />
      </label>
      <section class="found" aria-label={f ? 'Resultados' : 'Lo último que sumaste'}>
        {!f && tunes.length > 0 && <h2>Lo último que sumaste</h2>}
        <ul>
          {tunes.map((t) => (
            <Found key={t.id} tune={t} booth={booth} listener={listener} />
          ))}
        </ul>
        {f && (
          <p class="lead" role="status">
            {f.waiting.length > 0 ? `Buscando en ${list(f.waiting)}` : f.tunes.length === 0 ? 'No apareció nada con ese nombre.' : ''}
          </p>
        )}
        {f?.failed.map((x) => (
          <p key={x.name} class="lead">
            {x.name}: {x.why}
          </p>
        ))}
      </section>
      <div class="actions">
        <button type="button" onClick={() => open({ kind: 'sources' })}>
          <Icon name="dials" /> De dónde sale la música
        </button>
      </div>
    </Sheet>
  )
}

function Found({ tune, booth, listener }: { tune: Tune; booth: Booth; listener: Listener }) {
  const inSet = booth.songs.value.some((s) => s.id === tune.id)
  const mixable = tune.offers.some((o) => o.mixable)
  const available = tune.offers.some((o) => o.available)
  const now = listener.now.value?.id === tune.id ? listener.now.value : null
  const title = plainTitle(tune.title)
  const from = tune.offers.filter((o) => o.available).map((o) => o.name)
  const why = !available
    ? (tune.offers[0]?.why ?? 'Está en el catálogo, pero ninguna fuente lo tiene')
    : !mixable
      ? tune.offers.find((o) => o.why)?.why
      : undefined
  return (
    <li class={available ? 'tune' : 'tune gone'}>
      <button
        type="button"
        class="tune-play"
        disabled={!available}
        onClick={() => void listener.toggle(tune.id)}
        aria-label={now && now.state !== 'failed' ? `Parar ${title}` : `Escuchar ${title}`}
      >
        {tune.cover ? <img src={tune.cover} alt="" width="48" height="48" loading="lazy" decoding="async" /> : null}
        <Icon name={now && now.state !== 'failed' ? 'pause' : 'play'} />
      </button>
      <span class="row-text">
        <strong>{title}</strong>
        <span>{[tune.artist, tune.version, tune.seconds && clock(tune.seconds)].filter(Boolean).join(', ')}</span>
        <span class={now?.state === 'failed' || why ? 'why' : undefined}>
          {now?.state === 'opening' ? 'Abriéndolo' : (now?.note ?? why ?? list(from))}
        </span>
      </span>
      {mixable && (
        <button
          type="button"
          class="round add"
          disabled={inSet}
          onClick={() => {
            booth.add([tune])
            booth.library.keep([tune.id])
          }}
          aria-label={inSet ? `${title} ya está en el enganchado` : `Sumar ${title}`}
        >
          <Icon name={inSet ? 'check' : 'plus'} />
        </button>
      )}
    </li>
  )
}

/** Opens a source's own chooser and puts what the person picks in the set. */
export async function choose(booth: Booth, s: Source): Promise<void> {
  taking.value = s.id
  try {
    const tunes = await booth.library.pick(s.id)
    booth.add(tunes)
    booth.library.keep(tunes.map((t) => t.id))
    const [first] = booth.library.refusals()
    if (first) booth.notice.value = `${first.name}: ${first.why}`
    if (tunes.length > 0) close()
  } catch (e) {
    booth.notice.value = e instanceof Error ? e.message : `${s.name} no respondió`
  } finally {
    taking.value = null
  }
}

/** The source whose songs are being chosen and read right now: a hundred files take a moment. */
export const taking = signal<string | null>(null)

/** "Audius", "Audius y Tu NAS", "Audius, Drive y Tu NAS". */
const list = (names: string[]) => new Intl.ListFormat('es', { type: 'conjunction' }).format(names)
