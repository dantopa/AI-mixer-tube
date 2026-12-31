import { render } from 'preact'
import { Booth } from './app/booth.ts'
import { Listener } from './app/listener.ts'
import { lockScreen } from './app/lockScreen.ts'
import { Tape } from './app/tape.ts'
import { openLibrary } from './sources/index.ts'
import { App } from './ui/App.tsx'
import './ui/app.css'

const booth = new Booth(await openLibrary())
Object.assign(window, { booth })
await booth.restore()
lockScreen(booth, new URL('icon-512.png', document.baseURI).href)
render(<App booth={booth} tape={new Tape(booth)} listener={new Listener(booth)} />, document.getElementById('app')!)

// After everything else, so that keeping the app does not compete with starting it. Not inside somebody else's page: there is
// nothing to install there, and most frames do not allow it.
if (import.meta.env.PROD && 'serviceWorker' in navigator && window.parent === window) {
  const keep = () => setTimeout(() => void navigator.serviceWorker.register(new URL('sw.js', document.baseURI)).catch(() => {}), 1500)
  if (document.readyState === 'complete') keep()
  else addEventListener('load', keep)
}
