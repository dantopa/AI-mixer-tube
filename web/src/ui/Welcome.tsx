import type { Booth } from '../app/booth.ts'
import { take } from './App.tsx'
import { FileButton } from './bits/FileButton.tsx'
import { Icon } from './bits/Icon.tsx'
import face from './brand/face.svg'
import left from './brand/whisker-left.svg'
import right from './brand/whisker-right.svg'
import word from './brand/word.svg'
import { open } from './sheets.ts'

/** The first thing anybody sees: who he is, what he does, and the one button that matters. */
export function Welcome({ booth }: { booth: Booth }) {
  return (
    <main class="welcome">
      <div class="mascot" aria-hidden="true">
        <img class="m-face" src={face} alt="" />
        <img class="m-left" src={left} alt="" />
        <img class="m-right" src={right} alt="" />
      </div>
      <img class="m-word" src={word} alt="Bagracho DJ" width="372" height="114" />
      <h1>
        <span>Tirale temas.</span> <span>Él los engancha.</span>
      </h1>
      <p>Los escucha, los ordena y los mezcla en el uno. Todo pasa en tu aparato: tu música no se sube a ningún lado.</p>
      <div class="welcome-do">
        <FileButton class="big" onFiles={(f) => void take(booth, f)}>
          <Icon name="folder" /> Elegir temas
        </FileButton>
        <button type="button" class="big ghost" onClick={() => open({ kind: 'add' })}>
          <Icon name="search" /> Buscar música
        </button>
      </div>
    </main>
  )
}
