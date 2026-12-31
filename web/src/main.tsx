import { render } from 'preact'
import { Booth } from './app/booth.ts'
import { looseFiles } from './app/looseFiles.ts'

const booth = new Booth(looseFiles())
Object.assign(window, { booth })

function App() {
  const plan = booth.plan.value
  const now = booth.now.value
  return (
    <main>
      <input
        type="file"
        multiple
        accept="audio/*"
        onChange={async (e) => booth.add((await booth.library.addFiles([...(e.currentTarget.files ?? [])])).tunes)}
      />
      <button onClick={() => (booth.playing.value ? booth.pause() : booth.play())}>{booth.playing.value ? 'pausa' : 'play'}</button>
      <button onClick={() => booth.mixNow()}>ya</button>
      <pre>{JSON.stringify(now, null, 1)}</pre>
      <ol>
        {booth.songs.value.map((s, i) => {
          const h = booth.hearing.value.get(s.id)
          return (
            <li key={s.id}>
              {s.title} {h?.state} {h?.state === 'listening' ? h.share.toFixed(2) : ''} {h?.state === 'ready' ? `${h.analysis.grid.bpm.toFixed(1)}` : ''} {plan?.transitions[i]?.style}
            </li>
          )
        })}
      </ol>
    </main>
  )
}

render(<App />, document.getElementById('app')!)
