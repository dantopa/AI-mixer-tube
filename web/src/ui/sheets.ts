import { signal } from '@preact/signals'

/** The panel that is open over the app, if any. */
export type Open =
  /** [text]: something to look for right away. */
  | { kind: 'add'; text?: string }
  | { kind: 'touch' }
  | { kind: 'save' }
  /** [plugin]: address of one that asks to be added. */
  | { kind: 'sources'; plugin?: string }
  | { kind: 'song'; id: string }
  | { kind: 'joint'; from: string; to: string }

export const sheet = signal<Open | null>(null)

export const open = (what: Open) => (sheet.value = what)
export const close = () => (sheet.value = null)
