import type { Capabilities, ConnectionStatus, MixBlock, SourceId } from '../contract.ts'

/** Which songs of which sources are the recording somebody wants to hear. */
export interface Offer {
  sourceId: SourceId
  trackId: string
  /** Its source still has it, and lets this person play it. */
  present: boolean
  mixBlock?: MixBlock
  /** It can be played right now even when its source cannot be reached: its bytes are on this device. */
  held: boolean
}

export interface SourceState {
  id: SourceId
  enabled: boolean
  state: ConnectionStatus['state']
  /** Granted by the app. What the connector asks for is not enough. */
  canMix: boolean
  mixWith: Capabilities['mixWith']
}

export const SCOPES = ['recording', 'album', 'artist'] as const
export type Scope = (typeof SCOPES)[number]

export interface Question {
  offers: Offer[]
  sources: SourceState[]
  /** Sources the person chose for this song, its album or its artist. */
  chosen: Partial<Record<Scope, SourceId>>
  /** The person's order for everything else, first to last. */
  general: SourceId[]
  mode: 'listen' | 'deck'
  /** Sources of the songs that will sound at the same time as this one: the one before and the one after. */
  neighbours: SourceId[]
}

export type Refusal =
  /** The source may only be listened to. */
  | 'no-mixing'
  | MixBlock
  /** It only mixes with songs of its own, or the song next to it does. */
  | 'neighbour'
  | 'off'
  | Exclude<ConnectionStatus['state'], 'ready'>
  /** Its source does not have it any more. */
  | 'gone'

export interface Resolution {
  /** In the order they should be tried. */
  candidates: { sourceId: SourceId; trackId: string }[]
  refused: { sourceId: SourceId; trackId: string; reason: Refusal }[]
  /** What put the first candidate first. */
  decidedBy: Scope | 'general'
}

/**
 * Where to play a song from: song > album > artist > the general order. No network, no clock, no storage: the same
 * question always has the same answer.
 *
 * A chosen source goes first, not alone: the rest stay behind it, in order, for when it fails.
 */
export function resolve(q: Question): Resolution {
  const sources = new Map(q.sources.map((s) => [s.id, s]))
  const refused: Resolution['refused'] = []
  const left = q.offers.filter((offer) => {
    const reason = refusal(offer, sources, q)
    if (reason) refused.push({ sourceId: offer.sourceId, trackId: offer.trackId, reason })
    return !reason
  })
  const order = preference(q)
  const rank = (id: SourceId) => (order.includes(id) ? order.indexOf(id) : order.length)
  const candidates = left.sort((a, b) => rank(a.sourceId) - rank(b.sourceId)).map(({ sourceId, trackId }) => ({ sourceId, trackId }))
  const first = candidates[0]?.sourceId
  return { candidates, refused, decidedBy: SCOPES.find((s) => first !== undefined && q.chosen[s] === first) ?? 'general' }
}

/** Every source, the most wanted first, whether or not it can be used. */
export function preference(q: Pick<Question, 'chosen' | 'general'>): SourceId[] {
  return [...new Set([...SCOPES.flatMap((s) => q.chosen[s] ?? []), ...q.general])]
}

/** Permission to mix is looked at first: no fault that could be repaired should hide that a song may never be mixed. */
function refusal(offer: Offer, sources: Map<SourceId, SourceState>, q: Question): Refusal | null {
  const source = sources.get(offer.sourceId)
  if (!source) return 'gone'
  if (q.mode === 'deck') {
    if (!source.canMix) return 'no-mixing'
    if (offer.mixBlock) return offer.mixBlock
    if (!q.neighbours.every((n) => getAlong(source, sources.get(n)))) return 'neighbour'
  }
  if (!source.enabled) return 'off'
  if (offer.held) return null
  if (!offer.present) return 'gone'
  return source.state === 'ready' ? null : source.state
}

/** Both sides have to agree to sound together. */
const getAlong = (a: SourceState, b: SourceState | undefined) => a.id === b?.id || (a.mixWith === 'any' && b?.mixWith === 'any')
