import { useSignal, useSignalEffect } from '@preact/signals'
import { useEffect, useLayoutEffect } from 'preact/hooks'
import type { Booth } from '../app/booth.ts'
import type { Listener } from '../app/listener.ts'
import type { Tape } from '../app/tape.ts'
import { Icon } from './bits/Icon.tsx'
import word from './brand/word.svg'
import { Dock } from './Dock.tsx'
import { AddSheet } from './panels/AddSheet.tsx'
import { JointSheet } from './panels/JointSheet.tsx'
import { SaveSheet } from './panels/SaveSheet.tsx'
import { SongSheet } from './panels/SongSheet.tsx'
import { SourcesSheet } from './panels/SourcesSheet.tsx'
import { TouchSheet } from './panels/TouchSheet.tsx'
import { open, sheet } from './sheets.ts'
import { SetList } from './set/SetList.tsx'
import { Stage } from './stage/Stage.tsx'
import { Welcome } from './Welcome.tsx'

export function App({ booth, tape, listener }: { booth: Booth; tape: Tape; listener: Listener }) {
  const empty = booth.songs.value.length === 0
  const dropping = useFileDrop((files) => void take(booth, files))
  useEffect(() => shortcuts(booth), [])
  // The first songs bring another page. It opens at its top, however far down the finger had taken the one before.
  useLayoutEffect(() => scrollTo(0, 0), [empty])
  return (
    <div class={empty ? 'app empty' : 'app'}>
      {!empty && (
        <header class="top">
          <h1>
            <img src={word} alt="Bagracho DJ" width="112" height="34" />
          </h1>
          <button type="button" class="pill" onClick={() => open({ kind: 'add' })}>
            <Icon name="plus" size={20} /> Sumar
          </button>
          <button type="button" class="round quiet" onClick={() => open({ kind: 'touch' })} aria-label="Ajustes">
            <Icon name="dials" />
          </button>
        </header>
      )}
      {empty ? (
        <Welcome booth={booth} />
      ) : (
        <main class="floor">
          <Stage booth={booth} />
          <SetList booth={booth} />
        </main>
      )}
      {!empty && <Dock booth={booth} />}
      <Panels booth={booth} tape={tape} listener={listener} />
      <Notice booth={booth} />
      <p id="said" class="unseen" role="status" />
      {dropping && (
        <div class="drop" aria-hidden="true">
          <p>Soltalos, que los agarra</p>
        </div>
      )}
    </div>
  )
}

function Panels({ booth, tape, listener }: { booth: Booth; tape: Tape; listener: Listener }) {
  const what = sheet.value
  switch (what?.kind) {
    case 'add':
      return <AddSheet key={what.text} booth={booth} listener={listener} text={what.text} />
    case 'sources':
      return <SourcesSheet key={what.plugin} booth={booth} plugin={what.plugin} />
    case 'touch':
      return <TouchSheet booth={booth} />
    case 'save':
      return <SaveSheet booth={booth} tape={tape} />
    case 'song':
      return <SongSheet booth={booth} id={what.id} />
    case 'joint':
      return <JointSheet key={`${what.from}>${what.to}`} booth={booth} from={what.from} to={what.to} />
    default:
      return null
  }
}

/** One line at a time, gone by itself: which source answered, what could not be read. */
function Notice({ booth }: { booth: Booth }) {
  useSignalEffect(() => {
    if (booth.notice.value === null) return
    const t = setTimeout(() => (booth.notice.value = null), 6000)
    return () => clearTimeout(t)
  })
  return (
    <div class="notice" role="status">
      {booth.notice.value && <p>{booth.notice.value}</p>}
    </div>
  )
}

/** Files from anywhere: the button, or dropped on the page. */
export async function take(booth: Booth, files: File[]): Promise<void> {
  if (files.length === 0) return
  const { tunes, refused } = await booth.library.addFiles(files)
  booth.add(tunes)
  booth.library.keep(tunes.map((t) => t.id))
  if (refused.length === 1) booth.notice.value = `${refused[0].name}: ${refused[0].why}`
  else if (refused.length > 1)
    booth.notice.value = `Dejé afuera ${refused.length} archivos. El primero, ${refused[0].name}: ${refused[0].why}`
}

function useFileDrop(onFiles: (files: File[]) => void): boolean {
  const over = useSignal(false)
  useEffect(() => {
    let depth = 0
    const has = (e: DragEvent) => e.dataTransfer?.types.includes('Files')
    const enter = (e: DragEvent) => {
      if (has(e)) over.value = ++depth > 0
    }
    const leave = (e: DragEvent) => {
      if (has(e)) over.value = --depth > 0
    }
    const stay = (e: DragEvent) => {
      if (has(e)) e.preventDefault()
    }
    const drop = (e: DragEvent) => {
      if (!has(e)) return
      e.preventDefault()
      depth = 0
      over.value = false
      onFiles([...e.dataTransfer!.files])
    }
    addEventListener('dragenter', enter)
    addEventListener('dragleave', leave)
    addEventListener('dragover', stay)
    addEventListener('drop', drop)
    return () => {
      removeEventListener('dragenter', enter)
      removeEventListener('dragleave', leave)
      removeEventListener('dragover', stay)
      removeEventListener('drop', drop)
    }
  }, [])
  return over.value
}

/** Space plays and stops, as in every player, unless something else would use it. */
function shortcuts(booth: Booth): () => void {
  const key = (e: KeyboardEvent) => {
    if (e.code !== 'Space' || e.repeat || booth.songs.value.length === 0) return
    if ((e.target as Element).closest('button, input, textarea, select, a, dialog, [role=slider]')) return
    e.preventDefault()
    void (booth.playing.value ? booth.pause() : booth.play())
  }
  addEventListener('keydown', key)
  return () => removeEventListener('keydown', key)
}
