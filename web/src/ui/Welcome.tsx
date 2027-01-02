import type { Booth } from '../app/booth.ts'
import { versions } from './version.ts'
import { Icon } from './bits/Icon.tsx'
import face from './brand/face.svg'
import left from './brand/whisker-left.svg'
import right from './brand/whisker-right.svg'
import word from './brand/word.svg'
import { choose, hasEverything, taking } from './panels/AddSheet.tsx'
import { useLibrary } from './panels/useLibrary.ts'
import { open } from './sheets.ts'

/** The first thing anybody sees: who he is, what he does, and the one button that matters. */
export function Welcome({ booth }: { booth: Booth }) {
  const sources = useLibrary(booth.library).sources()
  const here = sources.find((s) => s.here && s.picks)
  // Something that gives music with one tap and no account: for whoever comes with none.
  const everything = hasEverything(sources)
  const samples = sources.find((s) => !s.here && s.picks && s.state === 'ready' && !s.connects)
  return (
    <main class="welcome">
      <div class="m-logo">
        <div class="mascot" aria-hidden="true">
          <img class="m-face" src={face} alt="" />
          <img class="m-left" src={left} alt="" />
          <img class="m-right" src={right} alt="" />
        </div>
        <img class="m-word" src={word} alt="Bagracho DJ" width="372" height="114" />
      </div>
      <h1>
        <span>Tirale temas.</span> <span>Él los engancha.</span>
      </h1>
      <p>Los escucha, los ordena y los mezcla en el uno. Todo pasa en tu aparato: tu música no se sube a ningún lado.</p>
      <div class="welcome-do">
        {everything && (
          <button type="button" class="big" onClick={() => open({ kind: 'add' })}>
            <Icon name="search" /> Buscar música
          </button>
        )}
        {here ? (
          <button
            type="button"
            class={everything ? 'big ghost' : 'big'}
            disabled={taking.value !== null}
            onClick={() => void choose(booth, here)}
          >
            <Icon name="folder" /> {taking.value === here.id ? 'Un segundo' : 'Elegir temas'}
          </button>
        ) : null}
        {samples && (
          <button type="button" class="big ghost" disabled={taking.value !== null} onClick={() => void choose(booth, samples)}>
            <Icon name="play" /> Probar con {samples.name}
          </button>
        )}
        {!everything && (
          <button type="button" class="big ghost" onClick={() => open({ kind: 'add' })}>
            <Icon name="search" /> Buscar música
          </button>
        )}
      </div>
      <p class="version">{versions()}</p>
    </main>
  )
}
