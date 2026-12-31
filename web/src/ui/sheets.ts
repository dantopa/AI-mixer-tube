import { signal } from '@preact/signals'

/** The panel that is open over the app, if any. */
export type Open =
  | { kind: 'add' }
  | { kind: 'touch' }
  | { kind: 'save' }
  | { kind: 'sources' }
  | { kind: 'song'; id: string }
  | { kind: 'joint'; from: string; to: string }

export const sheet = signal<Open | null>(null)

export const open = (what: Open) => (sheet.value = what)
export const close = () => (sheet.value = null)
