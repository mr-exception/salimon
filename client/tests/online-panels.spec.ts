import { expect, test, type Page } from '@playwright/test'

const url = '/tests/online-panels.html'
const feedback = (page: Page) => page.getByRole('status', { name: 'Server feedback' })
const requests = (page: Page) => page.evaluate(() => window.server.requests.map(({ intent }) => intent))

async function open(page: Page, name: string) {
  await page.goto(url)
  await page.getByRole('button', { name: 'Open ' + name }).click()
}

test('storage moves items and gear only after the server commits', async ({ page }, info) => {
  await open(page, 'storage')
  const cabinet = page.getByRole('region', { name: 'Scout Storage', exact: true }), player = page.getByRole('region', { name: 'Your Inventory' })
  await expect(player).toContainText('7500 / 10000 g · 3 / 12 slots')
  await player.getByLabel('Banded mineral quantity').fill('2')
  await player.getByRole('button', { name: 'Store 2 Banded mineral' }).click()
  expect(await requests(page)).toHaveLength(0)
  await page.evaluate(() => { window.server.network = 'hold' })
  await page.getByRole('button', { name: 'Confirm store' }).click()
  await expect(feedback(page)).toHaveText('Waiting for the server.')
  await expect(cabinet.getByText('Banded mineral × 9')).toBeVisible()
  await expect(player.getByRole('button', { name: /Store .* Plate biomass/ })).toBeDisabled()
  expect(await page.evaluate(() => window.cues)).toEqual([])
  await page.evaluate(() => window.server.release())
  await expect(feedback(page)).toHaveText('Stored in Scout Storage.')
  await expect(cabinet.getByText('Banded mineral × 11')).toBeVisible()
  expect(await page.evaluate(() => window.cues)).toEqual(['uiConfirm'])
  await player.getByRole('button', { name: 'Store Basic spacesuit' }).click()
  await page.getByRole('button', { name: 'Confirm store' }).click()
  await expect(cabinet.getByText(/Basic spacesuit · condition/)).toBeVisible()
  // The stored suit keeps its module, and both count towards the weight.
  await expect(cabinet).toContainText('16500 / 50000 g')
  await page.screenshot({ path: info.outputPath('storage.png') })
  expect((await requests(page)).map(({ kind }) => kind)).toEqual(['move-items', 'move-gear'])
})

test('storage refuses what does not fit without asking, and shows changes by others', async ({ page }) => {
  await open(page, 'storage')
  const cabinet = page.getByRole('region', { name: 'Scout Storage', exact: true })
  await cabinet.getByLabel('Banded mineral quantity').fill('9')
  await cabinet.getByRole('button', { name: 'Take 9 Banded mineral' }).click()
  await page.getByRole('button', { name: 'Confirm take' }).click()
  await expect(feedback(page)).toHaveText(/This does not fit/)
  expect(await requests(page)).toHaveLength(0)
  await cabinet.getByRole('button', { name: /Take .* Plate biomass/ }).click()
  await page.evaluate(() => {
    const { server } = window, store = server.goods.stores['cargo:scout-1']!
    server.goods = { ...server.goods, stores: { 'cargo:scout-1': { ...store, items: { mineral: 1 } } } }
    server.shipRevision++
    server.publish()
  })
  await page.getByRole('button', { name: 'Confirm take' }).click()
  await expect(page.getByText('Cargo changed. Review a new transfer.')).toBeVisible()
  expect(await requests(page)).toHaveLength(0)
  await page.evaluate(() => { window.server.inReach = false; window.server.publish() })
  await expect(page.getByText(/Scout Storage is out of reach/)).toBeVisible()
})

test('storage recovers a lost answer once, and a busy server can be asked again', async ({ page }, info) => {
  await page.setViewportSize({ width: 420, height: 800 })
  await open(page, 'storage')
  const cabinet = page.getByRole('region', { name: 'Scout Storage', exact: true })
  await page.evaluate(() => { window.server.network = 'lose' })
  await cabinet.getByRole('button', { name: 'Take 1 Plate biomass' }).click()
  await page.getByRole('button', { name: 'Confirm take' }).click()
  await expect(feedback(page)).toHaveText(/Connection lost. No answer from the server yet/)
  await expect(page.getByRole('button', { name: 'Ask the server again' })).toHaveCount(0)
  await expect(cabinet.getByRole('button', { name: /Take .* Plate biomass/ })).toBeDisabled()
  await page.screenshot({ path: info.outputPath('storage-lost-connection.png') })
  await page.evaluate(() => window.server.reconnect())
  await expect(feedback(page)).toHaveText('Moved to your inventory.')
  await expect(cabinet.getByText('Plate biomass × 3')).toBeVisible()
  await page.evaluate(() => { window.server.network = 'busy' })
  await cabinet.getByRole('button', { name: 'Take 1 Plate biomass' }).click()
  await page.getByRole('button', { name: 'Confirm take' }).click()
  await page.evaluate(() => { window.server.network = 'up' })
  await page.getByRole('button', { name: 'Ask the server again' }).click()
  await expect(cabinet.getByText('Plate biomass × 2')).toBeVisible()
})

test('Core fuel, repair and upgrade follow the server', async ({ page }, info) => {
  await open(page, 'core')
  const core = page.getByRole('region', { name: 'Energy Core', exact: true })
  await expect(core).toContainText('Energy reserve: 45 GJ / 60 GJ')
  await core.getByRole('button', { name: 'Load position 2' }).click()
  await expect(feedback(page)).toHaveText('Banded mineral loaded.')
  await core.getByRole('button', { name: 'Withdraw position 2' }).click()
  await expect(feedback(page)).toHaveText('Banded mineral moved to your inventory.')
  await core.getByRole('button', { name: 'Load position 1' }).click()
  await expect(core.getByRole('button', { name: 'Withdraw position 1' })).toBeVisible()
  await page.evaluate(() => window.server.step(60))
  await expect(core).toContainText('Position 1 left: 96 / 100 %')
  await expect(core.getByRole('button', { name: 'Withdraw position 1' })).toHaveCount(0)
  // Conversion alone never makes the next request stale. The Core is slightly worn now.
  await page.evaluate(() => {
    const { server } = window, { inventory, machines } = server.goods
    server.goods = { ...server.goods, inventory: { ...inventory, items: { mineral: 6, biomass: 2 }, equipment: { version: 1, generation: 0, instances: [] } },
      machines: { ...machines, modules: { ...machines.modules, core: { ...machines.modules.core, durability: '850/1' } } } }
    server.carriedRevision++
    server.publish()
  })
  await core.getByLabel('Mineral to spend').selectOption('2')
  await core.getByRole('button', { name: 'Restore up to 200 points' }).click()
  await expect(core).toContainText('Condition: 1000 / 1000 points')
  await core.getByRole('button', { name: 'Upgrade capacity' }).click()
  await expect(feedback(page)).toHaveText('Capacity upgraded to level 1.')
  await expect(core).toContainText('/ 90 GJ')
  await expect(core.getByRole('button', { name: 'Upgrade generation' })).toHaveAttribute('aria-disabled', 'true')
  await page.screenshot({ path: info.outputPath('core.png'), fullPage: true })
  expect((await requests(page)).map(({ kind }) => kind)).toEqual(['load-fuel', 'take-fuel', 'load-fuel', 'repair-module', 'upgrade-module'])
})

test('a storage upgrade closes the storage until the ship has paid for it', async ({ page }) => {
  await open(page, 'storage')
  const cabinet = page.getByRole('region', { name: 'Scout Storage', exact: true })
  await cabinet.getByRole('button', { name: 'Take 1 Banded mineral' }).click()
  await page.getByRole('button', { name: 'Confirm take' }).click()
  await cabinet.getByRole('button', { name: 'Upgrade capacity' }).click()
  await expect(feedback(page)).toHaveText(/out of use until its upgrade is done/)
  await expect(cabinet.getByRole('button', { name: 'Take 1 Banded mineral' })).toBeDisabled()
  await page.evaluate(() => window.server.step(3600))
  await expect(cabinet).toContainText('/ 75000 g')
  await expect(cabinet.getByRole('button', { name: 'Take 1 Banded mineral' })).toBeEnabled()
})
