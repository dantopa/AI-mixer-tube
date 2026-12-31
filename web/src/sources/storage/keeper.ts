import type { Capabilities } from '../contract.ts'
import type { Shelf } from './shelf.ts'

const MB = 2 ** 20

export interface KeeperLimits {
  /** Bytes kept for as long as the page is open. The browser moves them out of memory when it needs to. */
  session: number
  /** Bytes kept on disk for another day. */
  disk: number
}

/**
 * Encoded songs that had to be fetched, kept as long as their source allows: a song is asked for twice (to be listened to,
 * and later to be played), and a party should not stop because the network did. The oldest leave first.
 *
 * Songs go by the name of their bytes, so the same file from two sources is kept once.
 */
export class Keeper {
  private readonly session = new Map<string, Blob>()
  private disk = new Map<string, number>()
  private readonly shelf: Shelf | null
  private readonly limits: KeeperLimits

  private constructor(shelf: Shelf | null, limits: KeeperLimits) {
    this.shelf = shelf
    this.limits = limits
  }

  static async open(shelf: Shelf | null, limits: Partial<KeeperLimits> = {}): Promise<Keeper> {
    const keeper = new Keeper(shelf, { session: 250 * MB, disk: 1500 * MB, ...limits })
    if (shelf) keeper.disk = await shelf.list().catch(() => new Map())
    return keeper
  }

  has(audio: string): boolean {
    return this.session.has(audio) || this.disk.has(audio)
  }

  async get(audio: string): Promise<ArrayBuffer | undefined> {
    try {
      const blob = this.session.get(audio) ?? (this.disk.has(audio) ? await this.shelf?.read(audio) : undefined)
      if (blob) return await blob.arrayBuffer()
    } catch {
      // The browser took it back to make room. It is only a copy.
    }
    this.session.delete(audio)
    this.disk.delete(audio)
    return undefined
  }

  put(audio: string, bytes: ArrayBuffer, keep: Capabilities['keep']): void {
    if (keep === 'nothing' || this.has(audio)) return
    const blob = new Blob([bytes])
    this.session.set(audio, blob)
    let held = [...this.session.values()].reduce((n, b) => n + b.size, 0)
    for (const [old, b] of this.session) {
      if (held <= this.limits.session || old === audio) break
      this.session.delete(old)
      held -= b.size
    }
    if (keep === 'forever') void this.store(audio, blob)
  }

  /** Bytes on disk. */
  get used(): number {
    return [...this.disk.values()].reduce((n, size) => n + size, 0)
  }

  /** Lets go of every copy on disk. */
  async clear(): Promise<void> {
    const names = [...this.disk.keys()]
    this.disk.clear()
    for (const name of names) await this.shelf?.remove(name).catch(() => {})
  }

  private async store(audio: string, blob: Blob): Promise<void> {
    if (!this.shelf || blob.size > this.limits.disk) return
    for (const old of [...this.disk.keys()]) {
      if (this.used + blob.size <= this.limits.disk) break
      this.disk.delete(old)
      await this.shelf.remove(old).catch(() => {})
    }
    // Not being able to keep a copy is no reason to complain: the source still has the song.
    await this.shelf.write(audio, blob).then(
      () => this.disk.set(audio, blob.size),
      () => {},
    )
  }
}
