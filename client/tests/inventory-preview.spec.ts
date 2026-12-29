import { test, expect, type Locator } from '@playwright/test'

/** The row of an item in one list. */
const row = (side: Locator, name: string) => side.getByRole('list', { name: /items$/ }).getByRole('listitem').filter({ hasText: name })

const url = '/tests/inventory-preview.html'
const key = 'salimon:inventory-qualification:fresh-v1'

test('inspect is module-only; split transfers conserve whole stock and unique condition across reload', async ({ page }, info) => {
  await page.goto(url)
  await page.getByRole('button', { name: 'Inspect Scout Storage' }).click()
  await expect(page.getByRole('dialog', { name: 'Scout Storage' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Your Inventory' })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: 'Inspect Scout Storage' })).toBeFocused()
  await page.getByRole('button', { name: 'Transfer cargo' }).click()
  const cabinet = page.getByRole('region', { name: 'Scout Storage' })
  const player = page.getByRole('region', { name: 'Your Inventory' })
  await expect(cabinet).toBeVisible()
  await expect(player).toBeVisible()
  const storageBox = (await cabinet.boundingBox())!, playerBox = (await player.boundingBox())!
  expect(playerBox.x - storageBox.x - storageBox.width).toBeGreaterThan(0)
  const amount = player.getByLabel('mineral quantity')
  await amount.fill('1.5')
  await expect(player.getByRole('button', { name: /Store mineral/ })).toBeDisabled()
  await amount.fill('2')
  await player.getByRole('button', { name: 'Store 2 mineral' }).click()
  await expect(row(cabinet, 'mineral')).toContainText('×2')
  await player.getByRole('button', { name: 'Store Temperature module' }).click()
  await expect(row(cabinet, 'Temperature module')).toContainText('Condition 1000 / 1000 HP')
  await cabinet.getByRole('button', { name: 'Take 1 biomass' }).click()
  await expect(row(player, 'biomass')).toContainText('×1')
  await page.screenshot({ path: info.outputPath('scout-storage-and-player-inventory.png') })
  await page.reload()
  await expect(page.getByText('Inventory revision 3')).toBeVisible()
  await page.getByRole('button', { name: 'Transfer cargo' }).click()
  await expect(row(cabinet, 'Temperature module')).toContainText('Condition 1000 / 1000 HP')
  await expect(row(player, 'mineral')).toContainText('×1')
  await expect(row(player, 'biomass')).toContainText('×1')
})

test('two views reject stale writes and a failed browser write leaves both sides unchanged', async ({ page, context }) => {
  const other = await context.newPage()
  for (const view of [page, other]) {
    await view.goto(url)
    await view.getByRole('button', { name: 'Transfer cargo' }).click()
  }
  await page.getByRole('button', { name: 'Store 1 mineral' }).click()
  await expect(page.getByRole('status')).toHaveText('Transfer committed.')
  const before = await page.evaluate(key => localStorage.getItem(key), key)
  await other.getByRole('button', { name: 'Store 1 mineral' }).click()
  await expect(other.getByRole('status')).toHaveText('Stale inventory revision')
  await page.evaluate(key => {
    const write = Storage.prototype.setItem
    Storage.prototype.setItem = function (name, value) {
      if (name === key) throw Error('Synthetic write failed')
      return write.call(this, name, value)
    }
  }, key)
  await page.getByRole('button', { name: 'Take 1 biomass' }).click()
  await expect(page.getByRole('status')).toHaveText('Synthetic write failed')
  expect(await page.evaluate(key => localStorage.getItem(key), key)).toBe(before)
  await page.reload()
  await expect(page.getByText('Inventory revision 1')).toBeVisible()
})

test('narrow transfer keeps named sides accessible', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 720 })
  await page.goto(url)
  await page.getByRole('button', { name: 'Transfer cargo' }).click()
  await page.getByRole('tab', { name: 'Your Inventory' }).press('Enter')
  await expect(page.getByRole('tab', { name: 'Your Inventory' })).toHaveAttribute('aria-selected', 'true')
  await page.getByRole('button', { name: 'Store 1 mineral' }).click()
  await page.getByRole('tab', { name: 'Scout Storage' }).click()
  await expect(row(page.getByRole('tabpanel', { name: 'Scout Storage' }), 'mineral')).toContainText('×1')
})
