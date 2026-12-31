import { render } from 'preact'
import { Booth } from './app/booth.ts'
import { looseFiles } from './app/looseFiles.ts'
import { lockScreen } from './app/lockScreen.ts'
import { Tape } from './app/tape.ts'
import { App } from './ui/App.tsx'
import './ui/app.css'

const booth = new Booth(looseFiles())
Object.assign(window, { booth })
lockScreen(booth, new URL('icon-512.png', document.baseURI).href)
render(<App booth={booth} tape={new Tape(booth)} />, document.getElementById('app')!)

// After everything else, so that keeping the app does not compete with starting it.
if (import.meta.env.PROD && 'serviceWorker' in navigator) addEventListener('load', () => setTimeout(() => void navigator.serviceWorker.register(new URL('sw.js', document.baseURI)).catch(() => {}), 1500))
