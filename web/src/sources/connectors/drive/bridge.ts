import { SourceError } from '../../errors.ts'
import { channelName, HERE_EVERY_MS, LOST_AFTER, type FromBridge, type PickedFile, type ToBridge } from './line.ts'

export interface GoogleKeys {
  clientId: string
  apiKey: string
  /** Number of the Google Cloud project: without it, choosing a file does not give access to it. */
  appId: string
}

export interface Crossing {
  token: string
  expiresInSec: number
  /** Only when asked for songs. */
  files: PickedFile[]
}

export type Cross = (want: 'token' | 'songs', keys: GoogleKeys, signal?: AbortSignal) => Promise<Crossing | null>

/** Lets go of the crossing under way. There is only one window: asking again means that the other one is of no use. */
let letGo: (() => void) | null = null

/**
 * Opens the bridge page and waits for what it brings back; null when the person closed it or said no. It has to be called
 * from a tap, and opens the window before anything else, or the browser takes it for an advertisement.
 */
export const cross: Cross = (want, keys, signal) => {
  letGo?.()
  const nonce = crypto.randomUUID()
  const line = new BroadcastChannel(channelName(nonce))
  const page = new URL('connect.html', document.baseURI)
  page.hash = nonce
  const opened = window.open(page, '', 'popup,width=720,height=640')
  if (!opened) {
    line.close()
    return Promise.reject(
      new SourceError('unauthorised', 'the browser blocked the window', {
        words: 'no pudo abrir su ventana: el navegador la frenó. Dejalo abrir ventanas y probá de nuevo',
      }),
    )
  }
  return new Promise((resolve, reject) => {
    // Counted in beats and not in time: a phone may put this page to sleep for minutes, and it wakes up before the news does.
    let silent = 0
    let patience = LOST_AFTER.here
    let token: { token: string; expiresInSec: number } | null = null
    const say = (m: ToBridge) => line.postMessage(m)
    const finish = (end: () => void) => {
      clearInterval(watch)
      letGo = null
      signal?.removeEventListener('abort', aborted)
      say({ type: 'thanks' })
      line.close()
      end()
    }
    const aborted = () => finish(() => reject(signal!.reason))
    const watch = setInterval(() => {
      if (++silent > patience) finish(() => resolve(null))
    }, HERE_EVERY_MS)
    letGo = () => finish(() => resolve(null))
    signal?.addEventListener('abort', aborted)
    let asked = false
    line.onmessage = ({ data }: MessageEvent<FromBridge>) => {
      silent = 0
      switch (data.type) {
        case 'here':
          patience = data.away ? LOST_AFTER.away : LOST_AFTER.here
          if (!asked) say({ type: 'ask', want, ...keys })
          asked = true
          break
        case 'token':
          token = { token: data.token, expiresInSec: data.expiresInSec }
          if (want === 'token') finish(() => resolve({ ...token!, files: [] }))
          break
        case 'songs':
          if (token) finish(() => resolve({ ...token!, files: data.files }))
          break
        case 'gave-up':
          // Without songs, but the permission may already have been given.
          if (data.why === 'failed') finish(() => reject(new SourceError('broken', data.detail ?? 'the bridge failed')))
          else finish(() => resolve(token && { ...token, files: [] }))
      }
    }
  })
}
