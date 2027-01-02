import type { Booth } from '../app/booth.ts'
import { sheet } from '../ui/sheets.ts'

/** Milliseconds after opening in which the page may still be changed for a newer one: later, somebody is using it. */
const JUST_OPENED = 45_000

/**
 * Keeps the app in this browser. A newer one that arrives while this has just been opened, with no music and nothing on top,
 * takes its place at once; otherwise, on the next visit.
 */
export async function keepUp(booth: Booth): Promise<void> {
  const { serviceWorker } = navigator
  const updating = serviceWorker.controller !== null
  const idle = () => performance.now() < JUST_OPENED && !booth.playing.value && !sheet.value
  const kept = await serviceWorker.register(new URL('sw.js', document.baseURI))
  if (!updating) return
  let asked = false
  serviceWorker.addEventListener('controllerchange', () => asked && !booth.playing.value && location.reload())
  const change = () => {
    if (!kept.waiting || !idle()) return
    asked = true
    kept.waiting.postMessage('now')
  }
  const watch = (next: ServiceWorker | null) => next?.addEventListener('statechange', change)
  watch(kept.installing)
  kept.addEventListener('updatefound', () => watch(kept.installing))
  change()
}
