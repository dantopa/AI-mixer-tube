import type { SourceErrorCode } from '../errors.ts'
import { tidy } from './tidy.ts'

/** What the app and the worker inside the cage say to each other. The app never trusts what it hears: see `readMessage`. */

export type Method = 'connect' | 'search' | 'similar' | 'scan' | 'getPlayable'

export type ToPlugin =
  /** Before any code of the plugin: try to reach this address, which the cage forbids. */
  | { type: 'probe'; address: string }
  | { type: 'load'; code: string; settings: Record<string, string> }
  /** [patience]: milliseconds of silence after which the plugin's own signal fires, a little before the app gives up. */
  | { type: 'call'; call: number; method: Method; args: unknown[]; extra?: { purpose: 'deck' | 'listen' }; patience: number }
  | { type: 'cancel'; call: number }

export type FromPlugin =
  | { type: 'probed'; through: boolean; stopped: boolean; caged: boolean }
  | { type: 'loaded'; methods: Method[] }
  /** Its code failed to start. */
  | { type: 'refused'; detail: string }
  | { type: 'answer'; call: number; value: unknown }
  | { type: 'failure'; call: number; code: SourceErrorCode; detail: string; words?: string; retryAfterMs?: number }
  | { type: 'progress'; call: number; received: number; total?: number }

export const METHODS: readonly Method[] = ['connect', 'search', 'similar', 'scan', 'getPlayable']
const CODES: readonly SourceErrorCode[] = [
  'unauthorised',
  'unavailable',
  'rate-limited',
  'offline',
  'unsupported-format',
  'timeout',
  'broken',
]

const amount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0

/** A message from the cage, or null when it is not one of ours. An answer's value is checked later, by whoever asked. */
export function readMessage(data: unknown): FromPlugin | null {
  if (typeof data !== 'object' || data === null) return null
  const m = data as Record<string, unknown>
  switch (m.type) {
    case 'probed':
      return { type: 'probed', through: m.through !== false, stopped: m.stopped === true, caged: m.caged === true }
    case 'loaded':
      return Array.isArray(m.methods) ? { type: 'loaded', methods: METHODS.filter((k) => (m.methods as unknown[]).includes(k)) } : null
    case 'refused':
      return { type: 'refused', detail: brief(m.detail) }
    case 'answer':
      return amount(m.call) ? { type: 'answer', call: m.call, value: m.value } : null
    case 'failure': {
      const code = CODES.find((c) => c === m.code)
      if (!amount(m.call) || !code) return null
      return {
        type: 'failure',
        call: m.call,
        code,
        detail: brief(m.detail),
        ...(typeof m.words === 'string' && tidy(m.words) && { words: tidy(m.words).slice(0, 200) }),
        ...(amount(m.retryAfterMs) && { retryAfterMs: Math.min(m.retryAfterMs, 3_600_000) }),
      }
    }
    case 'progress':
      return amount(m.call) && amount(m.received)
        ? { type: 'progress', call: m.call, received: m.received, ...(amount(m.total) && { total: m.total }) }
        : null
    default:
      return null
  }
}

/** For the log: short, one line. */
export const brief = (v: unknown): string =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .slice(0, 300)
