import { test, expect } from '@playwright/test'
import { RESOURCE_SAVE_KEY } from '../src/resourceSession.ts'
import { FABRICATOR_INPUT_ID, MARKER_KIT_ID } from '../src/scoutFabricator.ts'
import { compareImages, POLICY } from '../scripts/visual-comparison.ts'
import { boot, walkBatchedTicks } from './worldJourney'
import { origin, panel, saved, seed, transfer, fixture } from './fabricatorFixtures'

test.use({ trace: { mode: 'on', snapshots: false, screenshots: true, sources: true } })

async function reloadFabricatorWorld(page: import('@playwright/test').Page) {
  await page.reload()
  await expect.poll(async () => {
    await page.clock.runFor(50)
    return page.locator('[data-render-ready]').getAttribute('data-render-ready')
  }).toBe('true')
  await page.evaluate(() => document.fonts.ready)
  await page.clock.runFor(32)
}

test.describe('Fabricator narrow touch', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })

  test('FAB-UI-1047 Inspect alone, then touch return and claim through the shared tabs', async ({ page }) => {
    await seed(page, fixture('complete'))
    await boot(page, '', origin)
    const before = await saved(page)
    const point = await page.locator('[data-entity="scout:fabricator"]').evaluate(element => {
      const p = new DOMPoint().matrixTransform((element as SVGGraphicsElement).getScreenCTM()!)
      return { x: p.x, y: p.y }
    })
    await page.mouse.click(point.x, point.y, { button: 'right' })
    await page.getByRole('menuitem', { name: 'Inspect', exact: true }).click()
    await expect.poll(async () => {
      await page.clock.runFor(64)
      return page.locator('[data-command-status]').getAttribute('data-command-status')
    }).toBe('completed')
    const dialog = panel(page)
    await expect(dialog.getByRole('region', { name: 'Recipe and job' })).toBeVisible()
    await expect(dialog.getByRole('region', { name: 'Ingredient reserve' })).toContainText('1 / 50 kg')
    await expect(dialog.getByRole('region', { name: 'Output tray' })).toContainText('1 Field marker kit')
    await expect(dialog.getByRole('heading', { name: 'Your Inventory' })).toHaveCount(0)
    await expect(dialog.getByRole('button', { name: 'Claim output' })).toHaveCount(0)
    await dialog.getByRole('button', { name: 'Close Fabricator' }).tap()
    await page.clock.runFor(32)
    await expect(page.locator('.top-down-scene')).toBeFocused()
    const inspected = await saved(page)
    expect(inspected.inventory).toEqual(before.inventory)
    expect(inspected.fabricator).toEqual(before.fabricator)
    expect(inspected.stores).toEqual(before.stores)

    await page.getByRole('button', { name: 'Use Fabricator', exact: true }).tap()
    const moduleTab = dialog.getByRole('tab', { name: 'Fabricator' })
    const inventoryTab = dialog.getByRole('tab', { name: 'Your Inventory' })
    await moduleTab.focus(); await page.keyboard.press('ArrowRight')
    await expect(inventoryTab).toBeFocused()
    await expect(dialog.getByRole('tabpanel', { name: 'Your Inventory' })).toBeVisible()
    await expect(dialog.getByRole('tabpanel', { name: 'Fabricator' })).toHaveCount(0)
    await dialog.getByRole('textbox', { name: 'Amount in grams' }).fill('333')
    await dialog.getByRole('button', { name: 'Review withdrawal' }).tap()
    await expect(dialog.getByText('333 g (0.333 kg) of Banded mineral')).toBeVisible()
    await expect(dialog.getByText('Fabricator ingredients → Your Inventory')).toBeVisible()
    await dialog.getByRole('button', { name: 'Confirm withdraw' }).tap()
    expect((await saved(page)).stores[FABRICATOR_INPUT_ID].quantities.mineral).toBe(667)
    await moduleTab.tap()
    await expect(dialog.getByText('Fabricator output tray → Your Inventory')).toBeVisible()
    await dialog.getByRole('button', { name: 'Claim output' }).tap()
    const claimed = await saved(page)
    expect(claimed.inventory.quantities.mineral).toBe(333)
    expect(claimed.inventory.items[MARKER_KIT_ID]).toBe(1)
    expect(claimed.fabricator.tray).toBeNull()
    expect(await dialog.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(false)
    await reloadFabricatorWorld(page)
    await expect(page.getByRole('button', { name: 'Use Fabricator', exact: true })).toBeVisible()
    expect((await saved(page)).inventory).toEqual(claimed.inventory)
  })
})

test('FAB-UI-1047 desktop transfer and output tray use two separately framed surfaces', async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 1150 })
  await seed(page, fixture('complete'))
  await boot(page, '', origin)
  await page.keyboard.press('e')
  const dialog = panel(page)
  const module = dialog.getByRole('region', { name: 'Fabricator' })
  const inventory = dialog.getByRole('region', { name: 'Your Inventory' })
  await expect(module.getByRole('region', { name: 'Output tray' })).toBeVisible()
  await expect(inventory.getByText('Carried items and gear')).toBeVisible()
  const machineBox = (await module.boundingBox())!, inventoryBox = (await inventory.boundingBox())!
  expect(inventoryBox.x - (machineBox.x + machineBox.width)).toBeGreaterThanOrEqual(16)
  await expect(page.locator('dialog[open]')).toHaveCount(1)
  await expect(dialog).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await page.mouse.move(0, 0)
  await page.screenshot({ path: info.outputPath('fabricator-ingredient-and-output.png') })
})

for (const [width, height] of [[960, 600], [1280, 720], [1920, 1080]]) test(`FAB-UI-2 states, negatives and fixed-tolerance repeat captures ${width}`, async ({ page }, info) => {
  await page.setViewportSize({ width, height }); await seed(page, fixture('empty')); await boot(page, '', origin)
  const results: any[] = [], cssNegatives: any[] = [], captures: Record<string, Buffer> = {}
  const capture = async (name: string) => {
    const dialog = panel(page); await dialog.focus(); await page.mouse.move(0, 0); await dialog.evaluate(el => { el.scrollTop = 0 })
    await page.evaluate(async () => {
      await document.fonts.ready
      await Promise.all([...document.querySelectorAll('svg image')].map(async element => {
        const image = new Image()
        image.src = element.getAttribute('href')!
        await image.decode()
      }))
    })
    const original = await page.screenshot({ animations: 'disabled', path: info.outputPath(`${name}.png`) })
    const repeat = await page.screenshot({ animations: 'disabled', path: info.outputPath(`${name}-repeat.png`) })
    const result = compareImages(original, repeat); expect(result.pass).toBe(true); captures[name] = original
    await info.attach(`${name}-diff.png`, { body: result.diff, contentType: 'image/png' })
    if (await dialog.evaluate(el => el.scrollHeight > el.clientHeight)) {
      await dialog.evaluate(el => { el.scrollTop = el.scrollHeight }); await page.screenshot({ path: info.outputPath(`${name}-controls.png`) })
    }
    results.push({ name, changedPixels: result.changedPixels, state: await saved(page) })
  }
  for (const state of ['empty', 'ready', 'powered', 'paused', 'complete', 'full'] as const) {
    if (state !== 'empty') { await page.evaluate(({ key, raw }) => localStorage.setItem(key, raw), { key: RESOURCE_SAVE_KEY, raw: fixture(state) }); await reloadFabricatorWorld(page) }
    await page.keyboard.press('e'); await expect(panel(page)).toBeFocused()
    const dialog = panel(page)
    await expect(page.getByRole('status', { name: 'Fabricator operating status' })).toContainText({ empty: 'Blocked', ready: 'Ready', powered: 'Powered', paused: 'Paused', complete: 'Complete', full: 'Complete' }[state])
    const box = (await dialog.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(0); expect(box.y).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(width); expect(box.y + box.height).toBeLessThanOrEqual(height)
    expect(await dialog.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(false)
    expect(await dialog.evaluate(el => getComputedStyle(el).animationDuration)).toBe('0s')
    await page.keyboard.press('Shift+Tab'); await expect(dialog.getByRole('button', { name: 'Close Fabricator' })).toBeFocused()
    await page.keyboard.press('Tab'); await expect(dialog.getByRole('button', { name: 'Start fabrication' })).toBeFocused()
    await capture(state)
    if (state === 'paused') {
      await dialog.evaluate(el => { el.scrollTop = 0 })
      const defect = await page.addStyleTag({ content: '.resource-container .ui-button { background: #ff00ff !important; }' })
      const broken = await page.screenshot({ path: info.outputPath('negative-css.png'), animations: 'disabled' })
      const comparison = compareImages(captures.paused!, broken)
      expect(comparison.pass).toBe(false)
      cssNegatives.push({ pass: comparison.pass, changedPixels: comparison.changedPixels })
      await info.attach('negative-css-diff.png', { body: comparison.diff, contentType: 'image/png' })
      await defect.evaluate(el => el.parentNode?.removeChild(el))
    }
    if (state === 'full') {
      const before = await saved(page)
      await page.getByRole('button', { name: 'Claim output' }).click()
      await expect(page.getByRole('status', { name: 'Container feedback' })).toContainText('overweight')
      expect(await saved(page)).toEqual(before); await capture('claim-rejected')
      await transfer(page, 'deposit', 1000)
      await page.getByRole('button', { name: 'Claim output' }).click()
      expect((await saved(page)).inventory.items[MARKER_KIT_ID]).toBe(1)
      await page.getByRole('textbox', { name: 'Amount in grams' }).fill('1')
      await page.getByRole('button', { name: 'Review deposit' }).click(); await capture('pending')
      await page.evaluate(key => localStorage.setItem(key, localStorage.getItem(key)! + ' '), RESOURCE_SAVE_KEY)
      const bytes = await page.evaluate(key => localStorage.getItem(key), RESOURCE_SAVE_KEY)
      await page.getByRole('button', { name: 'Confirm deposit' }).click()
      await expect(page.getByRole('status', { name: 'Container feedback' })).toContainText('Saving failed')
      expect(await page.evaluate(key => localStorage.getItem(key), RESOURCE_SAVE_KEY)).toBe(bytes)
      await capture('save-error')
    }
    await page.keyboard.press('Escape'); await expect(panel(page)).toHaveCount(0)
  }
  const negative = compareImages(captures.empty!, captures.paused!); expect(negative.pass).toBe(false)
  await info.attach('comparisons.json', { body: JSON.stringify({ viewport: { width, height }, browser: page.context().browser()!.version(), policy: POLICY, results, cssNegatives, negative: { pass: negative.pass, changedPixels: negative.changedPixels }, baselineApproval: 'owner deployed-version visual review pending' }, null, 2), contentType: 'application/json' })
})


for (const [width, height] of [[960, 600], [1280, 720], [1920, 1080]]) test(`MARKER-879 confirmation, cancellation, stale save and repeat ${width}`, async ({ page }, info) => {
  await page.setViewportSize({ width, height }); await seed(page, fixture('marker')); await boot(page, '', origin)
  await page.keyboard.press('i')
  const deploy = page.getByRole('button', { name: 'Deploy field marker', exact: true })
  await deploy.click()
  const dialog = page.getByRole('dialog', { name: 'Deploy field marker', exact: true })
  await expect(dialog).toBeFocused()
  await page.keyboard.press('Tab'); await expect(dialog.getByRole('textbox', { name: 'Marker name' })).toBeFocused()
  await dialog.getByLabel('Marker name').fill('West supply')
  const box = (await dialog.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0); expect(box.y).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(width); expect(box.y + box.height).toBeLessThanOrEqual(height)
  expect(await dialog.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(false)
  await dialog.focus(); await page.mouse.move(0, 0)
  const original = await dialog.screenshot({ path: info.outputPath('confirmation.png'), animations: 'disabled' })
  const repeat = await dialog.screenshot({ path: info.outputPath('confirmation-repeat.png'), animations: 'disabled' })
  expect(compareImages(original, repeat).pass).toBe(true)
  const style = await page.addStyleTag({ content: '.ui-dialog--equipment { background: #ff00ff !important; }' })
  const broken = await dialog.screenshot({ path: info.outputPath('negative-css.png'), animations: 'disabled' })
  expect(compareImages(original, broken).pass).toBe(false)
  await style.evaluate(el => el.parentNode?.removeChild(el))
  const before = await saved(page)
  await dialog.getByRole('button', { name: 'Cancel deployment' }).click()
  expect((await saved(page)).inventory).toEqual(before.inventory)
  expect((await saved(page)).deployedMarkers).toEqual([])
  await expect(deploy).toBeFocused()
  await deploy.click()
  await page.evaluate(key => localStorage.setItem(key, localStorage.getItem(key)! + ' '), RESOURCE_SAVE_KEY)
  const bytes = await page.evaluate(key => localStorage.getItem(key), RESOURCE_SAVE_KEY)
  await dialog.getByRole('button', { name: 'Confirm deployment' }).click()
  expect(await page.evaluate(key => localStorage.getItem(key), RESOURCE_SAVE_KEY)).toBe(bytes)
  expect((await saved(page)).deployedMarkers).toEqual([])
  expect((await saved(page)).inventory.items[MARKER_KIT_ID]).toBe(1)
  await expect(page.getByLabel('Resource inventory')).toContainText('Saving failed')
  await info.attach('marker-negative.json', { body: JSON.stringify({ width, before, after: await saved(page), repeat: compareImages(original, repeat).changedPixels, cssNegative: compareImages(original, broken).changedPixels, policy: POLICY }, null, 2), contentType: 'application/json' })
})

test('LIGHT-958 production machine illumination follows admitted work and pause', async ({ page }, info) => {
  await seed(page, fixture('ready'))
  await boot(page, '', origin)
  const machine = page.locator('[data-scout-machine="fabricator"]')
  const light = page.locator('[data-machine-light="fabricator"]')
  await expect(machine).toHaveAttribute('data-machine-state', 'idle')
  await expect(light).toHaveCount(0)
  await page.keyboard.press('e')
  await panel(page).getByRole('button', { name: 'Start fabrication' }).click()
  await page.keyboard.press('Escape')
  await page.clock.runFor(100)
  await expect(machine).toHaveAttribute('data-machine-state', 'active')
  await expect(light).toHaveCount(1)
  expect((await saved(page)).fabricator.job.powerPaused).toBe(false)
  const active = await page.screenshot({ path: info.outputPath('machine-lit.png') })
  const repeat = await page.screenshot({ path: info.outputPath('machine-lit-repeat.png') })
  expect(compareImages(active, repeat).pass).toBe(true)
  await page.getByRole('button', { name: 'Pause [P]', exact: true }).click()
  await expect(machine).toHaveAttribute('data-machine-state', 'paused')
  await expect(light).toHaveCount(0)
  const paused = await saved(page)
  await page.clock.runFor(500)
  expect(await saved(page)).toEqual(paused)
  const dark = await page.screenshot({ path: info.outputPath('machine-paused.png') })
  expect(compareImages(active, dark).pass).toBe(false)
})

test('LIGHT-958 production exhausted Core emits no machine light', async ({ page }, info) => {
  await seed(page, fixture('paused'))
  await boot(page, '', origin)
  await expect(page.locator('[data-scout-machine="core"]')).toHaveAttribute('data-machine-state', 'unpowered')
  await expect(page.locator('[data-machine-light]')).toHaveCount(0)
  expect((await saved(page)).core.reserveJ60).toBe(0)
  await page.screenshot({ path: info.outputPath('core-unpowered.png') })
})

test('R1 direct Fabricator takes carried material first and keeps the output tray', async ({ page }, info) => {
  const key = 'salimon:direct-crafting-qualification'
  const read = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)!), key)
  await boot(page, '/tests/direct-crafting.html')
  await page.locator('[data-entity="scout:fabricator"]').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Use Fabricator' }).click()
  const dialog = page.getByRole('dialog', { name: 'Fabricator', exact: true })
  await expect.poll(async () => { await page.clock.runFor(32); return dialog.isVisible() }).toBe(true)
  await expect(dialog.getByRole('region', { name: 'Your Inventory' })).toBeVisible()
  await expect(dialog.getByText('2 × Banded mineral across carried inventory and authorized Scout storage')).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Review deposit' })).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Start fabrication' }).click()
  const started = await read()
  expect(started.inventory.items.mineral).toBeUndefined()
  expect(started.stores['scout:storage'].items.mineral).toBe(1)
  expect(started.stores[FABRICATOR_INPUT_ID]).toBeUndefined()
  expect(started.fabricator.job.reservedGrams).toBe(1000)
  await page.screenshot({ path: info.outputPath('direct-fabricator.png'), animations: 'disabled' })
  await walkBatchedTicks(page, [], 1200)
  await dialog.getByRole('button', { name: 'Claim output' }).click()
  expect((await read()).inventory.items[MARKER_KIT_ID]).toBe(1)
})
