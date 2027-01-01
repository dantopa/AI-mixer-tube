import frameCode from './cage/frame.js?raw'
import workerCode from './cage/worker.js?raw'
import { MAY_ASK } from './home.ts'
import { isAtHome } from './hosts.ts'
import type { FromPlugin, ToPlugin } from './wire.ts'

/** A line to a plugin, whatever is at the other end. The tests of the connector put something of their own there. */
export interface Line {
  send(message: ToPlugin): void
  /** Ends it at once, even in the middle of an endless loop. */
  kill(): void
  /** An address the cage must not let through, although it answers. */
  readonly forbidden: string
}

export type OpenLine = (hosts: readonly string[], onMessage: (data: unknown) => void) => Line

/**
 * Where a plugin runs: a worker, inside a sandboxed frame, inside this page.
 *
 *  - The sandbox gives it an origin of its own that is nobody's: no cookies, no storage, no access to the page.
 *  - The policy lets it talk to the approved hosts and to nobody else, redirections included. It is written by us, in the
 *    frame's own document, and the worker inherits it.
 *  - The worker takes away what a policy does not cover (WebRTC, navigation) and keeps an endless loop off the page's thread.
 */
export const openCage: OpenLine = (hosts, onMessage) => {
  const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))))
  const policy = `default-src 'none'; script-src 'nonce-${nonce}' blob:; worker-src blob:; connect-src ${hosts.join(' ') || "'none'"}`
  const frame = document.createElement('iframe')
  frame.setAttribute('sandbox', 'allow-scripts')
  // Reaching the person's own network needs their permission; without this the frame may not even ask.
  if (hosts.some(isAtHome)) frame.setAttribute('allow', MAY_ASK)
  frame.hidden = true
  frame.srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="${policy}"><script nonce="${nonce}">${frameCode}</script>`

  const { port1, port2 } = new MessageChannel()
  port1.onmessage = ({ data }) => onMessage(data)
  // Its origin is nobody's, so it cannot be named; nothing of the plugin runs in the frame to overhear this.
  frame.onload = () => frame.contentWindow?.postMessage(workerCode, '*', [port2])
  document.body.append(frame)
  return {
    send: (message) => port1.postMessage(message),
    kill: () => {
      port1.close()
      frame.remove()
    },
    forbidden: new URL('a-request-that-must-not-get-out', location.href).href,
  }
}

/**
 * Whether the cage held when it was tried. Browsers say so with an event; where they do not, the request failing inside
 * means something only if the same one works out here. Throws when there is no way to tell: without a network, none does.
 */
export async function holds(probed: Extract<FromPlugin, { type: 'probed' }>, forbidden: string): Promise<boolean> {
  if (probed.through || !probed.caged) return false
  if (!probed.stopped) await fetch(forbidden, { mode: 'no-cors', cache: 'no-store' })
  return true
}
