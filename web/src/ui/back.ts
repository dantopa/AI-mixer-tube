import { effect, signal } from '@preact/signals'
import type { Booth } from '../app/booth.ts'
import { sheet } from './sheets.ts'

/** Milliseconds after the warning in which "back" is for real. */
const MEANS_IT = 3000

/**
 * On Android "back" closes the app, and the music with it. A finger too close to the edge must not end the party: with music
 * on, the first one only says so. A panel open over the app takes its own, as always.
 */
export function guardBack(booth: Booth): void {
  if (!('CloseWatcher' in window) || !/Android/.test(navigator.userAgent)) return
  const warned = signal(false)
  effect(() => {
    if (!booth.playing.value || sheet.value || warned.value) return
    const guard = new CloseWatcher()
    guard.onclose = () => {
      booth.notice.value = 'Atrás otra vez para salir'
      warned.value = true
      setTimeout(() => (warned.value = false), MEANS_IT)
    }
    return () => guard.destroy()
  })
}
