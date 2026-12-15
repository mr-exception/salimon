import { expect, test } from '@playwright/test'
import type { ResourceSave } from '../src/resourceCatalog.ts'
import { boot, walkTicks } from './worldJourney.ts'

test('configured recipes use the live construction and bench controls on a fresh expedition', async ({ page }, info) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  const key = 'salimon:counted-maintenance-qualification', site = 'scout:qualification-placeholder'
  const read = (): Promise<ResourceSave> => page.evaluate(key => JSON.parse(localStorage.getItem(key)!), key)
  const use = async (id: string, action: string, title: string) => {
    await page.locator(`[data-entity="${id}"]`).click({ button: 'right' })
    await page.getByRole('menuitem', { name: action }).click()
    const dialog = page.getByRole('dialog', { name: title, exact: true })
    await expect.poll(async () => { await page.clock.runFor(32); return dialog.isVisible() }).toBe(true)
    return dialog
  }
  await boot(page, '/tests/counted-maintenance.html', 'http://127.0.0.1:4481')
  const initial = await read()
  const construction = await use(site, 'Contribute materials', 'Construction placeholder')
  await construction.getByLabel('Banded mineral quantity').fill('0.5')
  await expect(construction.getByRole('button', { name: 'Contribute Banded mineral' })).toBeDisabled()
  await construction.getByLabel('Banded mineral quantity').fill('1')
  await construction.getByRole('button', { name: 'Contribute Banded mineral' }).click()
  await expect(construction.getByText('1 / 2', { exact: true })).toBeVisible()
  expect((await read()).stores[site]!.items?.mineral).toBe(1)
  expect((await read()).inventory.items.mineral).toBe(3)
  await page.screenshot({ path: info.outputPath('counted-construction.png'), animations: 'disabled' })
  await page.keyboard.press('Escape')
  await expect(construction).toHaveCount(0)

  const bench = await use('scout:gear-bench', 'Use Gear Crafting Bench', 'Gear Crafting Bench')
  const suit = initial.inventory.equipment!.instances[0]!
  await bench.getByLabel('Spacesuit to repair').selectOption(suit.id)
  await bench.getByLabel('HP to restore').fill('0.5')
  await expect(bench.getByText('From carried inventory: 1 × Banded mineral', { exact: false })).toBeVisible()
  await bench.getByRole('button', { name: 'Upgrade gathering tool' }).scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath('counted-repair-and-tool.png'), animations: 'disabled' })
  await bench.getByRole('button', { name: 'Start suit repair' }).click()
  expect((await read()).inventory.items.mineral).toBe(2)
  await walkTicks(page, [], 3)
  await expect(bench.locator('[data-bench-tray]')).toContainText('Repaired spacesuit')
  await bench.getByRole('button', { name: 'Claim equipment' }).click()
  expect((await read()).inventory.equipment!.instances[0]).toEqual({ ...suit, remaining: '1000/1' })
  await bench.getByRole('button', { name: 'Upgrade gathering tool' }).click()
  await expect(bench.getByRole('button', { name: 'Upgrade gathering tool' })).toHaveCount(0)
  expect((await read()).toolUpgrades).toEqual(['qualification-tool-upgrade'])
  expect((await read()).inventory.items.mineral).toBe(1)

  await page.reload()
  await expect.poll(async () => { await page.clock.runFor(50); return (await read()).toolUpgrades }).toEqual(['qualification-tool-upgrade'])
  const restored = await use(site, 'Contribute materials', 'Construction placeholder')
  await expect(restored.getByText('1 / 2', { exact: true })).toBeVisible()
  await restored.getByRole('button', { name: 'Contribute Banded mineral' }).click()
  await expect(restored.getByText('All materials contributed')).toBeVisible()
  const funded = await read()
  expect(funded.inventory.items.mineral).toBeUndefined()
  expect(funded.stores[site]!.items?.mineral).toBe(2)
  expect(funded.sources['source:landing:mineral:01']!.remainingCount).toBe(56)
  expect(errors).toEqual([])
})
