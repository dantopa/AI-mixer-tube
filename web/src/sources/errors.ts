import type { SourceId } from './contract.ts'

export type SourceErrorCode =
  | 'unauthorised'
  /** The source does not have it, or not any more. */
  | 'unavailable'
  | 'rate-limited'
  | 'offline'
  | 'unsupported-format'
  /** It did not answer in time. */
  | 'timeout'
  /** It answered something that does not follow the contract, or crashed. */
  | 'broken'

/** What went wrong with a source, in terms the app can act on. `detail` is for the log: it never carries a secret. */
export class SourceError extends Error {
  readonly code: SourceErrorCode
  readonly sourceId: SourceId | undefined
  /** When it makes sense to try again. */
  readonly retryAfterMs: number | undefined
  /** What to tell the person ("Drive: ...") when there is something better to say than what the code says. */
  readonly words: string | undefined

  constructor(
    code: SourceErrorCode,
    detail: string,
    options: { sourceId?: SourceId; retryAfterMs?: number; words?: string; cause?: unknown } = {},
  ) {
    super(detail, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'SourceError'
    this.code = code
    this.sourceId = options.sourceId
    this.retryAfterMs = options.retryAfterMs
    this.words = options.words
  }

  /** The same failure, saying which source it came from. */
  from(sourceId: SourceId): SourceError {
    return this.sourceId === sourceId
      ? this
      : new SourceError(this.code, this.message, { sourceId, retryAfterMs: this.retryAfterMs, words: this.words, cause: this.cause })
  }
}

export const isAbort = (e: unknown): boolean => e instanceof DOMException && e.name === 'AbortError'

/** Whatever a connector threw, as a `SourceError`. The caller's cancellation is not a failure and goes through untouched. */
export function asSourceError(e: unknown, sourceId?: SourceId): SourceError {
  if (e instanceof SourceError) return sourceId ? e.from(sourceId) : e
  if (e instanceof DOMException && e.name === 'TimeoutError')
    return new SourceError('timeout', 'it did not answer in time', { sourceId, cause: e })
  // fetch() reports every network-level failure, CORS included, as a TypeError without details.
  if (e instanceof TypeError && /fetch|network|load failed/i.test(e.message))
    return new SourceError('offline', e.message, { sourceId, cause: e })
  return new SourceError('broken', e instanceof Error ? `${e.name}: ${e.message}` : String(e), { sourceId, cause: e })
}

/** The failure behind an HTTP answer, or null when it was fine. */
export function httpError(response: { status: number; headers: Headers }, what: string): SourceError | null {
  const { status } = response
  if (status >= 200 && status < 300) return null
  const detail = `${what} answered ${status}`
  if (status === 401 || status === 403) return new SourceError('unauthorised', detail)
  if (status === 429 || status === 503) return new SourceError('rate-limited', detail, { retryAfterMs: retryAfter(response.headers) })
  // It fell over: that says nothing about whether it has the song.
  if (status >= 500) return new SourceError('broken', detail)
  return new SourceError('unavailable', detail)
}

function retryAfter(headers: Headers): number | undefined {
  const value = headers.get('retry-after')
  if (!value) return undefined
  const seconds = Number(value)
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000)
  const date = Date.parse(value)
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now())
}

/** A signal that fires with the caller's, or after [ms] with a `TimeoutError`. */
export function withTimeout(ms: number, signal?: AbortSignal): AbortSignal {
  const timer = AbortSignal.timeout(ms)
  return signal ? AbortSignal.any([signal, timer]) : timer
}

/** Rejects as soon as [signal] fires, even when [work] does not listen to it (somebody else's code may not). */
export function racing<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason)
    signal.addEventListener('abort', stop, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop))
  })
}
