import type { Browser } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Booth } from '../../src/app/booth.ts'
import { playSong } from '../fixtures/band.ts'
import { serve, Stage, wavFile } from './stage.ts'

declare global {
  interface Window {
    booth: Booth
  }
}

let app: { url: string; browser: Browser; stop: () => Promise<void> }
beforeAll(async () => {
  app = await serve()
})
afterAll(() => app?.stop())

describe('hooking the next song now', () => {
  it('mixes it in within a phrase or two, and stops by itself when there is nothing left', async () => {
    const stage = await Stage.open(app.browser, app.url)
    const { page } = stage
    await stage.choose([
      wavFile(
        'Uno.wav',
        playSong({
          bpm: 120,
          seed: 3,
          style: 'house',
          arrangement: [
            ['verse', 16],
            ['chorus', 16],
            ['outro', 8],
          ],
        }),
      ),
      wavFile(
        'Dos.wav',
        playSong({
          bpm: 122,
          seed: 9,
          style: 'house',
          root: 5,
          arrangement: [
            ['intro', 8],
            ['chorus', 16],
          ],
        }),
      ),
    ])
    await page.getByRole('button', { name: 'Play', exact: true }).click()
    const now = page.getByRole('button', { name: 'Enganchá ya' })
    await expect.poll(() => now.isEnabled(), { timeout: 45_000 }).toBe(true)
    const [first] = await page.evaluate(() => window.booth.plan.value!.songs)
    await now.click()
    // A phrase of 8 bars lasts 16 seconds at this tempo.
    await expect.poll(() => page.evaluate(() => window.booth.now.value.nextIn ?? 0), { timeout: 3000 }).toBeLessThan(20)
    await expect.poll(() => page.evaluate(() => window.booth.now.value.id), { timeout: 40_000 }).not.toBe(first)

    // To the last seconds of the set: it ends, and the next play starts over.
    await page.evaluate(() => window.booth.seek(window.booth.plan.value!.length - 2 * 44_100))
    await expect.poll(() => page.evaluate(() => window.booth.playing.value), { timeout: 8000 }).toBe(false)
    await page.getByRole('button', { name: 'Play', exact: true }).click()
    await expect.poll(() => page.evaluate(() => window.booth.playing.value && window.booth.heard() / 44_100)).toBeLessThan(5)
    expect(await page.evaluate(() => window.booth.dry)).toBe(0)
    expect(stage.complaints).toEqual([])
    await stage.close()
  }, 90_000)
})
