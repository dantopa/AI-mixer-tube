import type { Booth } from '../../app/booth.ts'
import { STYLES, type Style } from '../../core/mix/transition.ts'
import { Icon } from '../bits/Icon.tsx'
import { Sheet } from '../bits/Sheet.tsx'
import { close, open } from '../sheets.ts'
import { versions } from '../version.ts'
import { STYLE_NAMES, STYLE_TELLS } from '../words.ts'

const STAYS: [number, string][] = [
  [60, 'Un minuto'],
  [120, 'Dos minutos'],
  [180, 'Tres minutos'],
  [Infinity, 'Enteros'],
]

/** What he did and why, to paste wherever it is needed. */
async function copy(booth: Booth) {
  try {
    await navigator.clipboard.writeText(`${versions()}\n${booth.diary.text}`)
    booth.notice.value = 'Bitácora copiada'
  } catch {
    booth.notice.value = 'Este navegador no me dejó copiarla'
  }
}

export function TouchSheet({ booth }: { booth: Booth }) {
  const { stay, style } = booth.taste.value
  return (
    <Sheet title="Cómo toca" onClose={close}>
      <fieldset class="choice">
        <legend>Cuánto suena cada tema</legend>
        {STAYS.map(([seconds, name]) => (
          <label key={name}>
            <input
              type="radio"
              name="stay"
              checked={stay === seconds}
              onChange={() => (booth.taste.value = { ...booth.taste.value, stay: seconds })}
            />
            <span>{name}</span>
          </label>
        ))}
      </fieldset>
      <fieldset class="choice">
        <legend>Cómo engancha</legend>
        <label>
          <input type="radio" name="style" checked={style === undefined} onChange={() => (booth.taste.value = { stay })} />
          <span>Lo elige él</span>
        </label>
        {STYLES.map((s: Style) => (
          <label key={s}>
            <input type="radio" name="style" checked={style === s} onChange={() => (booth.taste.value = { stay, style: s })} />
            <span>{STYLE_NAMES[s]}</span>
          </label>
        ))}
        <p>{style ? STYLE_TELLS[style] : 'Busca dónde deja de cantar uno para que siga cantando el otro. Sin efectos.'}</p>
      </fieldset>
      <div class="actions">
        <button type="button" onClick={() => open({ kind: 'sources' })}>
          <Icon name="folder" /> De dónde sale la música
        </button>
        <button
          type="button"
          onClick={() => {
            void booth.clear()
            close()
          }}
        >
          <Icon name="close" /> Vaciar el enganchado
        </button>
        <button type="button" onClick={() => void copy(booth)}>
          <Icon name="share" /> Copiar la bitácora del DJ
        </button>
      </div>
      <p class="version">{versions()}</p>
    </Sheet>
  )
}
