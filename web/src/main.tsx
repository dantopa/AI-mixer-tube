import { render } from 'preact'
import { Booth, type Shelf } from './app/booth.ts'

const files = new Map<string, File>()
const shelf: Shelf = { bytes: async (id) => files.get(id)!.arrayBuffer() }
const booth = new Booth(shelf)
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
        onChange={(e) => {
          const list = [...(e.currentTarget.files ?? [])]
          for (const f of list) files.set(f.name, f)
          booth.add(list.map((f) => ({ id: f.name, title: f.name, artist: '' })))
        }}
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
