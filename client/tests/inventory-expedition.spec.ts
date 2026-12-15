import { expect, test } from '@playwright/test'
import { RESOURCE_SAVE_KEY } from '../src/resourceSession.ts'
import { scene, waitForWorldCapture, walkTicks, walkTo } from './worldJourney.ts'

const path = '/tests/inventory-expedition.html'
const fixtureKey = 'salimon:qualification:r1-expedition-v1'
const cargo = (page: import('@playwright/test').Page) =>
  page.evaluate(key => JSON.parse(localStorage.getItem(key)!).cargo as string | null, fixtureKey)

test('New journey opens the real world and transfers count cargo through reachable Scout Storage', async ({ page }, info) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.clock.install({ time: new Date('2026-12-15T00:00:00Z') })
  await page.clock.pauseAt(new Date('2026-12-15T00:00:01Z'))
  await page.goto(path)
  await page.getByRole('button', { name: 'New journey', exact: true }).click()
  const ready = async () => {
    await expect.poll(async () => {
      await page.clock.runFor(50)
      return scene(page).isVisible()
    }).toBe(true)
    await expect.poll(async () => {
      await page.clock.runFor(50)
      return scene(page).getAttribute('data-render-ready')
    }).toBe('true')
  }
  await ready()
  await page.getByRole('button', { name: /Field inventory/ }).click()
  await expect(page.getByText('3500 / 10000 g · 2 / 12 slots')).toBeVisible()
  await expect(page.getByText('mineral × 3')).toBeVisible()
  await page.getByRole('button', { name: 'Close inventory' }).click()
  await scene(page).focus()
  const dialog = page.getByRole('dialog', { name: 'Scout Storage', exact: true })
  await page.keyboard.press('e')
  await expect(dialog).toHaveCount(0)
  await page.keyboard.press('Escape')
  await scene(page).focus()
  await walkTicks(page, 'w', 75)
  await walkTicks(page, 'a', 25)
  for (const target of [[-6, 3], [-2, 3], [-2, 7]]) await walkTo(page, target, 'planet:fixture', true)
  for (const target of [[0, 7], [.5, 4.25]]) await walkTo(page, target, 'ship:scout', true)
  const openStorage = async () => {
    await page.clock.runFor(50)
    await expect(page.locator('[data-prompt]')).toContainText('Scout Storage')
    await page.keyboard.press('e')
    await expect(dialog).toBeVisible()
  }
  await openStorage()
  const cabinet = dialog.getByRole('region', { name: 'Scout Storage' })
  const player = dialog.getByRole('region', { name: 'Your Inventory' })
  await expect(cabinet.getByText('1000 / 50000 g · 1 / 12 slots')).toBeVisible()
  expect((await player.boundingBox())!.x - (await cabinet.boundingBox())!.x - (await cabinet.boundingBox())!.width).toBeGreaterThan(0)
  await player.getByLabel('mineral quantity').fill('2')
  await player.getByRole('button', { name: 'Store 2 mineral' }).click()
  await expect(cabinet.getByText('mineral × 2')).toBeVisible()
  await cabinet.getByRole('button', { name: 'Take 1 biomass' }).click()
  await expect(player.getByText('biomass × 1')).toBeVisible()
  await player.getByRole('button', { name: 'Store Temperature module' }).click()
  await expect(cabinet.getByText('Temperature module · condition 1000/1')).toBeVisible()
  const committed = (await cargo(page))!
  expect(JSON.parse(committed).revision).toBe(3)
  await waitForWorldCapture(page)
  await page.screenshot({ path: info.outputPath('scout-storage-new-journey.png') })

  await page.evaluate(key => {
    const write = Storage.prototype.setItem
    Storage.prototype.setItem = function (name, value) {
      if (name === key && JSON.parse(value).cargo !== JSON.parse(this.getItem(name)!).cargo) throw Error('Synthetic cargo write failure')
      return write.call(this, name, value)
    }
  }, fixtureKey)
  await cabinet.getByRole('button', { name: 'Take 1 biomass' }).click()
  await expect(dialog.getByRole('status')).toHaveText('Synthetic cargo write failure')
  expect(await cargo(page)).toBe(committed)
  await expect(player.getByText('biomass × 1')).toBeVisible()
  await expect(cabinet.getByText('biomass × 1')).toBeVisible()
  await page.reload()
  await ready()
  await openStorage()
  await expect(cabinet.getByText('mineral × 2')).toBeVisible()
  await expect(player.getByText('biomass × 1')).toBeVisible()
  expect(await cargo(page)).toBe(committed)
  expect(await page.evaluate(key => localStorage.getItem(key), RESOURCE_SAVE_KEY)).toBeNull()
  await page.goto(path)
  await page.getByRole('button', { name: 'New journey', exact: true }).click()
  await page.getByRole('button', { name: 'Replace saved expedition', exact: true }).click()
  await ready()
  expect(await cargo(page)).toBeNull()
  await page.getByRole('button', { name: /Field inventory/ }).click()
  await expect(page.getByText('mineral × 3')).toBeVisible()
  expect(errors).toEqual([])
})
