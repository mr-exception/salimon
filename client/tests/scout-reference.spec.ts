import { expect, test } from '@playwright/test'
import { compareImages } from '../scripts/visual-comparison.ts'
import { RESOURCE_SAVE_KEY } from '../src/resourceSession.ts'
import { boot, positionIn, scene, walkTicks, walkTo } from './worldJourney.ts'

test('Scout reference expedition records the exterior, cutaway, pilot, equipment and machinery', async ({ page }, info) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await boot(page, '', 'http://127.0.0.1:4175')
  const player = page.locator('[data-entity="person:player"]')
  const door = page.locator('[data-entity="scout:entry"]')
  const suit = player.locator('[data-character]')
  const capture = async (name: string) => {
    await page.mouse.move(0, 0)
    await page.clock.runFor(64)
    await expect(scene(page)).toHaveAttribute('data-render-ready', 'true')
    const image = await page.screenshot({ path: info.outputPath(`${name}.png`) })
    const repeat = await page.screenshot({ path: info.outputPath(`${name}-repeat.png`) })
    const result = compareImages(image, repeat)
    expect(result.pass, name).toBe(true)
    return { name, changedPixels: result.changedPixels, rawChangedPixels: result.rawChangedPixels }
  }
  const captures = []

  await expect(player).toHaveAttribute('data-frame', 'planet:fixture')
  await expect(suit).toHaveAttribute('data-suit-equipped', 'true')
  await expect(door).toHaveAttribute('data-door-state', 'open')
  await page.getByRole('button', { name: 'Equip gathering tool', exact: true }).click()
  await expect(suit.locator('[data-held-tool]')).toHaveCount(1)
  captures.push(await capture('01-landing-exterior'))
  await page.getByRole('button', { name: 'Stow gathering tool', exact: true }).click()

  for (const point of [[-6, 3], [-2, 3], [-2, 7]]) await walkTo(page, point, 'planet:fixture', true)
  for (const point of [[0, 7], [0, 4.7]]) await walkTo(page, point, 'ship:scout', true)
  await expect(player).toHaveAttribute('data-frame', 'ship:scout')
  await expect(suit).toHaveAttribute('data-suit-equipped', 'true')
  await page.getByRole('button', { name: 'Close door', exact: true }).click()
  await expect(door).toHaveAttribute('data-door-state', 'closed')
  await walkTicks(page, 's', 35)
  await expect(player).toHaveAttribute('data-frame', 'ship:scout')
  expect((await positionIn(page, 'ship:scout'))[1]).toBeLessThanOrEqual(4.89 + 1e-6)

  await page.getByRole('button', { name: 'Open door', exact: true }).click()
  await walkTo(page, [0, 5.5], 'ship:scout', true)
  await page.keyboard.press('e')
  await page.clock.runFor(32)
  await expect(page.getByRole('status').filter({ hasText: /doorway occupied/ })).toBeVisible()
  await expect(door).toHaveAttribute('data-door-state', 'open')
  await walkTo(page, [0, 4.7], 'ship:scout', true)
  await page.getByRole('button', { name: 'Close door', exact: true }).click()
  await expect(door).toHaveAttribute('data-door-state', 'closed')
  for (const machine of ['core', 'fabricator', 'bench']) {
    await expect(page.locator(`[data-scout-machine="${machine}"]`)).toHaveAttribute('data-machine-state', 'idle')
  }
  captures.push(await capture('02-aft-door-and-machinery'))

  const storage = page.locator('[data-entity="scout:storage"]')
  await storage.click({ button: 'right' })
  await page.getByRole('menuitem', { name: /Manage equipment and storage/ }).click()
  const inventory = page.getByRole('dialog', { name: 'Equipment and storage' })
  await expect.poll(async () => {
    await page.clock.runFor(32)
    return inventory.isVisible()
  }).toBe(true)
  await expect(storage.locator('[data-scout-fixture="storage"]')).toHaveAttribute('data-fixture-state', 'equipment-access')
  await inventory.hover()
  await page.mouse.wheel(0, 680)
  await expect(inventory.locator('[data-equipment-icon]').first()).toBeInViewport()
  captures.push(await capture('03-equipment-inventory'))

  await inventory.getByRole('button', { name: 'Store suit', exact: true }).click()
  await inventory.getByRole('button', { name: 'Confirm equipment change' }).click()
  await expect(suit).toHaveAttribute('data-suit-equipped', 'false')
  await page.keyboard.press('Escape')
  for (const point of [[0, 4.2], [0, 2], [0, .5]]) await walkTo(page, point, 'ship:scout', true)
  await expect(page.locator('[data-scout-habitation]')).toBeVisible()
  captures.push(await capture('04-cabin-and-unequipped-pilot'))

  const before = await positionIn(page, 'ship:scout')
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')))
  await page.reload()
  await expect.poll(async () => {
    await page.clock.runFor(50)
    return scene(page).getAttribute('data-render-ready')
  }).toBe('true')
  await expect(door).toHaveAttribute('data-door-state', 'closed')
  await expect(suit).toHaveAttribute('data-suit-equipped', 'false')
  expect(await positionIn(page, 'ship:scout')).toEqual(before)
  const saved = await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), RESOURCE_SAVE_KEY)
  expect(saved.inventory.equipment.instances[0].location.kind).toBe('drawer')

  for (const point of [[1.35, .5], [1.35, -1.65], [0, -1.65], [0, -3.1]]) {
    await walkTo(page, point, 'ship:scout', true)
  }
  await expect(page.locator('[data-scout-fixture="seat"]')).toHaveAttribute('data-fixture-state', 'vacant')
  await expect(page.locator('[data-scout-fixture="desk"]')).toHaveAttribute('data-fixture-state', 'powered')
  captures.push(await capture('05-physical-cockpit'))
  await page.getByRole('button', { name: 'Use cockpit', exact: true }).click()
  await page.clock.runFor(64)
  await expect(page.locator('.panoramic')).toBeVisible()
  await expect(page.locator('[data-boarding-door-status]')).toHaveText('Aft door: closed')
  expect(errors).toEqual([])
  await info.attach('scout-reference.json', {
    body: JSON.stringify({ captures, viewport: page.viewportSize(), dpr: 1, before, clock: '2026-11-04T00:00:00Z',
      seed: 'built default expedition', input: 'Playwright mouse and keyboard', ownerVisualDecision: 'pending' }),
    contentType: 'application/json',
  })
})
