import { signal } from '@preact/signals'
import type { Booth } from './booth.ts'

export interface Listening {
  id: string
  state: 'opening' | 'playing' | 'failed'
  /** Why it failed, or where it is coming from when it is not the usual place. */
  note?: string
}

/**
 * Plays one song on its own, start to end, without the DJ: to hear what it is before putting it in the set, or because
 * nobody allows it to be mixed. The set waits meanwhile.
 */
export class Listener {
  readonly now = signal<Listening | null>(null)
  private readonly booth: Booth
  private readonly audio = new Audio()
  private stopping = new AbortController()
  private release: (() => void) | null = null
  private resume = false

  constructor(booth: Booth) {
    this.booth = booth
    this.audio.addEventListener('ended', () => this.stop())
    this.audio.addEventListener('error', () => {
      const { id } = this.now.value ?? {}
      if (id && this.audio.src) this.now.value = { id, state: 'failed', note: 'Este navegador no lo pudo reproducir' }
    })
  }

  /** Call it from a tap. */
  async toggle(id: string): Promise<void> {
    const same = this.now.value?.id === id
    this.stop(!same)
    if (same) return
    const { signal } = (this.stopping = new AbortController())
    if (this.booth.playing.value) {
      this.resume = true
      void this.booth.pause()
    }
    this.now.value = { id, state: 'opening' }
    try {
      const { url, notice, release } = await this.booth.library.openToListen(id, signal)
      if (signal.aborted) return release()
      this.release = release
      this.audio.src = url
      await this.audio.play()
      this.now.value = { id, state: 'playing', note: notice }
    } catch (e) {
      if (!signal.aborted) this.now.value = { id, state: 'failed', note: e instanceof Error ? e.message : undefined }
    }
  }

  /** [another]: a different song is about to start, so the set keeps waiting. */
  stop(another = false): void {
    this.stopping.abort()
    this.audio.pause()
    this.audio.removeAttribute('src')
    this.release?.()
    this.release = null
    this.now.value = null
    if (this.resume && !another) {
      this.resume = false
      void this.booth.play()
    }
  }
}
