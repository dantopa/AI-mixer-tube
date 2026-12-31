/** Ten seconds of nothing: shorter ones do not count as media for some phones. */
export function silentFile(): Blob {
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
