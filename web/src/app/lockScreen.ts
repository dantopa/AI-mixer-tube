import { effect } from '@preact/signals'
import { SAMPLE_RATE } from '../core/audio.ts'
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
  const bless = () => void silence.play().then(() => booth.playing.peek() || silence.pause()).catch(() => {})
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
    session.playbackState = playing ? 'playing' : booth.now.value.id ? 'paused' : 'none'
  })
  effect(() => {
    const song = booth.songs.value.find((s) => s.id === booth.now.value.id)
    if (!song) return
    session.metadata = new MediaMetadata({ title: song.title, artist: song.artist, album: 'Bagracho DJ', artwork: [{ src: song.cover ?? icon, sizes: '512x512' }] })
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

/** Ten seconds of nothing: shorter ones do not count as media for some phones. */
function silentFile(): Blob {
  const rate = 8000
  const n = rate * 10
  const b = new DataView(new ArrayBuffer(44 + n))
  const text = (at: number, s: string) => [...s].forEach((c, i) => b.setUint8(at + i, c.charCodeAt(0)))
  text(0, 'RIFF')
  b.setUint32(4, 36 + n, true)
  text(8, 'WAVEfmt ')
  b.setUint32(16, 16, true)
  b.setUint16(20, 1, true)
  b.setUint16(22, 1, true)
  b.setUint32(24, rate, true)
  b.setUint32(28, rate, true)
  b.setUint16(32, 1, true)
  b.setUint16(34, 8, true)
  text(36, 'data')
  b.setUint32(40, n, true)
  new Uint8Array(b.buffer, 44).fill(128)
  return new Blob([b.buffer], { type: 'audio/wav' })
}
