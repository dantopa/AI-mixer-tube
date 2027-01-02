import { signal, useSignal } from '@preact/signals'
import { useEffect, useRef } from 'preact/hooks'
import type { Booth } from '../../app/booth.ts'
import { isLink, type Finding, type Source, type Tune } from '../../app/library.ts'
import type { Listener } from '../../app/listener.ts'
import { Icon } from '../bits/Icon.tsx'
import { Picture } from '../bits/Picture.tsx'
import { Sheet } from '../bits/Sheet.tsx'
import { Wake } from '../bits/Wake.tsx'
import { close, open } from '../sheets.ts'
import { clock, plainTitle } from '../words.ts'
import { useLibrary } from './useLibrary.ts'

/** Where songs come into the set: this device, a search in every source at once, or a source's own chooser. */
export function AddSheet({ booth, listener, text: given = '' }: { booth: Booth; listener: Listener; text?: string }) {
  const library = useLibrary(booth.library)
  const text = useSignal(given)
  const finding = useSignal<Finding | null>(null)
  const again = useSignal(0)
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
  }, [query, again.value])

  const sources = library.sources().filter((s) => s.enabled)
  // One that nobody has set up yet would only be a dead end here; the list of sources tells its story.
  const choosers = sources.filter((s) => s.picks && s.state !== 'needs-setup').sort((a, b) => Number(b.here) - Number(a.here))
  const searchable = sources.some((s) => s.searches && s.state === 'ready')
  const opensLinks = sources.some((s) => s.links && s.state === 'ready')
  const f = finding.value
  const mixable = (t: Tune) => t.offers.some((o) => o.mixable)
  // What can only be listened to goes last, whoever answered first.
  const tunes = f ? [...f.tunes.filter(mixable), ...f.tunes.filter((t) => !mixable(t))] : library.recent(40)
  // With a source that has everything, looking for a song is what people come here for.
  const searchFirst = hasEverything(sources)
  const ways = (
    <div class="ways">
      {choosers.map((s) => (
        <button
          key={s.id}
          type="button"
          class={s.here && !searchFirst ? 'big' : 'big ghost'}
          disabled={taking.value !== null}
          onClick={() => void choose(booth, s)}
        >
          {s.here && <Icon name="folder" />} {taking.value === s.id ? 'Un segundo' : s.here ? 'De este aparato' : s.name}
        </button>
      ))}
    </div>
  )

  return (
    <Sheet title="Sumar temas" onClose={close} wide>
      {!searchFirst && ways}
      <label class="search">
        <Icon name="search" />
        <input
          ref={input}
          type="search"
          enterkeyhint="search"
          autocomplete="off"
          placeholder={opensLinks ? 'Tema, artista o link' : searchable ? 'Buscá un tema o un artista' : 'Buscá entre lo que ya sumaste'}
          aria-label="Buscar"
          value={text.value}
          onInput={(e) => (text.value = e.currentTarget.value)}
        />
      </label>
      {searchFirst && !query && ways}
      <section class="found" aria-label={f ? 'Resultados' : 'Lo último que sumaste'}>
        {!f && tunes.length > 0 && <h2>Lo último que sumaste</h2>}
        {f?.list && <Whole name={f.list} tunes={f.tunes} booth={booth} />}
        <ul>
          {tunes.map((t) => (
            <Found key={t.id} tune={t} booth={booth} listener={listener} past={!f} />
          ))}
        </ul>
        {f && (
          <p class="lead" role="status">
            {f.waiting.length > 0
              ? `Buscando en ${list(f.waiting)}`
              : f.tunes.length > 0 || f.failed.length > 0
                ? ''
                : !isLink(query)
                  ? 'No apareció nada con ese nombre.'
                  : opensLinks
                    ? 'En ese link no hay temas.'
                    : 'Ninguna de tus fuentes abre links.'}
          </p>
        )}
        {f?.failed.map((x) => {
          const off = sources.find((s) => s.id === x.source && s.wake)
          return off ? (
            <p key={x.source} class="asleep">
              <span>{x.name}: su programa está apagado</span>
              <Wake booth={booth} source={off} onAwake={() => again.value++} />
            </p>
          ) : (
            <p key={x.source} class="lead">
              {x.name}: {x.why}
            </p>
          )
        })}
      </section>
      <div class="actions">
        <button type="button" onClick={() => open({ kind: 'sources' })}>
          <Icon name="dials" /> De dónde sale la música
        </button>
      </div>
    </Sheet>
  )
}

/** An album or a list, all at once. */
function Whole({ name, tunes, booth }: { name: string; tunes: Tune[]; booth: Booth }) {
  const inSet = new Set(booth.songs.value.map((s) => s.id))
  const fresh = tunes.filter((t) => !inSet.has(t.id) && t.offers.some((o) => o.mixable))
  return (
    <header class="whole">
      <h2>{name}</h2>
      <button
        type="button"
        class="big"
        disabled={fresh.length === 0}
        onClick={() => {
          booth.add(fresh)
          booth.library.keep(fresh.map((t) => t.id))
          close()
        }}
      >
        <Icon name="plus" /> {fresh.length === 0 ? 'Ya están todos' : fresh.length === 1 ? 'Sumar el tema' : `Sumar los ${fresh.length}`}
      </button>
    </header>
  )
}

/** [past]: it is there because it was added once, so it can be taken away. */
function Found({ tune, booth, listener, past }: { tune: Tune; booth: Booth; listener: Listener; past: boolean }) {
  const inSet = booth.songs.value.some((s) => s.id === tune.id)
  const mixable = tune.offers.some((o) => o.mixable)
  const available = tune.offers.some((o) => o.available)
  const now = listener.now.value?.id === tune.id ? listener.now.value : null
  const title = plainTitle(tune.title)
  const from = tune.offers.filter((o) => o.available).map((o) => o.name)
  const why = !available
    ? (tune.offers[0]?.why ?? 'lo traía una fuente que ya no está: sumala de nuevo')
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
        <Picture src={tune.cover} instead={null} />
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
      {past && !inSet && (
        <button type="button" class="take-out" aria-label={`Quitar ${title}`} onClick={() => void booth.library.forget(tune.id)}>
          <Icon name="close" size={20} />
        </button>
      )}
    </li>
  )
}

/** Some source can be searched, and its songs can be mixed: that is the shortest way to any music. */
export const hasEverything = (sources: Source[]): boolean =>
  sources.some((s) => !s.here && s.enabled && s.searches && s.mixes && s.state === 'ready')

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
