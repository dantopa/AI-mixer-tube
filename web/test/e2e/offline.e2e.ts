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

describe('without a connection', () => {
  it('opens, listens and plays after one visit', async () => {
    const stage = await Stage.open(app.browser, app.url)
    const { page } = stage
    await page.evaluate(async () => {
      const { active, installing, waiting } = await navigator.serviceWorker.ready
      const worker = active ?? waiting ?? installing!
      if (worker.state !== 'activated')
        await new Promise<void>((r) => worker.addEventListener('statechange', () => worker.state === 'activated' && r()))
    })
    await page.context().setOffline(true)
    await page.reload()
    await expect.poll(() => page.getByRole('heading', { level: 1 }).textContent()).toContain('Tirale temas')
    expect(await page.evaluate(() => crossOriginIsolated)).toBe(true)
    await stage.choose([
      wavFile(
        'sola.wav',
        playSong({
          bpm: 95,
          seed: 9,
          arrangement: [
            ['intro', 8],
            ['chorus', 8],
          ],
        }),
      ),
    ])
    await page.getByRole('button', { name: 'Play', exact: true }).click()
    await page.waitForFunction(() => window.booth.heard() > 44_100 && window.booth.analysisOf(window.booth.songs.value[0].id), null, {
      timeout: 40_000,
    })
    expect(await page.evaluate(() => window.booth.analysisOf(window.booth.songs.value[0].id)!.grid.bpm)).toBeCloseTo(95, 0)
    expect(stage.complaints).toEqual([])
    await stage.close()
  })
})
