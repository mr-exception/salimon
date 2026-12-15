import { expect, test, type Page } from '@playwright/test'
import { RESOURCE_SAVE_KEY, type ResourceSave } from '../src/resourceSession.ts'
import { SCOUT_RESOURCE_CONTAINER_ID } from '../src/scoutResourceContainer.ts'
import { scene, waitForWorldCapture, walkTicks, walkTo } from './worldJourney.ts'

test.use({ baseURL: 'http://127.0.0.1:4482' })

const saved = (page: Page): Promise<ResourceSave> =>
  page.evaluate(key => JSON.parse(localStorage.getItem(key)!), RESOURCE_SAVE_KEY)

test('New journey gathers whole items and commits Scout cargo in the normal built game', async ({ page }, info) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.clock.install({ time: new Date('2026-12-15T00:00:00Z') })
  await page.clock.pauseAt(new Date('2026-12-15T00:00:01Z'))
  await page.goto('/')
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
  await expect(page.locator('[data-inventory-weight]')).toHaveText('0 / 10 kg')
  await expect(page.locator('[data-inventory-slots]')).toHaveText('0 / 12 slots')
  await scene(page).focus()
  await walkTicks(page, 'w', 75)
  await walkTicks(page, 'a', 25)
  await page.getByRole('button', { name: 'Equip gathering tool' }).click()
  await page.keyboard.press('e')
  await walkTicks(page, [], 59)
  const source = 'source:landing:mineral:01'
  expect((await saved(page)).inventory.items.mineral).toBeUndefined()
  await expect(page.locator('[data-source-summary]')).toContainText('60 items remaining')
  await expect(page.getByRole('progressbar', { name: 'Next whole item extraction interval' })).toBeVisible()
  await page.screenshot({ path: info.outputPath('gathering-work-cycle.png') })
  await walkTicks(page, [], 1)
  expect((await saved(page)).inventory.items.mineral).toBe(1)
  await walkTicks(page, [], 60)
  await page.keyboard.press('Escape')
  const gathered = await saved(page)
  expect(gathered.inventory.items.mineral).toBe(2)
  expect(gathered.inventory.quantities).toEqual({})
  expect(gathered.sources[source]!.remainingCount).toBe(58)
  await expect(page.locator('[data-source-summary]')).toContainText('58 items remaining')
  await expect(page.locator('[data-inventory-slots]')).toHaveText('1 / 12 slots')
  for (const target of [[-6, 3], [-2, 3], [-2, 7]]) await walkTo(page, target, 'planet:fixture', true)
  for (const target of [[0, 7], [.5, 4.25]]) await walkTo(page, target, 'ship:scout', true)

  const dialog = page.getByRole('dialog', { name: 'Scout Storage', exact: true })
  const openStorage = async () => {
    await page.clock.runFor(50)
    await expect(page.locator('[data-prompt]')).toContainText('Scout Storage')
    await page.keyboard.press('e')
    await expect(dialog).toBeVisible()
  }
  await openStorage()
  const cabinet = dialog.getByRole('region', { name: 'Scout Storage' })
  const player = dialog.getByRole('region', { name: 'Your Inventory' })
  await expect(cabinet.getByText('0 / 50000 g · 0 / 12 slots')).toBeVisible()
  const left = (await cabinet.boundingBox())!, right = (await player.boundingBox())!
  expect(right.x - left.x - left.width).toBeGreaterThan(0)
  await player.getByLabel('Banded mineral quantity').fill('0.5')
  await expect(player.getByRole('button', { name: 'Store Banded mineral' })).toBeDisabled()
  await player.getByLabel('Banded mineral quantity').fill('2')
  await player.getByText('Banded mineral × 2').dragTo(cabinet)
  await expect(dialog.getByRole('button', { name: 'Confirm store' })).toBeFocused()
  expect((await saved(page)).stores[SCOUT_RESOURCE_CONTAINER_ID]!.items?.mineral).toBeUndefined()
  await dialog.getByRole('button', { name: 'Cancel transfer' }).click()
  await player.getByRole('button', { name: 'Store 2 Banded mineral' }).click()
  await dialog.getByRole('button', { name: 'Confirm store' }).click()
  await expect(cabinet.getByText('Banded mineral × 2')).toBeVisible()
  await cabinet.getByRole('button', { name: 'Take 1 Banded mineral' }).click()
  await dialog.getByRole('button', { name: 'Confirm take' }).click()
  await expect(player.getByText('Banded mineral × 1')).toBeVisible()
  await expect(cabinet.getByText('Banded mineral × 1')).toBeVisible()
  const committed = await saved(page)
  expect(committed.inventory.items.mineral).toBe(1)
  expect(committed.stores[SCOUT_RESOURCE_CONTAINER_ID]!.items?.mineral).toBe(1)
  expect(committed.sources[source]!.remainingCount).toBe(58)
  await waitForWorldCapture(page)
  await page.screenshot({ path: info.outputPath('scout-storage-normal-new-journey.png') })

  await page.evaluate(({ key, id }) => {
    const write = Storage.prototype.setItem
    Storage.prototype.setItem = function (name, value) {
      if (name === key && JSON.parse(value).stores[id].items.mineral !== JSON.parse(this.getItem(name)!).stores[id].items.mineral) {
        throw Error('Synthetic cargo write failure')
      }
      return write.call(this, name, value)
    }
  }, { key: RESOURCE_SAVE_KEY, id: SCOUT_RESOURCE_CONTAINER_ID })
  const beforeFailure = await page.evaluate(key => localStorage.getItem(key), RESOURCE_SAVE_KEY)
  await cabinet.getByRole('button', { name: 'Take 1 Banded mineral' }).click()
  await dialog.getByRole('button', { name: 'Confirm take' }).click()
  await expect(dialog.getByRole('status')).toContainText(/save|storage/i)
  expect(await page.evaluate(key => localStorage.getItem(key), RESOURCE_SAVE_KEY)).toBe(beforeFailure)
  await expect(player.getByText('Banded mineral × 1')).toBeVisible()
  await expect(cabinet.getByText('Banded mineral × 1')).toBeVisible()
  await page.reload()
  await ready()
  await openStorage()
  await expect(cabinet.getByText('Banded mineral × 1')).toBeVisible()
  await expect(player.getByText('Banded mineral × 1')).toBeVisible()
  expect(errors).toEqual([])
})
