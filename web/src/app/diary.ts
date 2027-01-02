import { effect } from '@preact/signals'
import type { Booth } from './booth.ts'

/** Lines kept. */
const LONG = 200
const KEY = 'bitacora'

/**
 * What the DJ did and why, in words: for the person to read, or to send when something did not sound right. It stays on the
 * device, and only leaves it if they copy it.
 */
export class Diary {
  private readonly lines: string[]
  private readonly booth: Booth

  constructor(booth: Booth) {
    this.booth = booth
    this.lines = read()
    let lead: string | null = null
    effect(() => {
      const id = booth.leading.value
      if (!id || id === lead) return
      const from = lead
      lead = id
      if (booth.playing.peek()) this.write(from ? this.change(id) : `Arranca ${this.name(id)}`)
    })
    effect(() => {
      const id = booth.waitingFor.value
      if (id && booth.playing.peek()) this.write(`Se cortó la música: falta ${this.name(id)}`)
    })
    const known = new Map<string, string>()
    effect(() => {
      for (const [id, h] of booth.hearing.value) {
        if (known.get(id) === h.state) continue
        known.set(id, h.state)
        if (h.state === 'ready') this.write(`Escuchado: ${this.name(id)}${h.analysis.beatless ? ', sin pulso' : ''}`)
        if (h.state === 'failed') this.write(`No se pudo: ${this.name(id)} (${h.why} ${h.detail})`)
      }
    })
  }

  write(line: string): void {
    const now = new Date()
    const two = (n: number) => String(n).padStart(2, '0')
    this.lines.push(`${two(now.getHours())}:${two(now.getMinutes())}:${two(now.getSeconds())} ${line}`)
    this.lines.splice(0, this.lines.length - LONG)
    try {
      localStorage.setItem(KEY, JSON.stringify(this.lines))
    } catch {
      // Without a place to keep it, it lasts as long as the page.
    }
  }

  get text(): string {
    return this.lines.join('\n')
  }

  /** A song with its tempo, which is what decides most things. */
  name(id: string): string {
    const title = this.booth.library.tune(id)?.title ?? id
    const bpm = this.booth.analysisOf(id)?.grid.bpm
    return bpm ? `«${title}» a ${Math.round(bpm)}` : `«${title}»`
  }

  /** How the song that leads now came in. */
  private change(id: string): string {
    const plan = this.booth.plan.peek()
    const i = (plan?.songs.indexOf(id) ?? 0) - 1
    const t = plan?.transitions[i]
    const f = plan?.facts[i]
    if (!plan || !t || !f) return `Salto a ${this.name(id)}`
    const how =
      t.beats === 0
        ? 'CORTE, sin enganche'
        : `enganchado ${t.beats / t.perBar} compases` +
          (t.loop ? `, repitiendo ${Math.abs(t.loop) / t.perBar}` : '') +
          `, estirado ${(100 * f.tempoChange).toFixed(1)} %, choque de tono ${Math.round(100 * f.harmonyClash)} %` +
          `, voces encimadas ${f.voices.toFixed(1)} compases${f.sungIn ? ', la voz entra justo' : ''}`
    return `${this.name(plan.songs[i])} → ${this.name(id)}: ${how}`
  }
}

function read(): string[] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    return Array.isArray(kept) ? kept.filter((l) => typeof l === 'string') : []
  } catch {
    return []
  }
}
