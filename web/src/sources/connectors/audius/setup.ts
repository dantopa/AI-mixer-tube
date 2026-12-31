import { Audius } from './connector.ts'

/**
 * Mixing is on while developing and off in what the public gets, until Audius confirms in writing that their licence covers
 * it. The day they do, building with VITE_AUDIUS_MIX=on turns it on.
 */
export const audius = (): Audius => new Audius({ mix: import.meta.env.DEV || import.meta.env.VITE_AUDIUS_MIX === 'on' })
