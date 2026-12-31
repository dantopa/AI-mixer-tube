import { httpError, SourceError } from '../errors.ts'

/** Silence longer than this means nobody is coming. Slow is fine; quiet is not. */
const PATIENCE_MS = 20_000

/**
 * Fires with the caller's signal, or when [alive] has not been called for [ms]. A song may take a minute to arrive on a
 * bad line, so what is limited is the silence, not the whole.
 */
export function impatient(signal: AbortSignal | undefined, ms = PATIENCE_MS): { signal: AbortSignal; alive: () => void; done: () => void } {
  const stalled = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const done = () => clearTimeout(timer)
  const alive = () => {
    done()
    timer = setTimeout(() => stalled.abort(new DOMException(`nothing arrived for ${ms / 1000} s`, 'TimeoutError')), ms)
  }
  alive()
  return { signal: signal ? AbortSignal.any([signal, stalled.signal]) : stalled.signal, alive, done }
}

export interface DownloadOptions {
  signal?: AbortSignal
  headers?: Record<string, string>
  onProgress?: (received: number, total?: number) => void
  /** Used for the progress when the server does not say. */
  sizeBytes?: number
  fetch?: typeof fetch
  patienceMs?: number
}

/** All the bytes at [url]. Errors name the host and nothing else: addresses may carry somebody's credentials. */
export async function download(
  url: string,
  { signal, headers, onProgress, sizeBytes, fetch = globalThis.fetch, patienceMs }: DownloadOptions = {},
): Promise<Blob> {
  const { host } = new URL(url, globalThis.location?.href)
  const wait = impatient(signal, patienceMs)
  try {
    const response = await fetch(url, { signal: wait.signal, headers })
    const failure = httpError(response, host)
    if (failure) throw failure
    const total = Number(response.headers.get('content-length')) || sizeBytes
    const parts: Uint8Array<ArrayBuffer>[] = []
    let received = 0
    const reader = response.body?.getReader()
    for (let part = await reader?.read(); part && !part.done; part = await reader?.read()) {
      wait.alive()
      parts.push(part.value)
      received += part.value.length
      onProgress?.(received, total)
    }
    if (received === 0) throw new SourceError('broken', `${host} answered with nothing inside`)
    return new Blob(parts, { type: response.headers.get('content-type') ?? '' })
  } finally {
    wait.done()
  }
}

/** Names bytes by what they are: the same file has the same name wherever it came from, and any other file another. */
export async function nameOf(bytes: ArrayBuffer): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return `a_${[...digest.subarray(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('')}`
}
