import { useSignal } from '@preact/signals'
import type { Booth } from '../../app/booth.ts'
import type { Library, PluginOffer, Source } from '../../app/library.ts'
import { Icon } from '../bits/Icon.tsx'
import { Sheet } from '../bits/Sheet.tsx'
import { Wake } from '../bits/Wake.tsx'
import { close, open } from '../sheets.ts'
import { plainTitle } from '../words.ts'
import { useLibrary } from './useLibrary.ts'

/**
 * Every place music comes from: which are on, which goes first, and how to bring one of your own. [plugin]: one that asks to
 * be added, and then the sheet is about that.
 */
export function SourcesSheet({ booth, plugin }: { booth: Booth; plugin?: string }) {
  const library = useLibrary(booth.library)
  const sources = library.sources()
  const doubts = library.doubts()
  const kept = library.kept()
  const sure = useSignal(false)
  const inSet = new Set(booth.songs.value.map((s) => s.id))
  const loose = library.recent(10_000).filter((t) => !inSet.has(t.id))
  const forgetAll = async () => {
    sure.value = false
    for (const t of loose) await library.forget(t.id)
  }
  const move = (i: number, by: number) => {
    const ids = sources.map((s) => s.id)
    ids.splice(i + by, 0, ...ids.splice(i, 1))
    library.setOrder(ids)
  }
  if (plugin)
    return (
      <Sheet title="Una fuente nueva" onClose={close}>
        <NewPlugin library={library} given={plugin} />
      </Sheet>
    )
  return (
    <Sheet title="De dónde sale la música" onClose={close} wide>
      <p class="lead">Si un tema está en más de un lado, se usa el primero de esta lista que lo tenga. Si ese falla, el que sigue.</p>
      {library.trouble() && <p class="wrong">{library.trouble()}</p>}
      <ul class="sources">
        {sources.map((s, i) => (
          <SourceRow
            key={s.id}
            source={s}
            library={library}
            booth={booth}
            up={i > 0 ? () => move(i, -1) : undefined}
            down={i < sources.length - 1 ? () => move(i, 1) : undefined}
          />
        ))}
      </ul>
      {doubts.length > 0 && (
        <section class="doubts">
          <h2>¿Es el mismo tema?</h2>
          {doubts.slice(0, 5).map((d) => (
            <div key={`${d.source}/${d.track}`}>
              <p>
                <strong>{plainTitle(d.tune.title)}</strong> {[d.tune.artist, d.tune.version].filter(Boolean).join(', ')}
              </p>
              {d.maybe.slice(0, 3).map((m) => (
                <button key={m.id} type="button" class="pill" onClick={() => library.same(d, m.id)}>
                  Es {plainTitle(m.title)}
                  {m.version ? `, ${m.version}` : ''}
                </button>
              ))}
              <button type="button" class="pill" onClick={() => library.different(d)}>
                Es otro
              </button>
            </div>
          ))}
        </section>
      )}
      <details class="plugin">
        <summary>Sumar una fuente tuya</summary>
        <NewPlugin library={library} />
      </details>
      {(kept > 1e6 || loose.length > 0) && (
        <div class="actions">
          {kept > 1e6 && (
            <button type="button" onClick={() => void library.letGo()}>
              <Icon name="out" /> Soltar {Math.round(kept / 1e6)} MB de temas bajados
            </button>
          )}
          {loose.length > 0 && (
            <button type="button" onClick={() => (sure.value ? void forgetAll() : (sure.value = true))}>
              <Icon name="close" />{' '}
              {sure.value
                ? `Sí, olvidar ${loose.length}`
                : `Olvidar ${loose.length === 1 ? 'el tema que no está' : `los ${loose.length} temas que no están`} en el enganchado`}
            </button>
          )}
        </div>
      )}
    </Sheet>
  )
}

function SourceRow({
  source: s,
  library,
  booth,
  up,
  down,
}: {
  source: Source
  library: Library
  booth: Booth
  up?: () => void
  down?: () => void
}) {
  const guarded = (f: () => Promise<void>) => () =>
    void f().catch((e: unknown) => {
      booth.notice.value = e instanceof Error ? e.message : `${s.name} no respondió`
    })
  const connected = s.state === 'ready'
  return (
    <li class={s.enabled ? 'source' : 'source off'}>
      <div class="source-text">
        <strong>{s.name}</strong>
        <span>{s.wake ? 'Su programa está apagado.' : (s.detail ?? (connected && s.account ? s.account : s.blurb))}</span>
        {s.enabled && !s.mixes && <span class="why">Se puede escuchar, pero no mezclar</span>}
        {s.scan && (
          <span>
            {s.scan.running ? 'Recorriéndola' : 'A medio recorrer'}: {s.scan.found}
            {s.scan.total ? ` de ${s.scan.total}` : ''} temas
          </span>
        )}
      </div>
      <div class="source-do">
        {s.enabled && s.wake && <Wake booth={booth} source={s} />}
        {s.enabled && !s.wake && s.connects && s.state !== 'needs-setup' && (
          <button type="button" class="pill" onClick={guarded(() => (connected ? library.disconnect(s.id) : library.connect(s.id)))}>
            {connected ? 'Desconectar' : s.state === 'expired' ? 'Renovar' : 'Conectar'}
          </button>
        )}
        {s.enabled && s.scans && connected && (
          <button type="button" class="pill" onClick={() => library.scan(s.id, !s.scan?.running)}>
            {s.scan?.running ? 'Pausar' : 'Traer todo'}
          </button>
        )}
        {s.plugin && (
          <button type="button" class="pill" onClick={guarded(() => library.removePlugin(s.id))}>
            Sacarla
          </button>
        )}
        <button type="button" class="round quiet" disabled={!up} onClick={up} aria-label={`${s.name}: antes`}>
          <Icon name="up" />
        </button>
        <button type="button" class="round quiet" disabled={!down} onClick={down} aria-label={`${s.name}: después`}>
          <Icon name="down" />
        </button>
        <label class="switch">
          <input
            type="checkbox"
            checked={s.enabled}
            aria-label={`Usar ${s.name}`}
            onChange={(e) => library.setEnabled(s.id, e.currentTarget.checked)}
          />
        </label>
      </div>
    </li>
  )
}

/** Bringing a source of your own: its address, what it asks for, and only then yes. */
function NewPlugin({ library, given = '' }: { library: Library; given?: string }) {
  const address = useSignal(given)
  const offer = useSignal<PluginOffer | null>(null)
  const busy = useSignal(false)
  const wrong = useSignal<string | null>(null)
  const mix = useSignal(true)
  const values = useSignal<Record<string, string>>({})
  const attempt = async (f: () => Promise<void>) => {
    busy.value = true
    wrong.value = null
    try {
      await f()
    } catch (e) {
      wrong.value = e instanceof Error ? e.message : 'No anduvo'
    }
    busy.value = false
  }
  const o = offer.value
  return (
    <div class="plugin">
      {!o ? (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void attempt(async () => {
              offer.value = await library.inspectPlugin(address.value.trim())
              mix.value = offer.value.wantsToMix
              values.value = {}
            })
          }}
        >
          {given ? (
            <p>Un programa que está en {siteOf(given)} quiere traerte música. Si lo prendiste vos, dale.</p>
          ) : (
            <p>Un plugin conecta tu servidor de música (Navidrome, un NAS) con el bagre. Pegá la dirección de su plugin.json:</p>
          )}
          {isHere(address.value) && (
            <p>El navegador te puede preguntar si dejás que Bagracho hable con otros programas de este aparato. Decile que sí.</p>
          )}
          {given ? (
            <button type="submit" class="big" disabled={busy.value}>
              Ver qué pide
            </button>
          ) : (
            <>
              <div class="field">
                <input
                  type="url"
                  required
                  placeholder="https://"
                  value={address.value}
                  onInput={(e) => (address.value = e.currentTarget.value)}
                  aria-label="Dirección del plugin"
                />
                <button type="submit" class="pill" disabled={busy.value}>
                  Ver qué pide
                </button>
              </div>
              <button
                type="button"
                class="link"
                onClick={() => (address.value = new URL('plugins/subsonic/plugin.json', document.baseURI).href)}
              >
                Usar el de Navidrome y Subsonic
              </button>
            </>
          )}
        </form>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void attempt(async () => {
              await library.installPlugin(o, { mix: mix.value, settings: values.value })
              const added = library.sources().find((s) => s.plugin && s.name === o.name)
              // It works: what anybody wants next is to look for a song.
              if (added?.state === 'ready' && added.searches) return void open({ kind: 'add' })
              if (given) throw new Error(added?.detail ?? 'No anduvo')
              offer.value = null
              address.value = ''
            })
          }}
        >
          <p>
            <strong>{o.name}</strong> {o.version} quiere: {o.can.join(', ')}.
          </p>
          <p>
            {o.hosts.length > 0
              ? `Solo va a poder hablar con ${o.hosts.join(', ')}`
              : 'Solo va a poder hablar con la dirección que le des acá'}
            . No ve tus otras fuentes ni nada de la app.
          </p>
          {o.settings.map((s) => (
            <label key={s.key} class="field-label">
              {s.label}
              <input
                {...(s.secret ? { type: 'password' as const } : { type: 'text' as const })}
                required={s.required}
                placeholder={s.placeholder}
                autocomplete={s.secret ? 'off' : undefined}
                autocapitalize="off"
                spellcheck={false}
                value={values.value[s.key] ?? ''}
                onInput={(e) => (values.value = { ...values.value, [s.key]: e.currentTarget.value })}
              />
            </label>
          ))}
          {o.wantsToMix && (
            <label class="switch">
              <input type="checkbox" checked={mix.value} onChange={(e) => (mix.value = e.currentTarget.checked)} />
              <span>Dejar que se mezcle: los derechos de esa música corren por tu cuenta</span>
            </label>
          )}
          <div class="try">
            <button type="submit" class="big" disabled={busy.value}>
              Sumarla
            </button>
            <button type="button" class="big ghost" onClick={() => (offer.value = null)}>
              No
            </button>
          </div>
        </form>
      )}
      {wrong.value && (
        <p class="wrong" role="alert">
          {wrong.value}
        </p>
      )}
    </div>
  )
}

/** "este aparato", "plugins.ejemplo.com": where it is, without the rest of its address, which may carry a key. */
const siteOf = (address: string): string => (isHere(address) ? 'este aparato' : URL.canParse(address) ? new URL(address).host : address)

/** A program on this very device. */
const isHere = (address: string): boolean => /^https?:\/\/(localhost|127\.\d+\.\d+\.\d+)([:/]|$)/i.test(address)
