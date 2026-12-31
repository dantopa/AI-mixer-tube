import type { DeckAudio } from '../../app/library.ts'
import type { Refusal } from './resolve.ts'

/** A song turned away at the last moment. */
export class Refused extends Error {
  readonly reason: Refusal

  constructor(reason: Refusal) {
    super(`not allowed: ${reason}`)
    this.name = 'Refused'
    this.reason = reason
  }
}

/**
 * The only door to a deck.
 *
 * A `DeckAudio` is made here and nowhere else: its type carries a mark that no other file can write without lying to the
 * compiler, and whoever lies gets nothing for it, because the bytes are not in the object. They are in here, and are only
 * given for the very objects that were let through, once each.
 */
export class DeckGate {
  private readonly inside = new WeakMap<DeckAudio, ArrayBuffer>()

  /**
   * [refusal] is asked here, with the bytes already in hand: fetching them may have taken a minute, and in that minute the
   * person may have switched the source off or put another song beside this one.
   */
  admit(bytes: ArrayBuffer, label: { audio: string; source: string; notice?: string }, refusal: () => Refusal | null): DeckAudio {
    const no = refusal()
    if (no) throw new Refused(no)
    const sealed = Object.freeze({ ...label }) as unknown as DeckAudio
    this.inside.set(sealed, bytes)
    return sealed
  }

  /** Gives the bytes away: whoever takes them moves them to a decoder, so there is no second time. */
  unseal(audio: DeckAudio): ArrayBuffer {
    const bytes = this.inside.get(audio)
    if (!bytes) throw new Error('This did not come through the gate, or its bytes are already gone')
    this.inside.delete(audio)
    return bytes
  }
}
