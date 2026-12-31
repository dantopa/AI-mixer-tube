import { effect } from '@preact/signals'
import { SAMPLE_RATE } from '../core/audio.ts'
import { silentFile } from '../platform/audio/silence.ts'
import type { Booth } from './booth.ts'

/**
 * The song and the buttons on the lock screen, the headphones and the car. Phones only give them to a page with a media
 * element playing, and ours plays through Web Audio, so a silent one goes along with the music.
 */
export function lockScreen(booth: Booth, icon: string): void {
  const session = navigator.mediaSession
  if (!session) return
  const silence = new Audio(URL.createObjectURL(silentFile()))
  silence.loop = true
  let ours = false
  // Unplugged headphones and phone calls stop the element, not the page's audio.
  silence.addEventListener('pause', () => {
    if (!ours && booth.playing.peek()) void booth.pause()
  })

  // The first time has to come straight from a tap; after that the element may be started by the app.
  const bless = () =>
    void silence
      .play()
      .then(() => booth.playing.peek() || silence.pause())
      .catch(() => {})
  addEventListener('click', bless, { once: true, capture: true })

  const act = (name: MediaSessionAction, f: MediaSessionActionHandler) => {
    try {
      session.setActionHandler(name, f)
    } catch {
      // This browser does not have that button.
    }
  }
  act('play', () => void booth.play())
  act('pause', () => void booth.pause())
  act('nexttrack', () => booth.mixNow())
  act('previoustrack', () => {
    const { id, index, second } = booth.now.peek()
    const before = booth.plan.peek()?.songs[index - 1]
    if (second < 5 && before) booth.jumpTo(before)
    else if (id) booth.jumpTo(id)
  })
  act('seekto', (d) => {
    if (d.seekTime !== undefined) booth.seek(d.seekTime * SAMPLE_RATE)
  })

  effect(() => {
    const playing = booth.playing.value
    ours = true
    if (playing) void silence.play().catch(() => {})
    else silence.pause()
    setTimeout(() => (ours = false), 100)
    session.playbackState = playing ? 'playing' : booth.leading.value ? 'paused' : 'none'
  })
  effect(() => {
    const song = booth.songs.value.find((s) => s.id === booth.leading.value)
    if (!song) return
    session.metadata = new MediaMetadata({
      title: song.title,
      artist: song.artist,
      album: 'Bagracho DJ',
      artwork: [{ src: song.cover ?? icon, sizes: '512x512' }],
    })
  })
  let told = 0
  effect(() => {
    const { mixing } = booth.now.value
    const plan = booth.plan.value
    if (!plan || plan.length === 0 || (performance.now() - told < 4000 && mixing === null)) return
    told = performance.now()
    const duration = plan.length / SAMPLE_RATE
    session.setPositionState?.({ duration, playbackRate: 1, position: Math.min(duration, Math.max(0, booth.heard() / SAMPLE_RATE)) })
  })
}
