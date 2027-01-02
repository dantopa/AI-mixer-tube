import { render } from 'preact'
import { Booth } from './app/booth.ts'
import { Listener } from './app/listener.ts'
import { lockScreen } from './app/lockScreen.ts'
import { Tape } from './app/tape.ts'
import { openLibrary } from './sources/index.ts'
import { App } from './ui/App.tsx'
import './ui/app.css'
import { guardBack } from './ui/back.ts'
import { keepUp } from './offline/keepUp.ts'
import { attendErrands } from './ui/errands.ts'

/** A function, and not awaits at the top of the module: Safari before 27 runs whatever imports it without waiting for them. */
async function start(): Promise<Booth> {
  const booth = new Booth(await openLibrary())
  Object.assign(window, { booth })
  await booth.restore()
  lockScreen(booth, new URL('icon-512.png', document.baseURI).href)
  const app = document.getElementById('app')!
  // Whatever index.html may have said there, it did start.
  app.replaceChildren()
  render(<App booth={booth} tape={new Tape(booth)} listener={new Listener(booth)} />, app)
  attendErrands(booth.library)
  guardBack(booth)
  return booth
}

// If it cannot, index.html says so.
const started = start()

// After everything else, so that keeping the app does not compete with starting it. Not inside somebody else's page: there is
// nothing to install there, and most frames do not allow it.
if (import.meta.env.PROD && 'serviceWorker' in navigator && window.parent === window) {
  const keep = () => setTimeout(() => void started.then(keepUp).catch(() => {}), 1500)
  if (document.readyState === 'complete') keep()
  else addEventListener('load', keep)
}
