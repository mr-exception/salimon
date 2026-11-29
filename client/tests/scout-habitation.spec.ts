import { expect, test, type Page } from '@playwright/test'
import { compareImages } from '../scripts/visual-comparison.ts'
import { ResourceSession, RESOURCE_SAVE_KEY } from '../src/resourceSession.ts'
import { createTopDownState } from '../src/topDownRuntime.ts'
import { boot, positionIn, scene, walkTicks, walkTo } from './worldJourney.ts'

const production = 'http://127.0.0.1:4175'
const initialTime = Date.parse('2026-11-04T00:00:01Z')

async function clickShip(page: Page, x: number, y: number) {
  const point = await page.locator('[data-entity="ship:scout"]').evaluate((ship, [x, y]) => {
    const p = new DOMPoint(x, y).matrixTransform((ship as SVGGraphicsElement).getScreenCTM()!)
    return { x: p.x, y: p.y }
  }, [x, y])
  await page.mouse.click(point.x, point.y, { button: 'right' })
  await page.clock.runFor(32)
}

test('Scout habitation retains bunk collision, ground interaction and save parity', async ({ browser }, info) => {
  let original: Buffer | undefined
  let seed = ''
  const model = new ResourceSession({ getItem: () => seed || null, setItem: (_, value) => { seed = value } },
    createTopDownState('interior', true), undefined, undefined, () => initialTime)
  expect(model.upgrade(10_000, 12)).toBe(true)
  expect(seed).toBeTruthy()

  for (let replay = 0; replay < 2; replay++) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, reducedMotion: 'reduce' })
    const page = await context.newPage()
    try {
      await page.addInitScript(({ key, seed }) => {
        if (!localStorage.getItem(key)) localStorage.setItem(key, seed)
      }, { key: RESOURCE_SAVE_KEY, seed })
      await boot(page, '', production)
      const cabin = page.locator('[data-scout-habitation]')
      await expect(cabin).toHaveAttribute('pointer-events', 'none')
      for (const detail of ['galley', 'privacy', 'personal-storage', 'foldaway-seat', 'shutter']) {
        await expect(page.locator(`[data-habitation-detail="${detail}"]`)).toBeVisible()
      }
      for (const material of ['cabinet', 'fabric']) {
        expect(await cabin.locator(`[data-finish-mask="${material}"]`).count()).toBeGreaterThan(0)
      }
      await expect(page.locator('[data-entity="scout:bed"] image')).toBeVisible()
      await page.mouse.move(0, 0)
      const png = await page.screenshot({ path: info.outputPath(`habitation-${replay}.png`) })
      if (original) {
        const result = compareImages(original, png)
        await info.attach('habitation-repeat.json', { body: JSON.stringify({ changedPixels: result.changedPixels, rawChangedPixels: result.rawChangedPixels }), contentType: 'application/json' })
        await info.attach('habitation-repeat-diff.png', { body: result.diff, contentType: 'image/png' })
        expect(result.pass).toBe(true)
      } else original = png

      for (const [x, y] of [[-2.38, -1.46], [-2.37, -.80], [-2.37, 1.95], [2.26, -1.52], [-2.65, 1.89], [-2.2, .5]]) {
        await clickShip(page, x, y)
        await expect(page.getByRole('menu')).toHaveCount(0)
        await page.keyboard.press('Escape')
      }

      await walkTo(page, [-1.1, .5], 'ship:scout', true)
      await walkTicks(page, 'a', 35)
      const [blockedAt] = await positionIn(page, 'ship:scout')
      expect(blockedAt).toBeLessThan(-1.2)
      expect(blockedAt).toBeGreaterThan(-1.75)

      for (const point of [[0, .5], [1.35, .5], [1.35, -1.65], [0, -1.65], [0, -3.1]]) {
        await walkTo(page, point, 'ship:scout', true)
      }
      await expect(page.getByRole('button', { name: 'Use cockpit', exact: true })).toBeVisible()
      const before = await positionIn(page, 'ship:scout')
      await page.evaluate(() => window.dispatchEvent(new Event('pagehide')))
      const saved = await page.evaluate(key => localStorage.getItem(key)!, RESOURCE_SAVE_KEY)
      expect(JSON.parse(saved).version).toBe(JSON.parse(seed).version)
      expect(saved).not.toMatch(/habitation|finishMask|personal-storage/)
      await page.reload()
      await expect.poll(async () => {
        await page.clock.runFor(50)
        return scene(page).getAttribute('data-render-ready')
      }).toBe('true')
      expect(await positionIn(page, 'ship:scout')).toEqual(before)
    } finally { await context.close() }
  }
})
