import { isLink } from '../app/library.ts'
import { open, type Open } from './sheets.ts'

/**
 * What the app was opened for, when it was not just to open it. `#sumar=<address>` is a program that wants to be one of its
 * sources; `?text=`, something shared with it from another app (`share_target` in the manifest).
 */
export function errandOf(address: URL): Open | null {
  const plugin = new URLSearchParams(address.hash.slice(1)).get('sumar')
  if (plugin) return { kind: 'sources', plugin }
  // Every app fills these in its own way: the link may come in any of them, with words around it.
  const shared = ['url', 'text', 'title'].flatMap((name) => address.searchParams.get(name) || [])
  const text = shared.find(isLink) ?? shared[0]
  return text ? { kind: 'add', text: /https?:\/\/\S+/i.exec(text)?.[0] ?? text } : null
}

/** Attends to the one the page was opened with, and to those that come while it is open. */
export function attendErrands(): void {
  const attend = (address: string): boolean => {
    const errand = errandOf(new URL(address))
    if (errand) open(errand)
    return errand !== null
  }
  const here = () => {
    // Out of the address bar: loading the page again is not asking for it again.
    if (attend(location.href)) history.replaceState(null, '', new URL('./', document.baseURI))
  }
  here()
  addEventListener('hashchange', here)
  // The service worker asks who takes what was shared, instead of loading the page again (see `offline/worker.js`). Only the
  // installed app does: it is its window that was called to the front.
  navigator.serviceWorker?.addEventListener('message', ({ data, ports: [port] }) => {
    if (typeof data?.errand !== 'string') return
    port?.postMessage(matchMedia('(display-mode: standalone)').matches && attend(data.errand))
  })
}
