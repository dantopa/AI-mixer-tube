import { channelName, HERE_EVERY_MS, SCOPE, type FromBridge, type PickedFile, type ToBridge } from './line.ts'

/** The script of `connect.html`: asks Google for permission, shows its file chooser, and tells the app what came out. */

interface TokenResponse {
  access_token?: string
  expires_in?: string | number
  error?: string
}

/** The few parts of Google's two libraries that this page uses. */
interface Google {
  accounts: {
    oauth2: {
      initTokenClient(o: {
        client_id: string
        scope: string
        callback: (r: TokenResponse) => void
        error_callback: (e: { type: string }) => void
      }): { requestAccessToken(o: { prompt: string }): void }
      hasGrantedAllScopes(r: TokenResponse, scope: string): boolean
    }
  }
  picker: {
    ViewId: { DOCS: string }
    DocsViewMode: { LIST: string }
    Feature: { MULTISELECT_ENABLED: string }
    Action: { PICKED: string; CANCEL: string }
    DocsView: new (id: string) => DocsView
    PickerBuilder: new () => PickerBuilder
  }
}
interface DocsView {
  setMimeTypes(types: string): DocsView
  setIncludeFolders(on: boolean): DocsView
  setMode(mode: string): DocsView
}
interface PickerBuilder {
  addView(v: DocsView): PickerBuilder
  enableFeature(f: string): PickerBuilder
  setOAuthToken(t: string): PickerBuilder
  setDeveloperKey(k: string): PickerBuilder
  setAppId(id: string): PickerBuilder
  setLocale(l: string): PickerBuilder
  setCallback(f: (r: { action: string; docs?: (PickedFile & { sizeBytes?: string | number })[] }) => void): PickerBuilder
  build(): { setVisible(on: boolean): void }
}
declare const google: Google
declare const gapi: { load(name: string, o: { callback: () => void; onerror: () => void }): void }

const TYPES = [
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/x-wav',
  'audio/flac',
  'audio/x-flac',
  'audio/mp4',
  'audio/x-m4a',
  'audio/aac',
  'audio/ogg',
  'audio/opus',
  'audio/aiff',
  'audio/x-aiff',
  'video/mp4',
  'video/quicktime',
]

const title = document.getElementById('title')!
const text = document.getElementById('text')!
const go = document.getElementById('go') as HTMLButtonElement

const line = new BroadcastChannel(channelName(location.hash.slice(1)))
let ask: Extract<ToBridge, { type: 'ask' }> | null = null
let over = false
/** Google's window is open. */
let away = false

const say = (m: FromBridge) => line.postMessage(m)
const tell = (heading: string, words: string, button?: string) => {
  title.textContent = heading
  text.textContent = words
  go.hidden = !button
  if (button) go.textContent = button
}

const here = () => say({ type: 'here', away })
const alive = setInterval(here, HERE_EVERY_MS)
here()

line.onmessage = ({ data }: MessageEvent<ToBridge>) => {
  if (data.type === 'thanks') {
    over = true
    clearInterval(alive)
    tell('Listo', 'Ya podés cerrar esta ventana y volver a Bagracho.')
    window.close()
  } else if (!ask) {
    ask = data
    if (data.want === 'token') tell('Renová el permiso de Drive', 'Dura una hora: es cosa de Google. Un toque y seguimos.', 'Renovar')
    void ready.then(
      () => (go.disabled = false),
      () => {},
    )
  }
}
// Closed by the person: the app stops waiting at once instead of finding out later.
addEventListener('pagehide', () => over || say({ type: 'gave-up', why: 'closed' }))
setTimeout(() => ask || tell('Esta página no hace nada sola', 'Bagracho la abre cuando le pedís temas de tu Drive. Entrá por ahí.'), 6000)

const load = (src: string) =>
  new Promise<void>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = src
    script.onload = () => resolve()
    script.onerror = () => reject(new Error(`could not load ${src}`))
    document.head.append(script)
  })

/** Both libraries are loaded before the tap: waiting for them after it would lose the right to open a window. */
const ready = Promise.all([
  load('https://accounts.google.com/gsi/client'),
  load('https://apis.google.com/js/api.js').then(
    () => new Promise<void>((callback, onerror) => gapi.load('picker', { callback, onerror })),
  ),
])
ready.catch(() => {
  tell('No pude hablar con Google', 'Fijate si hay internet, o si algún bloqueador no lo deja pasar.', 'Probar de nuevo')
  go.disabled = false
  go.onclick = () => location.reload()
})

go.onclick = () => {
  const { clientId } = ask!
  away = true
  here()
  google.accounts.oauth2
    .initTokenClient({
      client_id: clientId,
      scope: SCOPE,
      callback: (r) => {
        away = false
        granted(r)
      },
      // They closed Google's window: this one stays, in case it was a slip.
      error_callback: ({ type }) => {
        away = false
        if (type === 'popup_failed_to_open')
          tell('El navegador frenó la ventana', 'Dejá que esta página abra ventanas y probá otra vez.', 'Probar de nuevo')
      },
    })
    .requestAccessToken({ prompt: '' })
}

function granted(r: TokenResponse): void {
  if (!r.access_token || !google.accounts.oauth2.hasGrantedAllScopes(r, SCOPE)) {
    if (r.error && r.error !== 'access_denied') return say({ type: 'gave-up', why: 'failed', detail: `Google answered ${r.error}` })
    return say({ type: 'gave-up', why: 'denied' })
  }
  say({ type: 'token', token: r.access_token, expiresInSec: Number(r.expires_in ?? 3600) })
  if (ask!.want === 'songs') choose(r.access_token)
}

function choose(token: string): void {
  const { picker } = google
  // Without permission over the whole Drive there are no thumbnails: Google recommends the list.
  const view = new picker.DocsView(picker.ViewId.DOCS)
    .setMimeTypes(TYPES.join(','))
    .setIncludeFolders(true)
    .setMode(picker.DocsViewMode.LIST)
  new picker.PickerBuilder()
    .addView(view)
    .enableFeature(picker.Feature.MULTISELECT_ENABLED)
    .setOAuthToken(token)
    .setDeveloperKey(ask!.apiKey)
    .setAppId(ask!.appId)
    .setLocale('es-419')
    .setCallback(({ action, docs = [] }) => {
      if (action === picker.Action.CANCEL) say({ type: 'gave-up', why: 'closed' })
      if (action !== picker.Action.PICKED) return
      say({
        type: 'songs',
        files: docs.map(({ id, name, mimeType, sizeBytes, resourceKey }) => ({
          id,
          name,
          mimeType,
          ...(sizeBytes && { sizeBytes: Number(sizeBytes) }),
          ...(resourceKey && { resourceKey }),
        })),
      })
    })
    .build()
    .setVisible(true)
}
