// Goes before every plugin, in its own worker: proves that the cage holds, loads the plugin's code and speaks for it.
// Plain JavaScript, without imports: this very text is what is sent into the cage. Checked by `npx tsc -p plugins`.

/** @typedef {import('../wire.ts').ToPlugin} ToPlugin */
/** @typedef {import('../wire.ts').FromPlugin} FromPlugin */
/** @typedef {import('../../errors.ts').SourceErrorCode} Code */

onmessage = ({ ports: [port] }) => {
  /** @type {import('../wire.ts').Method[]} */
  const METHODS = ['connect', 'search', 'similar', 'scan', 'getPlayable']
  /** @type {Code[]} */
  const CODES = ['unauthorised', 'unavailable', 'rate-limited', 'offline', 'unsupported-format', 'timeout', 'broken']
  /** Milliseconds between two notices of how far a download is. */
  const PROGRESS_EVERY = 200

  /** Calls under way. @type {Map<number, AbortController>} */
  const calls = new Map()
  /** What the plugin exports: anything at all. @type {any} */
  let plugin
  let settings = {}
  /** The last address the policy stopped. @type {string | null} */
  let stopped = null
  addEventListener('securitypolicyviolation', (e) => (stopped = /** @type {any} */ (e).blockedURI || 'something'))

  const say = (/** @type {FromPlugin} */ message, /** @type {Transferable[]} */ transfer = []) => port.postMessage(message, transfer)
  const sleep = (/** @type {number} */ ms) => new Promise((done) => setTimeout(done, ms))
  /** The browser tells about a stopped request a moment after refusing it. */
  const wasStopped = async (/** @type {number} */ patience) => {
    for (let waited = 0; stopped === null && waited < patience; waited += 10) await sleep(10)
    return stopped !== null
  }

  /** @type {{ [T in ToPlugin['type']]: (m: Extract<ToPlugin, { type: T }>) => unknown }} */
  const orders = {
    async probe({ address }) {
      const through = await fetch(address, { mode: 'no-cors', cache: 'no-store' }).then(
        () => true,
        () => false,
      )
      const seen = !through && (await wasStopped(300))
      say({ type: 'probed', through, stopped: seen, caged: self.origin === 'null' && !('RTCPeerConnection' in self) })
    },

    async load({ code, settings: given }) {
      settings = Object.freeze({ ...given })
      const address = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }))
      try {
        plugin = (await import(address)).default
        if (typeof plugin?.getPlayable !== 'function') throw new Error('its default export has no getPlayable')
        say({ type: 'loaded', methods: METHODS.filter((m) => typeof plugin[m] === 'function') })
      } catch (e) {
        say({ type: 'refused', detail: messageOf(e) })
      } finally {
        URL.revokeObjectURL(address)
      }
    },

    async call({ call, method, args, extra, patience }) {
      const stop = new AbortController()
      calls.set(call, stop)
      /** @type {number | undefined} */
      let clock
      const wind = () => {
        clearTimeout(clock)
        clock = setTimeout(() => stop.abort(new DOMException('It took too long', 'TimeoutError')), patience)
      }
      wind()
      let told = -Infinity
      /** @type {import('../../../../plugins/sdk').Context} */
      const context = {
        ...extra,
        settings,
        signal: stop.signal,
        progress(received, total) {
          wind()
          const now = performance.now()
          if (now - told < PROGRESS_EVERY) return
          told = now
          say({ type: 'progress', call, received, total })
        },
        fail: (code, detail, more) => Object.assign(new Error(detail), { code, ...more }),
      }
      stopped = null
      try {
        const { value, transfer } = await packed(await plugin[method](...args, context))
        say({ type: 'answer', call, value }, transfer)
      } catch (e) {
        say({ type: 'failure', call, ...(await explained(e)) })
      } finally {
        clearTimeout(clock)
        calls.delete(call)
      }
    },

    cancel({ call }) {
      calls.get(call)?.abort()
    },
  }

  /** Bytes travel as a buffer that moves house instead of being copied. */
  async function packed(/** @type {any} */ value) {
    if (value?.kind !== 'blob' || !(value.blob instanceof Blob)) return { value, transfer: [] }
    const bytes = await value.blob.arrayBuffer()
    return { value: { kind: 'blob', mimeType: value.mimeType || value.blob.type, bytes }, transfer: [bytes] }
  }

  /** @returns {Promise<{ code: Code, detail: string, words?: string, retryAfterMs?: number }>} */
  async function explained(/** @type {any} */ e) {
    const detail = messageOf(e)
    if (CODES.includes(e?.code)) return { code: e.code, detail, words: e.words, retryAfterMs: e.retryAfterMs }
    if (e?.name === 'TimeoutError') return { code: 'timeout', detail }
    // fetch() says the same for a dead network, a server without CORS and an address the policy stopped.
    if (e instanceof TypeError && /fetch|network|load failed/i.test(detail)) {
      if (await wasStopped(50)) return { code: 'broken', detail: `it tried to reach ${stopped}, which nobody approved` }
      return { code: 'offline', detail }
    }
    return { code: 'broken', detail: `${e?.name ?? 'Error'}: ${detail}` }
  }

  const messageOf = (/** @type {any} */ e) => String(e?.message ?? e)

  port.onmessage = ({ data }) => orders[/** @type {ToPlugin} */ (data).type]?.(data)
}
