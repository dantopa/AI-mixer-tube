import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, type Browser, type BrowserContextOptions, type Page } from 'playwright-core'
import { build, preview, type PreviewServer } from 'vite'
import { type Song } from '../fixtures/band.ts'

/** The built app in a real browser, with a tape recorder on the loudspeaker. */
export class Stage {
  readonly page: Page
  /** Everything the page complained about. */
  readonly complaints: string[] = []

  private constructor(page: Page) {
    this.page = page
    page.on('pageerror', (e) => this.complaints.push(e.message))
    page.on('console', (m) => {
      if (m.type() === 'error') this.complaints.push(m.text())
    })
  }

  static async open(browser: Browser, url: string, options: BrowserContextOptions = {}): Promise<Stage> {
    const context = await browser.newContext(options)
    const stage = new Stage(await context.newPage())
    await stage.page.addInitScript(recorder)
    await stage.page.goto(url)
    return stage
  }

  /** Chooses files in the system's dialog, the way a person does. */
  async choose(paths: string[]): Promise<void> {
    const button = this.page.getByRole('button', { name: /^(Elegir temas|De este aparato)$/ })
    const add = this.page.getByRole('button', { name: 'Sumar', exact: true })
    await button.or(add).first().waitFor()
    if ((await button.count()) === 0) await add.click()
    const dialog = this.page.waitForEvent('filechooser')
    await button.click()
    await (await dialog).setFiles(paths)
  }

  /** Starts taping, from silence. */
  async record(): Promise<void> {
    await this.page.evaluate(() => {
      const w = window as unknown as Taped
      w.tape.left = []
      w.tape.right = []
      w.tape.on = true
    })
  }

  /** What has been taped so far, as floats. */
  async tape(): Promise<{ left: Float32Array; right: Float32Array }> {
    const [left, right] = await this.page.evaluate(async () => {
      const { tape } = window as unknown as Taped
      tape.on = false
      const pack = async (parts: Float32Array<ArrayBuffer>[]) => {
        const reader = new FileReader()
        reader.readAsDataURL(new Blob(parts))
        await new Promise((r) => (reader.onload = r))
        return (reader.result as string).split(',')[1]
      }
      return [await pack(tape.left), await pack(tape.right)]
    })
    return { left: floats(left), right: floats(right) }
  }

  async close(): Promise<void> {
    await this.page.context().close()
  }
}

interface Taped {
  tape: { left: Float32Array<ArrayBuffer>[]; right: Float32Array<ArrayBuffer>[]; on: boolean }
}

const floats = (base64: string) => {
  const b = Buffer.from(base64, 'base64')
  return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength))
}

/**
 * Runs in the page before anything else: whatever is plugged into the loudspeaker is also plugged into the tape. And files
 * are chosen the way Safari and Firefox do it, since the test driver cannot answer Chromium's newer dialog.
 */
function recorder() {
  delete (window as { showOpenFilePicker?: unknown }).showOpenFilePicker
  const tape = ((window as unknown as Taped).tape = { left: [], right: [], on: false } as Taped['tape'])
  const connect = AudioNode.prototype.connect as (this: AudioNode, ...a: unknown[]) => AudioNode
  AudioNode.prototype.connect = function (this: AudioNode, to: unknown, ...rest: unknown[]) {
    if (to instanceof AudioDestinationNode) {
      const spy = (to.context as AudioContext).createScriptProcessor(4096, 2, 2)
      spy.onaudioprocess = (e) => {
        if (!tape.on) return
        tape.left.push(e.inputBuffer.getChannelData(0).slice())
        tape.right.push(e.inputBuffer.getChannelData(1).slice())
      }
      connect.call(this, spy)
      connect.call(spy, to)
    }
    return connect.call(this, to, ...rest)
  } as typeof AudioNode.prototype.connect
}

/** Builds the app as it ships and serves it. */
export async function serve(): Promise<{ url: string; browser: Browser; stop: () => Promise<void> }> {
  // The test runner says "test", and the build would come out as one for development.
  process.env.NODE_ENV = 'production'
  await build({ logLevel: 'error' })
  const server: PreviewServer = await preview({ logLevel: 'error', preview: { port: 0, open: false } })
  // On a machine without a language set, Chromium cannot open a file with an accent in its name.
  const browser = await chromium.launch({ env: { ...process.env, LC_ALL: 'C.UTF-8' } })
  return {
    url: server.resolvedUrls!.local[0],
    browser,
    stop: async () => {
      await browser.close()
      await server.close()
    },
  }
}

const shelf = mkdtempSync(join(tmpdir(), 'bagracho-'))

/** Path of a song written as a WAV file (32-bit float: the browser gets exactly the samples we know). */
export function wavFile(name: string, song: Song): string {
  const n = song.left.length
  const b = Buffer.alloc(44 + n * 8)
  b.write('RIFF', 0)
  b.writeUInt32LE(36 + n * 8, 4)
  b.write('WAVEfmt ', 8)
  b.writeUInt32LE(16, 16)
  b.writeUInt16LE(3, 20)
  b.writeUInt16LE(2, 22)
  b.writeUInt32LE(44_100, 24)
  b.writeUInt32LE(44_100 * 8, 28)
  b.writeUInt16LE(8, 32)
  b.writeUInt16LE(32, 34)
  b.write('data', 36)
  b.writeUInt32LE(n * 8, 40)
  const x = new Float32Array(n * 2)
  for (let i = 0; i < n; i++) {
    x[2 * i] = song.left[i]
    x[2 * i + 1] = song.right[i]
  }
  Buffer.from(x.buffer).copy(b, 44)
  const path = join(shelf, name)
  writeFileSync(path, b)
  return path
}

/** Plain data out of the page, typed arrays included. */
export const pull = <T>(stage: Stage, f: () => T): Promise<T> =>
  stage.page
    .evaluate(`JSON.stringify((${f})(), (k, v) => ArrayBuffer.isView(v) ? { type: v.constructor.name, data: Array.from(v) } : v)`)
    .then(
      (s) =>
        JSON.parse(s as string, (_, v) =>
          v && typeof v === 'object' && 'type' in v && 'data' in v && typeof v.type === 'string' && v.type.endsWith('Array')
            ? new (globalThis as never as Record<string, new (d: number[]) => unknown>)[v.type](v.data)
            : v,
        ) as T,
    )
