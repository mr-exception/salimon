import { expect, test, type Locator, type Page } from '@playwright/test'
import type { SampleServer } from './online-panels/sampleServer.ts'
import motion from '../../core/src/world/publications/starter-zone-s000007-motion-v4.json' with { type: 'json' }

const url = '/tests/online-panels.html'
const feedback = (page: Page) => page.getByRole('status', { name: 'Server feedback' })
/** The row of an item in one list. */
const row = (side: Locator, name: string) => side.getByRole('list', { name: /items$/ }).getByRole('listitem').filter({ hasText: name })
const requests = (page: Page) => page.evaluate(() => window.server.requests.map(({ intent }) => intent))

/** One tile of the inventory in the equipment panel. */
const tile = (dialog: Locator, id: string) => dialog.locator(`[data-tile="${id}"]`)

/** One piece of worn gear there, or an empty place for it. */
const card = (dialog: Locator, id: string) => dialog.locator(`[data-card="${id}"]`)

async function open(page: Page, name: string) {
  await page.goto(url)
  await page.getByRole('button', { name: 'Open ' + name }).click()
}

test('storage moves items and gear only after the server commits', async ({ page }, info) => {
  await open(page, 'storage')
  const cabinet = page.getByRole('region', { name: 'Scout Storage', exact: true }), player = page.getByRole('region', { name: 'Your Inventory' })
  await expect(player).toContainText('7.5 / 10 kg3 / 12 slots · 2.5 kg free')
  await player.getByLabel('Banded mineral quantity').fill('2')
  await player.getByRole('button', { name: 'Store 2 Banded mineral' }).click()
  expect(await requests(page)).toHaveLength(0)
  await page.evaluate(() => { window.server.network = 'hold' })
  await page.getByRole('button', { name: 'Confirm store' }).click()
  await expect(feedback(page)).toHaveText('Waiting for the server.')
  await expect(row(cabinet, 'Banded mineral')).toContainText('×9')
  await expect(player.getByRole('button', { name: /Store .* Plate biomass/ })).toBeDisabled()
  expect(await page.evaluate(() => window.cues)).toEqual([])
  await page.evaluate(() => window.server.release())
  await expect(feedback(page)).toHaveText('Stored in Scout Storage.')
  await expect(row(cabinet, 'Banded mineral')).toContainText('×11')
  expect(await page.evaluate(() => window.cues)).toEqual(['uiDeposit'])
  await player.getByRole('button', { name: 'Store Basic spacesuit' }).click()
  await page.getByRole('button', { name: 'Confirm store' }).click()
  await expect(row(cabinet, 'Basic spacesuit')).toContainText(/Condition 1000 \/ 1000 HP · 3.5 kg\s*With /)
  // The stored suit keeps its module, and both count towards the weight.
  await expect(cabinet).toContainText('16.5 / 50 kg')
  await page.screenshot({ path: info.outputPath('storage.png') })
  expect((await requests(page)).map(({ kind }) => kind)).toEqual(['move-items', 'move-gear'])
})

test('storage takes a gathering tool and a ration, which only the online game has', async ({ page }) => {
  await page.goto(url)
  await page.evaluate(() => {
    const { server } = window
    server.goods = { ...server.goods, inventory: { ...server.goods.inventory, items: { 'gathering-tool': 1, 'ration:v1': 2 } } }
    server.publish()
  })
  await page.getByRole('button', { name: 'Open storage' }).click()
  await page.getByRole('button', { name: 'Store 1 Gathering tool' }).click()
  await page.getByRole('button', { name: 'Confirm store' }).click()
  await expect(feedback(page)).toHaveText('Stored in Scout Storage.')
  await expect(row(page.getByRole('region', { name: 'Scout Storage', exact: true }), 'Gathering tool')).toContainText('×1')
  await expect(row(page.getByRole('region', { name: 'Your Inventory' }), 'Ration')).toContainText('×2')
})

test('storage refuses what does not fit without asking, and shows changes by others', async ({ page }) => {
  await open(page, 'storage')
  const cabinet = page.getByRole('region', { name: 'Scout Storage', exact: true })
  await cabinet.getByLabel('Banded mineral quantity').fill('9')
  await expect(cabinet.getByRole('button', { name: 'Take 9 Banded mineral' })).toBeDisabled()
  await expect(cabinet.getByRole('button', { name: 'Take 9 Banded mineral' })).toHaveAccessibleDescription('Only 2 fit.')
  await cabinet.getByRole('button', { name: 'Max Banded mineral' }).click()
  await expect(cabinet.getByRole('button', { name: 'Take 2 Banded mineral' })).toBeEnabled()
  await cabinet.getByLabel('Banded mineral quantity').fill('1.5')
  await expect(cabinet.getByRole('button', { name: 'Take Banded mineral' })).toHaveAccessibleDescription('Enter a whole number from 1 to 9.')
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

test('storage and locker keep both sides, the review and the way out in view at every desktop size', async ({ page }) => {
  for (const [width, height] of [[960, 600], [1280, 720], [1920, 1080]] as const) for (const scale of ['100', '125']) for (const name of ['storage', 'locker']) {
    await page.setViewportSize({ width, height })
    await page.goto(url)
    await page.locator('main').evaluate((main, value) => { main.dataset.uiScale = value }, scale)
    await page.evaluate(() => {
      const { server } = window, store = server.goods.stores['cargo:scout-1']!
      server.goods = { ...server.goods, stores: { 'cargo:scout-1': { ...store, items: { ...store.items, 'gathering-tool': 3, 'ration:v1': 5 } } } }
      server.publish()
    })
    await page.getByRole('button', { name: 'Open ' + name }).click()
    const dialog = page.getByRole('dialog'), where = `${name} ${width} at ${scale}`
    if (name === 'storage') await dialog.getByRole('button', { name: 'Store 1 Banded mineral' }).click()
    else await dialog.getByRole('button', { name: 'Plan the locker' }).click()
    const pinned = name === 'storage' ? ['Confirm store', 'Cancel transfer', 'Close Scout Storage'] : ['Close Utility locker']
    for (const button of pinned) await expect(dialog.getByRole('button', { name: button }), where).toBeInViewport({ ratio: 1 })
    const fit = await dialog.evaluate(el => {
      const { x, y, right, bottom } = el.getBoundingClientRect(), panes = [...el.querySelectorAll('.ui-transfer-surface')].map(pane => pane.getBoundingClientRect())
      return { inside: x >= 0 && y >= 0 && right <= innerWidth && bottom <= innerHeight, paired: panes[0]!.right <= panes[1]!.x && panes[0]!.y === panes[1]!.y,
        clipped: [el, ...el.querySelectorAll('*')].filter(node => getComputedStyle(node).overflowX !== 'visible' && node.scrollWidth > node.clientWidth).length, still: el.scrollHeight <= el.clientHeight }
    })
    expect(fit, where).toEqual({ inside: true, paired: true, clipped: 0, still: true })
  }
})

test('a transfer is reviewed with the keyboard, and Escape only drops the draft', async ({ page }) => {
  await open(page, 'storage')
  const dialog = page.getByRole('dialog', { name: 'Scout Storage' }), player = page.getByRole('region', { name: 'Your Inventory' })
  const review = dialog.getByRole('group', { name: 'Review the transfer' }), store = player.getByRole('button', { name: /^Store .*Banded mineral/ })
  await player.getByRole('button', { name: 'Max Banded mineral' }).press('Enter')
  await store.press('Enter')
  await expect(review).toContainText('3 × Banded mineral · 3 kg')
  await expect(review).toContainText('Scout Storage then holds 14 / 50 kg in 4 / 12 slots.')
  await expect(review.getByRole('button', { name: 'Confirm store' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(review).toHaveCount(0)
  await expect(store).toBeFocused()
  expect(await requests(page)).toHaveLength(0)
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await expect(feedback(page)).toHaveText('Stored in Scout Storage.')
  // The row went with its last item, so the dialog has the focus.
  await expect(store).toHaveCount(0)
  await expect(dialog).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  expect(await requests(page)).toHaveLength(1)
})

test('full slots stop items and gear before anything is asked, and a lost connection stops the locker plan', async ({ page }) => {
  await page.goto(url)
  await page.evaluate(() => {
    const { server } = window, store = server.goods.stores['cargo:scout-1']!
    server.goods = { ...server.goods, stores: { 'cargo:scout-1': { ...store, items: { 'gathering-tool': 11, mineral: 4 } } } }
    server.publish()
  })
  await page.getByRole('button', { name: 'Open storage' }).click()
  const player = page.getByRole('region', { name: 'Your Inventory' })
  for (const name of ['Store 1 Plate biomass', 'Store Basic spacesuit']) {
    await expect(player.getByRole('button', { name })).toBeDisabled()
    await expect(player.getByRole('button', { name })).toHaveAccessibleDescription('There is no room for this.')
  }
  // The last stack of mineral has room for one more.
  await player.getByRole('button', { name: 'Max Banded mineral' }).click()
  await player.getByRole('button', { name: 'Store 1 Banded mineral' }).click()
  await page.getByRole('button', { name: 'Confirm store' }).click()
  await expect(feedback(page)).toHaveText('Stored in Scout Storage.')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Open locker' }).click()
  await page.evaluate(() => { const { server } = window; server.disconnect() })
  await expect(page.getByRole('button', { name: 'Plan the locker' })).toBeDisabled()
  await expect(feedback(page)).toHaveText(/Connection lost/)
  expect(await requests(page)).toHaveLength(1)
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
  await expect(row(cabinet, 'Plate biomass')).toContainText('×3')
  await page.evaluate(() => { window.server.network = 'busy' })
  await cabinet.getByRole('button', { name: 'Take 1 Plate biomass' }).click()
  await page.getByRole('button', { name: 'Confirm take' }).click()
  await page.evaluate(() => { window.server.network = 'up' })
  await page.getByRole('button', { name: 'Ask the server again' }).click()
  await expect(row(cabinet, 'Plate biomass')).toContainText('×2')
})

test('Core fuel, repair and upgrade follow the server', async ({ page }, info) => {
  await open(page, 'core')
  const core = page.getByRole('dialog', { name: 'Energy Core' })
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

/** Sets what the Core holds. `left` is the share of its energy that an item still has. */
const fillCore = (page: Page, fill: { fuel?: readonly (readonly [itemId: 'mineral' | 'biomass', left: number] | null)[]; charge?: 'full' | 'empty'; broken?: boolean; items?: Record<string, number> }) => page.evaluate(({ fuel, charge, broken, items }) => {
  const { server } = window, { inventory, machines } = server.goods, { power } = machines, yields = { mineral: 500_000_000, biomass: 1_000_000_000 }
  server.goods = { ...server.goods, inventory: { ...inventory, ...(items && { items }) }, machines: { ...machines,
    ...(fuel && { fuel: { ...machines.fuel, queue: fuel.map(item => item && { itemId: item[0], generatedJ60: String(Math.round((1 - item[1]) * yields[item[0]]) * 60) }) } }),
    ...(charge && { power: { ...power, freeQ: charge === 'full' ? power.capacityQ - power.safetyQ : 0, ...(charge === 'empty' && { safetyQ: 0 }) } }),
    ...(broken && { modules: { ...machines.modules, core: { ...machines.modules.core, durability: '0/1' } } }) } }
  server.carriedRevision++
  server.shipRevision++
  server.publish()
}, fill)

test('the Energy Core shows each fuel position, and says what it does with the fuel', async ({ page }) => {
  await open(page, 'core')
  const dialog = page.getByRole('dialog', { name: 'Energy Core' }), status = dialog.getByRole('status', { name: 'Core operating status' })
  const positions = dialog.getByRole('list', { name: 'Core fuel positions' }).getByRole('listitem'), load = (position: number) => dialog.getByRole('button', { name: `Load position ${position}` })
  await expect(positions).toHaveCount(5)
  await expect(status).toHaveText('No fuel loaded')
  await expect(dialog.getByRole('radio', { name: 'Banded mineral' })).toHaveAccessibleDescription('500 MJ and 1 kg each 3 carried')
  // The arrow keys choose the fuel, and the focus never leaves the dialog when a button goes.
  await dialog.getByRole('radio', { name: 'Banded mineral' }).focus()
  await page.keyboard.press('ArrowDown')
  await expect(dialog.getByRole('radio', { name: 'Plate biomass' })).toBeChecked()
  await load(3).press('Enter')
  await expect(positions.nth(2)).toContainText('Position 3 · Plate biomass1 GJ · 0.5 kgWaiting')
  await expect(dialog).toBeFocused()
  await expect(dialog.getByRole('region', { name: 'Fuel' })).toContainText('1 / 5 positions · 0.5 kg')
  await load(1).press('Enter')
  await expect(feedback(page)).toHaveText('Plate biomass loaded.')
  // Nothing is left of the chosen fuel, and the panel says so before asking.
  await expect(load(2)).toHaveAccessibleDescription('You carry no Plate biomass.')
  await load(2).press('Enter')
  expect(await requests(page)).toHaveLength(2)
  // The item in use keeps its place and its whole mass, and cannot be taken.
  await fillCore(page, { fuel: [['mineral', .625], ['biomass', 1], null, ['mineral', 1], ['mineral', 1]] })
  await expect(status).toHaveText('Converting fuel')
  await expect(positions.nth(0)).toContainText('312.5 MJ of 500 MJ left · 1 kgIn use')
  await expect(positions.nth(0)).toContainText('Position 1 left: 63 / 100 %')
  await expect(positions.nth(0).getByRole('button')).toHaveCount(0)
  await expect(dialog).toContainText('The item in use cannot be withdrawn, and keeps its whole mass until it is used up.')
  await expect(positions.nth(1)).toContainText('Waiting')
  await expect(dialog.getByRole('region', { name: 'Fuel' })).toContainText('4 / 5 positions · 3.5 kg')
  await fillCore(page, { charge: 'full' })
  await expect(status).toHaveText('Reserve full · conversion waits for energy use')
  await expect(positions.nth(0)).toContainText('Waits for energy use')
  await fillCore(page, { charge: 'empty', fuel: [null, null, null, null, null] })
  await expect(status).toHaveText('Error: Reserve empty · no fuel loaded')
  await expect(dialog).toContainText('Energy reserve: 0 J / 60 GJ')
  await fillCore(page, { fuel: [['mineral', .5], null, null, null, null], broken: true })
  await expect(status).toHaveText('Error: Worn out · fuel is not converted. Repair the Core.')
  await expect(positions.nth(0)).toContainText('Stopped')
  await expect(dialog).toContainText('Worn out. It does not work until it is repaired.')
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
})

test('the Energy Core keeps fuel and inventory as they are when a load or a withdrawal fails', async ({ page }) => {
  await open(page, 'core')
  const dialog = page.getByRole('dialog', { name: 'Energy Core' }), positions = dialog.getByRole('list', { name: 'Core fuel positions' }).getByRole('listitem')
  const load = dialog.getByRole('button', { name: 'Load position 1' }), take = dialog.getByRole('button', { name: 'Withdraw position 2' })
  // Someone else fills the position while the request is on its way.
  await page.evaluate(() => { window.server.network = 'hold' })
  await load.press('Enter')
  await expect(feedback(page)).toHaveText('Waiting for the server.')
  await expect(positions.nth(0)).toContainText('Empty')
  await expect(dialog.getByRole('button', { name: 'Load position 2' })).toHaveAttribute('aria-disabled', 'true')
  await fillCore(page, { fuel: [['biomass', 1], ['mineral', 1], null, null, null] })
  await page.evaluate(() => window.server.release())
  await expect(feedback(page)).toHaveText(/because the contents changed first/)
  await expect(positions.nth(0)).toContainText('Plate biomass')
  // A full inventory leaves the fuel where it is.
  await fillCore(page, { items: { mineral: 6 } })
  await expect(take).toHaveAccessibleDescription('This does not fit. There is too little weight or too few slots left.')
  await take.press('Enter')
  expect(await requests(page)).toHaveLength(1)
  // A lost answer is asked again with the same operation, and moves the item once.
  await fillCore(page, { items: { mineral: 1 } })
  await page.evaluate(() => { window.server.network = 'lose' })
  await take.press('Enter')
  await expect(feedback(page)).toContainText('Connection lost.')
  await expect(positions.nth(1)).toContainText('Waiting')
  await page.evaluate(() => window.server.reconnect())
  await expect(feedback(page)).toHaveText('Banded mineral moved to your inventory.')
  await expect(positions.nth(1)).toContainText('Empty')
  await expect(page.getByRole('region', { name: 'Your Inventory' })).toContainText('Banded mineral×2')
  const sent = await page.evaluate(() => window.server.requests.slice(1))
  expect(new Set(sent.map(({ operationId }) => operationId)).size).toBe(1)
  expect(sent.every(({ intent }) => intent.kind === 'take-fuel' && intent.slot === 1)).toBe(true)
})

test('the Energy Core panel fits every desktop size, with the reserve and the way out in view', async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  for (const [width, height] of [[960, 600], [1280, 720], [1920, 1080]] as const) for (const scale of ['100', '125']) {
    await page.setViewportSize({ width, height })
    await open(page, 'core')
    await page.evaluate(scale => { document.querySelector<HTMLElement>('main')!.dataset.uiScale = scale }, scale)
    await fillCore(page, { fuel: [['mineral', .625], ['biomass', 1], ['mineral', 1], null, null] })
    const dialog = page.getByRole('dialog', { name: 'Energy Core' }), where = `${width} at ${scale}`
    await expect(dialog.getByRole('button', { name: 'Close Energy Core' }), where).toBeInViewport({ ratio: 1 })
    await expect(dialog.getByRole('progressbar', { name: 'Energy reserve' }), where).toBeInViewport({ ratio: 1 })
    const fit = await dialog.evaluate(el => {
      const { x, y, right, bottom } = el.getBoundingClientRect(), panes = [...el.querySelectorAll('.ui-column')].map(pane => pane.getBoundingClientRect())
      return { inside: x >= 0 && y >= 0 && right <= innerWidth && bottom <= innerHeight, paired: panes[0]!.right <= panes[1]!.x && panes[0]!.y === panes[1]!.y,
        clipped: [el, ...el.querySelectorAll('*')].filter(node => getComputedStyle(node).overflowX !== 'visible' && node.scrollWidth > node.clientWidth).length, still: el.scrollHeight <= el.clientHeight }
    })
    // The columns stack only where neither has room for its rows.
    expect(fit, where).toEqual({ inside: true, paired: width > 960 || scale === '100', clipped: 0, still: true })
    await page.screenshot({ path: info.outputPath(`core-${width}-${scale}.png`) })
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
  }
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
  await expect(cabinet).toContainText('/ 75 kg')
  await expect(cabinet.getByRole('button', { name: 'Take 1 Banded mineral' })).toBeEnabled()
})

test('one mineral makes a gathering tool, which can be stored, dropped and weighed like any item', async ({ page }, info) => {
  await open(page, 'fabricator')
  const fabricator = page.getByRole('region', { name: 'Fabricator', exact: true }), player = page.getByRole('region', { name: 'Your Inventory' })
  await fabricator.getByRole('radio', { name: 'Gathering tool' }).check()
  await expect(fabricator).toContainText('1 × Gathering tool of 1 kg in 20 s at 5 kW')
  await fabricator.getByRole('button', { name: 'Start fabrication' }).click()
  await expect(feedback(page)).toHaveText('Gathering tool started.')
  await page.evaluate(() => window.server.step(1200))
  await fabricator.getByRole('button', { name: 'Claim output' }).click()
  await expect(player).toContainText('Gathering tool×1')
  await expect(player).toContainText('7.5 / 10 kg4 / 12 slots')
  await page.screenshot({ path: info.outputPath('tool.png') })
  await page.getByRole('button', { name: 'Close Fabricator' }).click()
  await page.getByRole('button', { name: 'Open equipment' }).click()
  await page.locator('[data-tile="gathering-tool"]').click()
  await page.getByRole('button', { name: 'Drop 1 Gathering tool' }).click()
  await expect(feedback(page)).toHaveText('You dropped 1 Gathering tool.')
  expect(await requests(page)).toMatchObject([{ kind: 'start-job', recipeId: 'gathering-tool' }, { kind: 'claim-output' }, { kind: 'drop-items', itemId: 'gathering-tool', count: 1 }])
})

test('the Fabricator starts from shared stock, pauses without energy and hands over its output once', async ({ page }, info) => {
  await open(page, 'fabricator')
  const fabricator = page.getByRole('region', { name: 'Fabricator', exact: true }), player = page.getByRole('region', { name: 'Your Inventory' })
  await expect(fabricator).toContainText('1 needed · 12 available')
  await fabricator.getByRole('radio', { name: 'Ration' }).check()
  await fabricator.getByRole('button', { name: 'Start fabrication' }).click()
  await expect(feedback(page)).toHaveText('Ration started.')
  await expect(player).toContainText('Plate biomass×1')
  await expect(fabricator.getByRole('button', { name: 'Start fabrication' })).toHaveAttribute('aria-disabled', 'true')
  await page.evaluate(() => {
    const { server } = window, { machines } = server.goods
    server.step(600)
    server.goods = { ...server.goods, machines: { ...server.goods.machines, power: { ...machines.power, freeQ: 0 } } }
    server.step(1)
  })
  await expect(fabricator).toContainText('Paused · not enough energy')
  await expect(fabricator).toContainText('Ration: 50 / 100 %')
  await page.screenshot({ path: info.outputPath('fabricator.png') })
  await page.evaluate(() => {
    const { server } = window, { machines } = server.goods
    server.goods = { ...server.goods, machines: { ...machines, power: { ...machines.power, freeQ: 1_000_000_000 } } }
    server.step(600)
    server.network = 'lose'
  })
  await fabricator.getByRole('button', { name: 'Claim output' }).click()
  await page.evaluate(() => window.server.reconnect())
  await expect(feedback(page)).toHaveText('Ration moved to your inventory.')
  await expect(player).toContainText('Ration×1')
  await expect(fabricator.getByRole('button', { name: 'Claim output' })).toHaveCount(0)
})

test('the Fabricator panel shows both sources of a recipe, and says why nothing can start or be claimed', async ({ page }) => {
  await open(page, 'fabricator')
  const dialog = page.getByRole('dialog', { name: 'Fabricator' }), player = page.getByRole('region', { name: 'Your Inventory' })
  const recipe = (name: string) => dialog.getByRole('radio', { name }), start = dialog.getByRole('button', { name: 'Start fabrication' })
  const stock = async (items: Record<string, number>, stored: Record<string, number>) => page.evaluate(([items, stored]) => {
    const { server } = window, store = server.goods.stores['cargo:scout-1']!
    server.goods = { ...server.goods, inventory: { ...server.goods.inventory, items }, stores: { 'cargo:scout-1': { ...store, items: stored } } }
    server.carriedRevision++
    server.shipRevision++
    server.publish()
  }, [items, stored] as const)
  await expect(dialog.getByRole('radio')).toHaveCount(3)
  await expect(dialog.getByRole('status', { name: 'Machine status' })).toHaveText('Ready · no job and no output')
  // The arrow keys choose, and only the chosen recipe is a stop of the Tab key.
  await recipe('Field marker kit').focus()
  await page.keyboard.press('ArrowDown')
  await expect(recipe('Ration')).toBeChecked()
  await expect(recipe('Ration')).toHaveAccessibleDescription('1 Plate biomass Enough for 6')
  await page.keyboard.press('Shift+Tab')
  await expect(dialog.getByRole('button', { name: 'Close Fabricator' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(recipe('Ration')).toBeFocused()
  // What is carried goes first, then the ship's storage.
  await expect(player.getByRole('list', { name: 'Carried items' })).toContainText('Plate biomass1 for the chosen recipe×2')
  await expect(player.getByRole('list', { name: 'Stock for jobs' })).toContainText('Plate biomass×4')
  await stock({ mineral: 3 }, { biomass: 4 })
  await expect(player.getByRole('list', { name: 'Stock for jobs' })).toContainText('Plate biomass1 for the chosen recipe×4')
  await stock({ mineral: 3 }, {})
  await expect(player).toContainText('There is nothing that a job could use.')
  await expect(recipe('Ration')).toHaveAccessibleDescription('1 Plate biomass Not enough material')
  await expect(start).toHaveAccessibleDescription('Not enough carried and stored ingredients.')
  await start.press('Enter')
  expect(await requests(page)).toEqual([])
  // Someone else takes the material while the request is on its way.
  await recipe('Gathering tool').check()
  await page.evaluate(() => { window.server.network = 'hold' })
  await start.press('Enter')
  await expect(feedback(page)).toHaveText('Waiting for the server.')
  await stock({ mineral: 1 }, {})
  await page.evaluate(() => window.server.release())
  await expect(feedback(page)).toHaveText(/because the contents changed first/)
  await expect(dialog.getByRole('status', { name: 'Machine status' })).toHaveText('Ready · no job and no output')
  await start.press('Enter')
  await expect(feedback(page)).toHaveText('Gathering tool started.')
  await expect(start).toHaveAccessibleDescription('One job is active.')
  await page.evaluate(() => window.server.step(600))
  await expect(dialog).toContainText('10 of 20 s of work done at 5 kW.')
  await page.evaluate(() => window.server.step(600))
  await expect(start).toHaveAccessibleDescription('Claim the output first.')
  // A full load leaves the output where it is, and room lets it be claimed once.
  await stock({ mineral: 6 }, {})
  const claim = dialog.getByRole('button', { name: 'Claim output' })
  await expect(claim).toHaveAccessibleDescription('This does not fit. There is too little weight or too few slots left.')
  await claim.press('Enter')
  await stock({ mineral: 1 }, {})
  await claim.press('Enter')
  await expect(feedback(page)).toHaveText('Gathering tool moved to your inventory.')
  await expect(claim).toHaveCount(0)
  await expect(dialog).toBeFocused()
  await expect(player).toContainText('Gathering tool×1')
  expect((await requests(page)).map(({ kind }) => kind)).toEqual(['start-job', 'start-job', 'claim-output'])
})

test('the Fabricator panel fits every desktop size, with starting and closing always in view', async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  for (const [width, height] of [[960, 600], [1280, 720], [1920, 1080]] as const) for (const scale of ['100', '125']) for (const machine of ['ready', 'paused', 'complete'] as const) {
    await page.setViewportSize({ width, height })
    await open(page, 'fabricator')
    await page.evaluate(([scale, machine]) => {
      document.querySelector<HTMLElement>('main')!.dataset.uiScale = scale
      const { server } = window, { inventory, stores, machines } = server.goods, store = stores['cargo:scout-1']!
      const job = { id: 1, recipeId: 'ration:v1', reservedGrams: 500, remainingTicks: 700, powerPaused: true } as const
      server.goods = { ...server.goods, inventory: { ...inventory, items: { ...inventory.items, 'gathering-tool': 1 } }, stores: { 'cargo:scout-1': { ...store, items: { ...store.items, 'gathering-tool': 2, 'ration:v1': 5 } } },
        machines: machine === 'ready' ? machines : { ...machines, fabricator: { ...machines.fabricator, started: 1, ...(machine === 'paused' ? { job } : { completed: 1, tray: { jobId: 1, itemId: 'ration:v1', count: 1 } }) } } }
      server.publish()
    }, [scale, machine] as const)
    const dialog = page.getByRole('dialog', { name: 'Fabricator' }), where = `${machine} ${width} at ${scale}`
    await expect(dialog.getByRole('status', { name: 'Machine status' })).toContainText({ ready: 'Ready', paused: 'Paused', complete: 'Complete' }[machine])
    for (const name of ['Start fabrication', 'Close Fabricator', ...(machine === 'complete' ? ['Claim output'] : [])])
      await expect(dialog.getByRole('button', { name }), where).toBeInViewport({ ratio: 1 })
    const fit = await dialog.evaluate(el => {
      const { x, y, right, bottom } = el.getBoundingClientRect(), panes = [...el.querySelectorAll('.ui-transfer-surface')].map(pane => pane.getBoundingClientRect())
      return { inside: x >= 0 && y >= 0 && right <= innerWidth && bottom <= innerHeight, paired: panes[0]!.right <= panes[1]!.x && panes[0]!.y === panes[1]!.y,
        clipped: [el, ...el.querySelectorAll('*')].filter(node => getComputedStyle(node).overflowX !== 'visible' && node.scrollWidth > node.clientWidth).length, still: el.scrollHeight <= el.clientHeight }
    })
    expect(fit, where).toEqual({ inside: true, paired: true, clipped: 0, still: true })
    await page.screenshot({ path: info.outputPath(`${machine}-${width}-${scale}.png`) })
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
  }
})

/** Changes what the bench panel starts from: the condition of the carried suit, and whole items on both sides. */
const equipBench = (page: Page, start: { remaining?: string; items?: Record<string, number>; stored?: Record<string, number>; more?: readonly object[] }) => page.evaluate(({ remaining, items, stored, more = [] }) => {
  const { server } = window, { inventory, stores } = server.goods, equipment = inventory.equipment!, store = stores['cargo:scout-1']!
  server.goods = { ...server.goods, stores: { 'cargo:scout-1': { ...store, items: stored ?? store.items ?? {} } }, inventory: { ...inventory, items: items ?? inventory.items,
    equipment: { ...equipment, instances: [...equipment.instances.map(gear => remaining && gear.id === 'gear:0:spare-suit' ? { ...gear, remaining } : gear), ...more as typeof equipment.instances] } } }
  server.carriedRevision++
  server.shipRevision++
  server.publish()
}, start)

test('the bench crafts gear, repairs a carried suit and upgrades the tool', async ({ page }, info) => {
  await open(page, 'bench')
  const bench = page.getByRole('region', { name: 'Gear Crafting Bench', exact: true }), player = page.getByRole('region', { name: 'Your Inventory' })
  const mode = (name: string) => bench.getByRole('tab', { name }).click()
  await mode('Repair')
  await expect(bench.getByRole('button', { name: 'Start repair' })).toHaveAccessibleDescription('This is not damaged.')
  await mode('Tool upgrade')
  await expect(bench.getByRole('list', { name: 'Gathering speed' })).toContainText('After the upgrade1.5 × the starting speed')
  const upgrade = bench.getByRole('button', { name: 'Upgrade gathering tool' })
  await upgrade.press('Enter')
  await expect(feedback(page)).toHaveText('Gathering tool upgraded.')
  await expect(upgrade).toHaveAccessibleDescription('There is no further upgrade.')
  await expect(upgrade).toBeFocused()
  await expect(bench.getByRole('list', { name: 'Gathering speed' })).toContainText('Now1.5 × the starting speed')
  await equipBench(page, { remaining: '1999/2' })
  await mode('Repair')
  await bench.getByLabel('HP to restore').fill('0.75')
  await expect(bench).toContainText('Enter more than 0 HP and no more than are missing.')
  await bench.getByLabel('HP to restore').fill('')
  await expect(bench).toContainText('restores 0.5 HP, to 1000 / 1000 HP')
  await bench.getByRole('button', { name: 'Start repair' }).click()
  await expect(feedback(page)).toHaveText('Repair started.')
  await expect(player).not.toContainText('Basic spacesuit')
  await page.evaluate(() => window.server.step(10))
  await page.screenshot({ path: info.outputPath('bench.png') })
  await bench.getByRole('button', { name: 'Claim output' }).click()
  await expect(player).toContainText('Basic spacesuit')
  await mode('Craft')
  await bench.getByRole('radio', { name: 'Radiation module · Tier 1' }).check()
  await expect(bench).toContainText('1 × Radiation module · Tier 1 of 0.5 kg in 15 s at 2 kW · 2 HP/s protection in a worn suit')
  await bench.getByRole('button', { name: 'Start gear crafting' }).click()
  await page.evaluate(() => window.server.step(450))
  await expect(bench).toContainText('7 of 15 s of work done at 2 kW.')
  await page.evaluate(() => window.server.step(450))
  await bench.getByRole('button', { name: 'Claim output' }).click()
  await expect(player).toContainText('Radiation module · Tier 1')
  const asked = await requests(page)
  expect(asked.map(({ kind }) => kind)).toEqual(['upgrade-tool', 'repair-suit', 'claim-output', 'start-job', 'claim-output'])
  expect(asked[1]).toMatchObject({ gearId: 'gear:0:spare-suit', amount: '1/2' })
})

test('the bench repairs exactly the chosen gear by the chosen HP, and holds it until it is claimed', async ({ page }) => {
  await open(page, 'bench')
  const bench = page.getByRole('region', { name: 'Gear Crafting Bench', exact: true }), player = page.getByRole('region', { name: 'Your Inventory' })
  const start = bench.getByRole('button', { name: 'Start repair' }), claim = bench.getByRole('button', { name: 'Claim output' }), hp = bench.getByLabel('HP to restore')
  const suit = () => page.evaluate(() => window.server.goods.inventory.equipment!.instances.filter(({ id }) => id.includes('spare')))
  await equipBench(page, { remaining: '0/1', items: { mineral: 1 }, stored: {}, more: [
    { id: 'gear:0:worn', definitionId: 'suit:basic', remaining: '900/1', location: { kind: 'equipped' } },
    { id: 'gear:0:second', definitionId: 'suit:basic', remaining: '1000/3', location: { kind: 'inventory' } }] })
  await bench.getByRole('tab', { name: 'Craft' }).focus()
  await page.keyboard.press('ArrowRight')
  await expect(bench.getByRole('tab', { name: 'Repair' })).toBeFocused()
  // Only carried gear can go in. The numbers count the worn suit too, as in the equipment panel.
  await expect(bench.getByRole('radio')).toHaveCount(2)
  await expect(bench).toContainText('Take off the spacesuit that you wear to repair it.')
  const destroyed = bench.getByRole('radio', { name: 'Basic spacesuit · Suit 1' })
  await expect(destroyed).toBeChecked()
  await expect(destroyed).toHaveAccessibleDescription('With Poison module · Tier 1 Destroyed · 0 / 1000 HP')
  // An amount stays with its own gear.
  for (const wrong of ['0', '-5', '1000.5', 'much']) {
    await hp.fill(wrong)
    await expect(start).toHaveAccessibleDescription('Enter more than 0 HP and no more than are missing.')
  }
  await bench.getByRole('radio', { name: 'Basic spacesuit · Suit 3' }).check()
  await expect(hp).toHaveValue('')
  await expect(bench).toContainText('restores just over 666.66 HP, to 1000 / 1000 HP')
  await destroyed.check()
  // A partial repair from zero, paused without energy.
  await hp.fill('400')
  await expect(bench).toContainText('Basic spacesuit · Suit 1: restores 400 HP, to 400 / 1000 HP, in 20 s at 2 kW')
  await expect(player.getByRole('list', { name: 'Carried items' })).toContainText('Banded mineral1 for the repair×1')
  await start.press('Enter')
  await expect(feedback(page)).toHaveText('Repair started.')
  await expect(start).toHaveAccessibleDescription('One job is active.')
  expect(await suit()).toEqual([])
  await page.evaluate(() => window.server.step(600))
  await page.evaluate(() => {
    const { server } = window, { machines } = server.goods
    server.goods = { ...server.goods, machines: { ...machines, power: { ...machines.power, freeQ: 0, safetyQ: 0 } } }
    server.step(5)
  })
  await expect(bench.getByRole('status', { name: 'Machine status' })).toHaveText('Error: Paused · not enough energy')
  await expect(bench).toContainText('Repaired gear: 50 / 100 %')
  await page.evaluate(() => {
    const { server } = window, { machines } = server.goods
    server.goods = { ...server.goods, machines: { ...machines, power: { ...machines.power, freeQ: 3_000_000_000 } } }
    server.step(600)
  })
  await expect(start).toHaveAccessibleDescription('Claim the output first.')
  // Only the server knows whether the suit fits with its modules. A refusal leaves it in the bench.
  await equipBench(page, { items: { mineral: 7 } })
  await claim.press('Enter')
  await expect(feedback(page)).toContainText('Nothing changed')
  await equipBench(page, { items: {} })
  await claim.press('Enter')
  await expect(feedback(page)).toHaveText('Repaired gear moved to your inventory.')
  await expect(page.getByRole('dialog', { name: 'Gear Crafting Bench' })).toBeFocused()
  expect(await suit()).toMatchObject([{ id: 'gear:0:spare-suit', remaining: '400/1' }, { id: 'gear:0:spare-module', remaining: '1000/1', location: { kind: 'installed', suitId: 'gear:0:spare-suit' } }])
  await expect(start).toHaveAccessibleDescription('Not enough carried and stored ingredients.')
  await start.press('Enter')
  expect((await requests(page)).map(intent => [intent.kind, 'amount' in intent ? intent.amount : ''])).toEqual([['repair-suit', '400/1'], ['claim-output', ''], ['claim-output', '']])
})

test('the bench says why it cannot start, and an upgrade takes carried material only', async ({ page }) => {
  await open(page, 'bench')
  const bench = page.getByRole('region', { name: 'Gear Crafting Bench', exact: true }), player = page.getByRole('region', { name: 'Your Inventory' })
  await equipBench(page, { items: { mineral: 1 }, stored: { mineral: 9 } })
  await expect(bench.getByRole('radio')).toHaveCount(11)
  await expect(bench.getByRole('radio', { name: 'Radiation module · Tier 1' })).toHaveAccessibleDescription('1 Banded mineral Enough for 10')
  await expect(bench.getByRole('button', { name: 'Start gear crafting' })).toHaveAccessibleDescription('Not enough carried and stored ingredients.')
  await bench.getByRole('radio', { name: 'Radiation module · Tier 2' }).check()
  await expect(bench.getByRole('button', { name: 'Start gear crafting' })).toHaveAccessibleDescription('Not enough carried and stored ingredients.')
  await bench.getByRole('tab', { name: 'Tool upgrade' }).click()
  await expect(player.getByRole('list', { name: 'Stock for jobs' })).toHaveCount(0)
  const upgrade = bench.getByRole('button', { name: 'Upgrade gathering tool' })
  await expect(upgrade).toHaveAccessibleDescription('You do not carry enough material.')
  await upgrade.press('Enter')
  expect(await requests(page)).toEqual([])
  // The load changes while the request is on its way.
  await equipBench(page, { items: { mineral: 2 } })
  await expect(player.getByRole('list', { name: 'Carried items' })).toContainText('Banded mineral2 for the upgrade×2')
  await page.evaluate(() => { window.server.network = 'hold' })
  await upgrade.press('Enter')
  await expect(feedback(page)).toHaveText('Waiting for the server.')
  await equipBench(page, { items: { mineral: 3 } })
  await page.evaluate(() => window.server.release())
  await expect(feedback(page)).toHaveText(/because the contents changed first/)
  await expect(bench).toContainText('Level 0 of 1')
  // The answer gets lost. The upgrade is made and paid once.
  await page.evaluate(() => { window.server.network = 'lose' })
  await upgrade.press('Enter')
  await expect(feedback(page)).toContainText('Connection lost.')
  await page.evaluate(() => window.server.reconnect())
  await expect(feedback(page)).toHaveText('Gathering tool upgraded.')
  await expect(bench).toContainText('Level 1 of 1')
  await expect(player.getByRole('list', { name: 'Carried items' })).toContainText('Banded mineral×1')
})

test('the bench panel fits every desktop size, with its action and closing always in view', async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const actions = { Craft: 'Start gear crafting', Repair: 'Start repair', 'Tool upgrade': 'Upgrade gathering tool' }
  for (const [width, height] of [[960, 600], [1280, 720], [1920, 1080]] as const) for (const scale of ['100', '125']) {
    await page.setViewportSize({ width, height })
    await open(page, 'bench')
    await page.evaluate(scale => { document.querySelector<HTMLElement>('main')!.dataset.uiScale = scale }, scale)
    await equipBench(page, { remaining: '1235/2', more: [{ id: 'gear:0:unit', definitionId: 'stabilizer:basic', remaining: '950/1', location: { kind: 'inventory' } }], items: { mineral: 1 } })
    const dialog = page.getByRole('dialog', { name: 'Gear Crafting Bench' })
    for (const machine of ['ready', 'complete'] as const) {
      if (machine === 'complete') await page.evaluate(() => {
        const { server } = window, { machines } = server.goods
        server.goods = { ...server.goods, machines: { ...machines, bench: { ...machines.bench, started: 1, completed: 1, tray: { jobId: 1, recipeId: 'module:poison:t2', gear: [{ id: 'gear:0:made', definitionId: 'module:poison:t2', remaining: '1000/1', location: { kind: 'inventory' } }] } } } }
        server.publish()
      })
      for (const [mode, action] of Object.entries(actions)) {
        const where = `${machine} ${mode} ${width} at ${scale}`
        await dialog.getByRole('tab', { name: mode }).click()
        for (const name of [action, 'Close Gear Crafting Bench']) await expect(dialog.getByRole('button', { name }), where).toBeInViewport({ ratio: 1 })
        const fit = await dialog.evaluate(el => {
          const { x, y, right, bottom } = el.getBoundingClientRect(), panes = [...el.querySelectorAll('.ui-transfer-surface')].map(pane => pane.getBoundingClientRect())
          return { inside: x >= 0 && y >= 0 && right <= innerWidth && bottom <= innerHeight, paired: panes[0]!.right <= panes[1]!.x && panes[0]!.y === panes[1]!.y,
            clipped: [el, ...el.querySelectorAll('*')].filter(node => getComputedStyle(node).overflowX !== 'visible' && node.scrollWidth > node.clientWidth).length, still: el.scrollHeight <= el.clientHeight }
        })
        expect(fit, where).toEqual({ inside: true, paired: true, clipped: 0, still: true })
        await page.screenshot({ path: info.outputPath(`${machine}-${mode.replace(' ', '-').toLowerCase()}-${width}-${scale}.png`) })
      }
    }
  }
})

test('gear is worn, fitted and switched only as the server allows', async ({ page }, info) => {
  await open(page, 'equipment')
  const dialog = page.getByRole('dialog', { name: 'Equipment' })
  const suit = dialog.locator('[data-gear-id="gear:0:spare-suit"]'), module = dialog.locator('[data-gear-id="gear:0:spare-module"]')
  await expect(dialog).toContainText('No spacesuit worn')
  await tile(dialog, 'gear:0:spare-suit').click()
  await suit.getByRole('button', { name: 'Wear suit' }).click()
  const worn = dialog.getByRole('region', { name: 'Equipped gear' }), slot = (number: number) => worn.getByRole('button', { name: new RegExp(`^Slot ${number}`) })
  await expect(slot(1)).toHaveAccessibleName('Slot 1: Poison module · Tier 1, 1000 / 1000 HP, stops 2 HP/s')
  // The focus and the choice follow the gear to where it is now.
  await expect(card(dialog, 'gear:0:spare-suit')).toBeFocused()
  await expect(card(dialog, 'gear:0:spare-suit')).toHaveAttribute('aria-pressed', 'true')
  await expect(suit.getByRole('button', { name: 'Take off' })).toBeVisible()
  await slot(1).click()
  await module.getByRole('button', { name: 'Install in slot 2' }).click()
  await expect(slot(1)).toHaveAccessibleName('Slot 1: empty')
  await expect(slot(2)).toContainText('2 HP/s')
  await expect(card(dialog, 'gear:0:spare-module')).toBeFocused()
  // What is worn or installed is not carried, so it has no tile.
  await expect(dialog.locator('[data-tile^="gear:"]')).toHaveCount(0)
  await page.evaluate(() => {
    const { server } = window, { inventory } = server.goods, equipment = inventory.equipment!
    server.goods = { ...server.goods, inventory: { ...inventory, equipment: { ...equipment, instances: [...equipment.instances,
      { id: 'gear:0:second-suit', definitionId: 'suit:basic', remaining: '1999/2', location: { kind: 'inventory' } },
      { id: 'gear:0:loose', definitionId: 'module:radiation:t2', remaining: '1000/1', location: { kind: 'inventory' } }] } } }
    server.carriedRevision++
    server.publish()
  })
  const loose = dialog.locator('[data-gear-id="gear:0:loose"]')
  await tile(dialog, 'gear:0:loose').click()
  await expect(loose).toContainText('That slot is occupied')
  await tile(dialog, 'gear:0:second-suit').click()
  await expect(loose).toHaveCount(0)
  await dialog.locator('[data-gear-id="gear:0:second-suit"]').getByRole('button', { name: 'Switch to this suit' }).click()
  await expect(worn).toContainText('Suit 2')
  await expect(card(dialog, 'gear:0:second-suit')).toContainText('999 / 1000 HP')
  // The other suit keeps its module, and both are carried now as one tile.
  await expect(tile(dialog, 'gear:0:spare-module')).toHaveCount(0)
  await tile(dialog, 'gear:0:spare-suit').click()
  await expect(suit).toContainText('3 kg · 3.5 kg with its modules')
  await expect(dialog.getByRole('group', { name: 'Selected: Basic spacesuit · Suit 1' }).locator('[data-gear-id="gear:0:spare-module"]')).toContainText('Slot 2 of Suit 1')
  // An empty slot offers what is carried for it.
  await slot(1).click()
  await expect(dialog.getByRole('group', { name: 'Selected: empty slot 1' }).getByRole('button')).toHaveText(['Install in slot 1'])
  await loose.getByRole('button', { name: 'Install in slot 1' }).click()
  await expect(feedback(page)).toHaveText('Radiation module · Tier 2 installed in slot 1.')
  await page.screenshot({ path: info.outputPath('equipment.png') })
  await tile(dialog, 'gear:0:spare-suit').click()
  await page.evaluate(() => { window.server.fatigue = 0; window.server.publish() })
  await expect(feedback(page)).toHaveText(/too exhausted/)
  await expect(suit.getByRole('button').first()).toHaveAttribute('aria-disabled', 'true')
  expect((await requests(page)).map(({ kind }) => kind)).toEqual(['place-gear', 'place-gear', 'switch-suit', 'place-gear'])
})

test('the equipment panel tells an empty load, a destroyed suit and the conditions outside as they are', async ({ page }, info) => {
  await open(page, 'equipment')
  const dialog = page.getByRole('dialog', { name: 'Equipment' }), worn = dialog.getByRole('region', { name: 'Equipped gear' }), outside = dialog.getByRole('group', { name: /^Conditions outside/ })
  const show = (remaining: string | null, climate?: { temperatureC: number; radiation: number; toxicity: number }) => page.evaluate(([remaining, climate]) => {
    const { server } = window, { inventory } = server.goods
    const suit = { id: 'gear:0:worn', definitionId: 'suit:basic', remaining: remaining ?? '', location: { kind: 'equipped' } } as const
    const shield = { id: 'gear:0:shield', definitionId: 'module:radiation:t1', remaining: '1000/3', location: { kind: 'installed', suitId: suit.id, slot: 1 } } as const
    server.surroundings = climate ? { climate } : {}
    server.goods = { ...server.goods, inventory: { ...inventory, items: {}, equipment: { version: 1, generation: 0, instances: remaining === null ? [] : [suit, shield] } } }
    server.carriedRevision++
    server.publish()
  }, [remaining, climate] as const)
  await show(null)
  await expect(worn.getByRole('button')).toHaveText(['No spacesuit wornNo protection. Module slots come with a suit.'])
  await expect(worn).toContainText('Gathering tool: none')
  await worn.getByRole('button').click()
  await expect(worn).toContainText('You carry no spacesuit.')
  await expect(dialog).toContainText('You carry nothing.')
  await expect(dialog.getByRole('list', { name: 'Carried items and gear' })).toHaveCount(0)
  await expect(dialog).toContainText('0 / 12 slots · 10 kg free')
  await expect(outside).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('equipment-empty.png') })

  const cold = { temperatureC: -26, radiation: 1, toxicity: 0 }
  await show('1000/1', cold)
  await expect(card(dialog, 'gear:0:shield')).toContainText('333 / 1000 HP')
  await expect(outside.getByRole('listitem')).toHaveText([/^Temperature5 HP\/s outside · .* up to 0 HP\/sMissing protection$/, /^Radiation1 HP\/s outside · .* up to 2 HP\/sProtection sufficient$/])
  await show('1/2', cold)
  await expect(worn).toContainText('less than 1 HP left')
  await expect(worn).not.toContainText('destroyed')
  await show('0/1', cold)
  await expect(worn).toContainText('This suit is destroyed, so its modules do not protect you.')
  await expect(card(dialog, 'gear:0:worn')).toContainText('Broken, inactive')
  await expect(card(dialog, 'gear:0:shield')).toHaveAccessibleName('Slot 2: Radiation module · Tier 1, 333 / 1000 HP, No protection')
  await card(dialog, 'gear:0:shield').click()
  await expect(worn).toContainText('2 HP/s protection once the suit is repaired')
  await expect(outside.getByRole('listitem').last()).toContainText('Missing protection')
  await page.screenshot({ path: info.outputPath('equipment-destroyed.png') })
  await show('1000/1', { temperatureC: 24, radiation: 0, toxicity: 0 })
  await expect(outside).toContainText('Nothing outside harms you')
  expect(await requests(page)).toEqual([])
})

test('the player stats follow each snapshot, with what changes them and what waits outside', async ({ page }, info) => {
  await open(page, 'equipment')
  const dialog = page.getByRole('dialog', { name: 'Equipment' }), stats = dialog.getByRole('region', { name: 'Player stats & active effects' })
  const stat = (id: string) => stats.locator(`.stat-cells [data-stat="${id}"]`), effects = stats.getByRole('group', { name: 'Active effects' })
  const set = (state: object) => page.evaluate(state => { Object.assign(window.server, state); window.server.publish() }, state)
  await expect(stats.getByLabel('Health')).toHaveAttribute('aria-valuetext', '200 / 200 HP')
  await expect(stat('movement-speed')).toHaveText('Movement speed2.4 m/s')
  await expect(stat('poison-protection')).toHaveText('Poison0 HP/s')
  await expect(effects).toContainText('Nothing changes your stats now.')
  await expect(stats.getByRole('group', { name: /^Conditions outside/ })).toHaveCount(0)
  // Worn gear protects at once, and names itself as the cause.
  await tile(dialog, 'gear:0:spare-suit').click()
  await dialog.getByRole('button', { name: 'Wear suit' }).click()
  await expect(stat('poison-protection')).toHaveText('Poison2 HP/s')
  await expect(effects.getByRole('list', { name: 'Effects on poison protection' })).toHaveText('+2 HP/s Poison module · Tier 1 · GearHelps')
  await set({ health: 40, hunger: 0, fatigue: .15, surroundings: { climate: { temperatureC: -26, radiation: 1, toxicity: 0 }, exposure: { radiation: 100, poison: 12, harm: ['temperature', 'radiation'] } } })
  await expect(stats).toContainText(/Health · Critical40 \/ 200 HP.*Hunger · Critical0 \/ 100.*Fatigue · Low15 \/ 100/)
  await expect(stat('movement-speed')).toContainText('Normal: 2.4 m/s')
  await expect(effects.getByRole('list', { name: 'Effects on health change' })).toContainText(/^−.* HP\/min Starvation.*Harms$/)
  await expect(stat('radiation-exposure')).toHaveText('Radiation100 / 100Harms you now')
  await expect(stat('poison-exposure')).toHaveText('Poison12 / 100')
  await expect(stats.getByRole('group', { name: 'Conditions outside · -26°C' }).getByRole('listitem')).toHaveText([/^Temperature5 HP\/s outside · your suit stops up to 0 HP\/s · harms you nowMissing protection$/, /^Radiation1 HP\/s/])
  // No reading speaks by itself. The warning above the panel does, once.
  await expect(stats.locator('[aria-live], [role=status], [role=alert]')).toHaveCount(0)
  await stats.getByRole('heading', { name: 'Player stats & active effects' }).scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath('stats.png') })
  await effects.scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath('stats-effects.png') })
  // Eating changes hunger and leaves no effect behind.
  await page.evaluate(() => { const { server } = window; server.goods = { ...server.goods, inventory: { ...server.goods.inventory, items: { 'ration:v1': 1 } } }; server.publish() })
  await tile(dialog, 'ration:v1').click()
  await dialog.getByRole('button', { name: 'Eat 1 Ration' }).click()
  await expect(stats.getByLabel('Hunger', { exact: true })).toHaveAttribute('aria-valuetext', '40 / 100')
  await expect(effects).not.toContainText(/Starvation|Food|remaining/)
  // Without news the readings stay as last seen, and effects may have ended.
  await page.evaluate(() => window.server.disconnect())
  await expect(stats).toContainText('Last known')
  await expect(effects).toContainText('Not known until the server answers.')
  await expect(stat('poison-protection')).toHaveText('Poison2 HP/s')
  await page.evaluate(() => window.server.reconnect())
  await expect(effects).toContainText('Poison module')
  await set({ health: 200, hunger: 1, fatigue: 1, surroundings: {} })
  await expect(effects.getByRole('listitem').filter({ hasText: 'Condition' })).toHaveCount(0)
})

test('an effect with an end shows its time and leaves when it is over, and every stat has its sign', async ({ page }, info) => {
  await page.goto(url + '?scene=effects')
  // Core has no such effects. They exist only on this page.
  const effects = page.getByRole('group', { name: 'Active effects' }), at = (seconds: number) => page.evaluate(seconds => { window.server.clock = { tick: 1 + seconds * 60, epochS: 0 }; window.server.publish() }, seconds)
  await expect(effects.getByRole('list', { name: 'Effects on hunger drain rate' })).toHaveText('−50% Test gel · Food ·  2:30 remainingHelps')
  await expect(effects.getByRole('list', { name: 'Effects on movement speed' })).toHaveText('+10% Test tonic × 2 · Potion ·  0:05 remainingHelps')
  await expect(effects.getByRole('list', { name: 'Effects on rest recovery' })).toHaveText('−3 points/h Test pill · MedicineHarms')
  await page.screenshot({ path: info.outputPath('effects.png'), fullPage: true })
  await at(4)
  await expect(effects).toContainText('0:01 remaining')
  await at(5)
  await expect(effects).not.toContainText('Test tonic')
  await expect(effects).toContainText('2:25 remaining')
  const signs = await page.getByRole('list', { name: 'Every sign' }).getByRole('listitem').evaluateAll(items => items.map(item => [item.textContent, item.querySelector('svg')?.innerHTML]))
  expect(signs).toHaveLength(19)
  expect(signs.filter(([, art]) => !art)).toEqual([])
  // Only the rate of health and of rest share the sign of what they change.
  expect(new Set(signs.map(([, art]) => art)).size).toBe(17)
})

test('a refused, changed or unanswered gear change moves nothing by itself', async ({ page }) => {
  await open(page, 'equipment')
  const dialog = page.getByRole('dialog', { name: 'Equipment' }), suit = dialog.locator('[data-gear-id="gear:0:spare-suit"]'), wear = suit.getByRole('button', { name: 'Wear suit' })
  const worn = dialog.getByRole('region', { name: 'Equipped gear' })
  await tile(dialog, 'gear:0:spare-suit').click()
  // The load changes on the server while the request is on its way.
  await page.evaluate(() => { window.server.network = 'hold' })
  await wear.click()
  await expect(feedback(page)).toHaveText('Waiting for the server.')
  await expect(worn).toContainText('No spacesuit worn')
  await expect(wear).toHaveAttribute('aria-disabled', 'true')
  await page.evaluate(() => { const { server } = window; server.carriedRevision++; server.publish(); server.release() })
  await expect(feedback(page)).toHaveText(/Refused, because the contents changed first/)
  await expect(worn).toContainText('No spacesuit worn')
  // The answer gets lost after the change. The same request settles once.
  await page.evaluate(() => { window.server.network = 'lose' })
  await wear.click()
  await expect(feedback(page)).toHaveText(/Connection lost/)
  await expect(worn).toContainText('No spacesuit worn')
  await page.evaluate(() => window.server.reconnect())
  await expect(feedback(page)).toHaveText('Basic spacesuit on.')
  await expect(card(dialog, 'gear:0:spare-suit')).toHaveCount(1)
  await expect(card(dialog, 'gear:0:spare-module')).toHaveCount(1)
  const operations = await page.evaluate(() => window.server.requests.map(({ operationId }) => operationId))
  expect([operations.length, new Set(operations).size]).toEqual([3, 2])
})

test('equipped gear says why it cannot change, shows its wear and what a chosen place can take', async ({ page }, info) => {
  await open(page, 'equipment')
  const dialog = page.getByRole('dialog', { name: 'Equipment' }), worn = dialog.getByRole('region', { name: 'Equipped gear' })
  const show = (cold: string | undefined, posture: 'standing' | 'seated' | 'outdoors') => page.evaluate(([cold, posture]) => {
    const { server } = window, gear = (id: string, definitionId: string, remaining: string, location: object) => ({ id: 'gear:0:' + id, definitionId, remaining, location }), at = { kind: 'inventory' }
    if (posture === 'outdoors') Object.assign(server, { scout: undefined })
    else server.scout = { world: server.world, positionM: [0, 0, 0], owned: true, posture, closed: false }
    server.gathering = {}
    server.goods = { ...server.goods, inventory: { ...server.goods.inventory, capacityGrams: 20_000, items: { 'gathering-tool': 1 }, equipment: { version: 1, generation: 0, instances: [gear('worn', 'suit:basic', '1000/1', { kind: 'equipped' }),
      ...cold ? [gear('cold', 'module:temperature:t1', cold, { kind: 'installed', suitId: 'gear:0:worn', slot: 0 })] : [], gear('same', 'module:temperature:t1', '1000/1', { kind: 'installed', suitId: 'gear:0:worn', slot: 1 }),
      gear('mask', 'module:poison:t2', '1000/1', at), gear('spare', 'suit:basic', '1000/1', at), gear('unit', 'stabilizer:basic', '1000/1', at)] as never } } }
    server.carriedRevision++
    server.publish()
  }, [cold, posture] as const)
  await show('150/1', 'standing')
  // Two modules of one kind keep their own condition. A tool in hand stays in the inventory, once.
  await expect(card(dialog, 'gear:0:cold')).toContainText('150 / 1000 HPLow')
  await expect(card(dialog, 'gear:0:same')).toContainText('1000 / 1000 HP')
  await expect(worn).toContainText('Gathering tool: in hand')
  await expect(tile(dialog, 'gathering-tool')).toHaveCount(1)
  await card(dialog, 'gear:0:cold').click()
  await expect(dialog.getByRole('button', { name: 'Install in slot 2' })).toHaveCount(0)
  await tile(dialog, 'gear:0:mask').click()
  for (const slot of ['1', '2']) await expect(dialog.getByRole('button', { name: 'Install in slot ' + slot })).toHaveAccessibleDescription('That slot is occupied. Remove its module first.')
  await card(dialog, 'gear:0:worn').click()
  await expect(worn.getByRole('button', { name: 'Switch to this suit' })).toBeEnabled()
  await page.screenshot({ path: info.outputPath('equipped.png') })
  await card(dialog, 'gear:0:cold').click()
  // It wears out while it is chosen, and leaves its slot empty.
  await show(undefined, 'standing')
  await expect(dialog.getByRole('group', { name: /^Selected/ })).toHaveCount(0)
  await card(dialog, 'empty:slot:0').click()
  await expect(dialog.getByRole('group', { name: 'Selected: empty slot 1' }).getByRole('listitem')).toHaveCount(1)
  const install = dialog.getByRole('button', { name: 'Install in slot 1' })
  await show(undefined, 'seated')
  await expect(install).toHaveAccessibleDescription('Stand up to change gear.')
  await show(undefined, 'outdoors')
  await expect(install).toHaveAccessibleDescription('Stand inside a Scout to change gear.')
  await install.press('Enter')
  expect(await requests(page)).toEqual([])
})

test('a full load keeps the worn suit on, and the equipment panel fits every desktop size', async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  for (const [width, height] of [[960, 600], [1280, 720], [1920, 1080]] as const) for (const scale of ['100', '125']) {
    await page.setViewportSize({ width, height })
    await open(page, 'equipment')
    await page.evaluate(scale => {
      document.querySelector<HTMLElement>('main')!.dataset.uiScale = scale
      const { server } = window, { inventory } = server.goods, at = { kind: 'inventory' } as const
      const gear = (id: string, definitionId: string, location: object, remaining = '1000/1') => ({ id: 'gear:0:' + id, definitionId, remaining, location })
      server.surroundings = { climate: { temperatureC: -26, radiation: 1, toxicity: 0 } }
      server.goods = { ...server.goods, inventory: { ...inventory, items: { mineral: 3, biomass: 2, 'gathering-tool': 1 }, equipment: { version: 1, generation: 0, instances: [
        gear('worn', 'suit:basic', { kind: 'equipped' }, '850/1'), gear('warm', 'module:temperature:t2', { kind: 'installed', suitId: 'gear:0:worn', slot: 0 }, '640/1'),
        gear('spare', 'suit:basic', at), gear('shield', 'module:radiation:t1', { kind: 'installed', suitId: 'gear:0:spare', slot: 0 }), gear('mask', 'module:poison:t3', at)] as never } } }
      server.carriedRevision++
      server.publish()
    }, scale)
    const dialog = page.getByRole('dialog', { name: 'Equipment' }), where = `${width} at ${scale}`
    await expect(dialog).toContainText('Carried weight: 10 / 10 kg')
    const fit = await dialog.evaluate(el => {
      const { x, y, right, bottom } = el.getBoundingClientRect()
      return { inside: x >= 0 && y >= 0 && right <= innerWidth && bottom <= innerHeight, sideways: [el, ...el.querySelectorAll('*')].filter(node => node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).overflowX !== 'visible').length,
        columns: new Set([...el.querySelectorAll('.ui-column')].map(column => column.getBoundingClientRect().x)).size }
    })
    expect(fit, where).toEqual({ inside: true, sideways: 0, columns: width === 960 && scale === '125' ? 1 : 2 })
    await page.screenshot({ path: info.outputPath(`equipment-${width}-${scale}.png`) })
    await expect(dialog.getByRole('region', { name: 'Inventory' })).toContainText('Weight full')
    await card(dialog, 'gear:0:worn').press('Enter')
    await expect(dialog.getByRole('group', { name: 'Selected: Basic spacesuit' }).getByRole('listitem').first(), where).toBeInViewport({ ratio: .95 })
    await page.screenshot({ path: info.outputPath(`equipment-worn-${width}-${scale}.png`) })
    const off = dialog.getByRole('button', { name: 'Take off' })
    await expect(off).toHaveAccessibleDescription('This does not fit. There is too little weight or too few slots left.')
    await off.press('Enter')
    await tile(dialog, 'gathering-tool').press('Enter')
    await expect(dialog.getByRole('listitem').filter({ hasText: 'Gathering tool × 1' }), where).toBeInViewport({ ratio: .95 })
    await page.screenshot({ path: info.outputPath(`equipment-selected-${width}-${scale}.png`) })
    const drop = dialog.getByRole('button', { name: 'Drop 1 Gathering tool' })
    await drop.focus()
    await expect(drop, where).toBeInViewport({ ratio: 1 })
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    expect(await requests(page)).toEqual([])
  }
})

test('dropped belongings can be taken as far as they fit, and never twice', async ({ page }, info) => {
  await open(page, 'loot')
  const dialog = page.getByRole('dialog', { name: 'Dropped belongings' })
  await expect(dialog).toContainText('Nothing lies within reach.')
  await page.evaluate(() => {
    const { server } = window
    server.loot = [{ id: 'loot:1', revision: '0', grade: 'uncommon', expiresAtTick: String(server.clock.tick + 6 * 86_400 * 60), items: { mineral: 5, biomass: 1 }, grams: 9500, gear: [
      { id: 'gear:0:theirs', definitionId: 'suit:basic', remaining: '500/1', location: { kind: 'equipped' } },
      { id: 'gear:0:their-module', definitionId: 'module:poison:t1', remaining: '1000/1', location: { kind: 'installed', suitId: 'gear:0:theirs', slot: 0 } }] }]
    server.publish()
  })
  // 7.5 of 10 kg are carried already.
  await expect(dialog.getByLabel('Banded mineral quantity').locator('option')).toHaveCount(2)
  const pile = dialog.getByRole('region', { name: 'Container' }), load = dialog.getByRole('region', { name: 'You carry' })
  await expect(pile).toContainText('Banded mineral × 51 kg each · 5 kg · room for 2')
  await expect(load).toContainText('Carried weight: 7.5 / 10 kg')
  const suit = dialog.getByRole('button', { name: 'Take Basic spacesuit' })
  await expect(suit).toHaveAccessibleDescription('This does not fit. There is too little weight or too few slots left.')
  await suit.press('Enter')
  expect(await requests(page)).toEqual([])
  await expect(dialog).toContainText('with Poison module · Tier 1')
  await page.screenshot({ path: info.outputPath('loot.png') })
  await dialog.getByRole('button', { name: 'Take 2 Banded mineral' }).click()
  await expect(feedback(page)).toHaveText('You took 2 Banded mineral.')
  await expect(pile).toContainText('Banded mineral × 3')
  await expect(load).toContainText('Banded mineral × 5')
  // Someone else takes the biomass just before this request arrives.
  await page.evaluate(() => {
    const { server } = window
    server.network = 'hold'
    document.querySelectorAll<HTMLElement>('dialog button').forEach(button => { if (button.textContent === 'Take 1 Plate biomass') button.click() })
    server.loot = [{ ...server.loot[0]!, revision: '9', items: { mineral: 3 } }]
    server.publish()
    server.release()
  })
  await expect(feedback(page)).toHaveText(/contents changed first/)
  expect(await page.evaluate(() => window.server.goods.inventory.items)).toEqual({ mineral: 5, biomass: 2 })
})

test('dropped belongings and a wreck say their grade and how long they stay, by the time of the server', async ({ page }, info) => {
  await open(page, 'loot')
  const dialog = page.getByRole('dialog', { name: 'Dropped belongings' }), pile = dialog.getByRole('region', { name: 'Container' }), wreck = dialog.getByRole('region', { name: 'Wreck' })
  const reads = (part: typeof pile, grade: string, left: string) => expect(part.getByRole('list', { name: 'Grade and lifetime' }).locator('.ui-row-value')).toHaveText([grade, left])
  const show = (change: { grade?: 'common' | 'rare' | 'exceptional' | null; seconds?: number | null; wreck?: boolean }) => page.evaluate(({ grade = 'common', seconds = null, wreck }) => {
    const { server } = window, lifetime = { grade, expiresAtTick: seconds === null ? null : String(server.clock.tick + seconds * 60) }
    server.loot = [{ id: 'loot:1', revision: '0', items: { mineral: 5 }, grams: 5000, ...lifetime }]
    server.wreck = wreck ? { id: 'wreck-1', ...lifetime } : undefined
    server.publish()
  }, change)
  await show({ grade: 'rare', seconds: 29 * 86_400 + 5 * 3600 })
  await reads(pile, 'Rare', '29 d 5 h left')
  await expect(pile).toContainText('It stays for as long as anyone is within 100 m')
  await page.screenshot({ path: info.outputPath('loot-lifetime-1280x800.png') })
  // Time passes on the server only.
  await page.evaluate(() => { const { server } = window; server.clock = { ...server.clock, tick: server.clock.tick + 6 * 3600 * 60 }; server.publish() })
  await reads(pile, 'Rare', '28 d 23 h left')
  // Taking the best things out lowers the grade, and the age still counts.
  await show({ seconds: -5 })
  await reads(pile, 'Common', 'Time is up')
  await expect(pile).toContainText('It disappears once nobody is within 100 m')
  await show({ grade: 'exceptional' })
  await reads(pile, 'Exceptional', 'Never disappears by itself')
  await expect(pile).not.toContainText('100 m')
  await show({ grade: null })
  await reads(pile, 'No grade', 'Never disappears by itself')
  await page.setViewportSize({ width: 420, height: 800 })
  await show({ grade: 'rare', seconds: 90 * 60, wreck: true })
  await reads(wreck, 'Rare', '1 h 30 min left')
  await expect(pile).not.toContainText('Grade')
  await page.screenshot({ path: info.outputPath('wreck-lifetime-420x800.png') })
  await page.evaluate(() => window.server.disconnect())
  await reads(wreck, 'Rare', '1 h 30 min left (as last seen)')
})

test('a container keeps its number and the focus stays in the panel while others take things, and an open request settles once', async ({ page }) => {
  await open(page, 'loot')
  const dialog = page.getByRole('dialog', { name: 'Dropped belongings' }), part = (name: string) => dialog.getByRole('region', { name })
  const lying = (...piles: [string, object][]) => page.evaluate(piles => {
    const { server } = window
    server.loot = piles.map(([id, items]) => ({ id, revision: '0', grade: 'common', expiresAtTick: String(server.clock.tick + 86_400 * 60), items: items as Record<string, number>, grams: 1000 }))
    server.publish()
  }, piles)
  await lying(['loot:a', { mineral: 1 }], ['loot:b', { biomass: 1 }])
  await expect(part('Container 1')).toContainText('Banded mineral × 1')
  // The first one is taken by someone else while its button has the focus.
  await part('Container 1').getByRole('button', { name: 'Take 1 Banded mineral' }).focus()
  await lying(['loot:b', { biomass: 1 }])
  await expect(part('Container 1')).toHaveCount(0)
  await expect(part('Container 2')).toContainText('Plate biomass × 1')
  await expect(dialog).toBeFocused()
  // The connection breaks after the server gave out the last item.
  await page.evaluate(() => { window.server.network = 'lose' })
  await part('Container 2').getByRole('button', { name: 'Take 1 Plate biomass' }).press('Enter')
  await expect(feedback(page)).toHaveText(/may or may not have happened/)
  await page.evaluate(() => { window.server.reconnect() })
  await expect(feedback(page)).toHaveText('You took 1 Plate biomass.')
  await expect(dialog).toContainText('Nothing is left here.')
  await expect(part('You carry')).toContainText('Plate biomass × 3')
  expect(new Set(await page.evaluate(() => window.server.requests.map(({ operationId }) => operationId))).size).toBe(1)
  // What disappears by itself is not told as taken.
  await lying(['loot:c', { mineral: 1 }])
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Open loot' }).click()
  await lying()
  await expect(dialog).toContainText('Someone may have taken it, its time may have run out, or you are too far away.')
})

test('the loot panel fits every desktop size, with everything in reach of the keyboard', async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  for (const [width, height] of [[960, 600], [1280, 720], [1920, 1080]] as const) for (const scale of ['100', '125']) for (const wreck of [false, true]) {
    await page.setViewportSize({ width, height })
    await open(page, 'loot')
    await page.evaluate(([scale, wreck]) => {
      document.querySelector<HTMLElement>('main')!.dataset.uiScale = scale
      const { server } = window, lifetime = { grade: 'rare', expiresAtTick: String(server.clock.tick + (29 * 86_400 + 5 * 3600) * 60) } as const
      const gear = (id: string, definitionId: string, location: object, remaining = '1000/1') => ({ id: 'gear:0:' + id, definitionId, remaining, location }) as never
      server.loot = [{ id: 'loot:1', revision: '0', ...lifetime, items: { mineral: 5, biomass: 1, 'gathering-tool': 1 }, grams: 9500, gear: [
        gear('theirs', 'suit:basic', { kind: 'equipped' }, '500/1'), gear('mask', 'module:poison:t1', { kind: 'installed', suitId: 'gear:0:theirs', slot: 0 })] },
      { id: 'loot:2', revision: '0', ...lifetime, grade: 'uncommon', items: { mineral: 1 }, grams: 1000, gear: [gear('shield', 'module:radiation:t2', { kind: 'inventory' })] }]
      server.wreck = wreck ? { id: 'wreck-1', ...lifetime } : undefined
      server.publish()
    }, [scale, wreck] as const)
    const dialog = page.getByRole('dialog', { name: 'Dropped belongings' }), where = `${width} at ${scale}${wreck ? ' in a wreck' : ''}`
    await expect(dialog.getByRole('region', { name: 'Container 2' })).toBeAttached()
    await expect(dialog.getByRole('region', { name: 'Wreck' })).toHaveCount(wreck ? 1 : 0)
    const fit = await dialog.evaluate(el => {
      const { x, y, right, bottom } = el.getBoundingClientRect()
      return { inside: x >= 0 && y >= 0 && right <= innerWidth && bottom <= innerHeight, sideways: [el, ...el.querySelectorAll('*')].filter(node => node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).overflowX !== 'visible').length,
        columns: new Set([...el.querySelectorAll('.ui-column')].map(column => column.getBoundingClientRect().x)).size }
    })
    expect(fit, where).toEqual({ inside: true, sideways: 0, columns: width === 960 && scale === '125' ? 1 : 2 })
    await page.screenshot({ path: info.outputPath(`${wreck ? 'wreck' : 'loot'}-${width}-${scale}.png`) })
    const last = dialog.getByRole('button', { name: 'Take Radiation module · Tier 2' })
    await last.focus()
    await expect(last, where).toBeInViewport({ ratio: 1 })
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    expect(await requests(page)).toEqual([])
  }
})

test('carried items and loose gear can be dropped, and then lie there for anyone', async ({ page }, info) => {
  await open(page, 'equipment')
  const dialog = page.getByRole('dialog', { name: 'Equipment' }), carried = dialog.getByRole('region', { name: 'Inventory' })
  await tile(dialog, 'mineral').click()
  await carried.getByLabel('Banded mineral quantity').selectOption('2')
  await carried.getByRole('button', { name: 'Drop 2 Banded mineral' }).click()
  await expect(feedback(page)).toHaveText('You dropped 2 Banded mineral.')
  await expect(carried).toContainText('Banded mineral × 1')
  expect(await page.evaluate(() => window.cues)).toEqual(['uiDeposit'])
  await carried.scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath('drop.png') })
  const suit = dialog.locator('[data-gear-id="gear:0:spare-suit"]')
  await tile(dialog, 'gear:0:spare-suit').click()
  // A module in a suit goes with the suit.
  await expect(dialog.locator('[data-gear-id="gear:0:spare-module"]').getByRole('button', { name: 'Drop', exact: true })).toHaveCount(0)
  await suit.getByRole('button', { name: 'Wear suit' }).click()
  await expect(suit.getByRole('button', { name: 'Take off' })).toBeVisible()
  await expect(suit.getByRole('button', { name: 'Drop', exact: true })).toHaveCount(0)
  await suit.getByRole('button', { name: 'Take off' }).click()
  // The suit is carried again, and stays chosen.
  await expect(tile(dialog, 'gear:0:spare-suit')).toBeFocused()
  await suit.getByRole('button', { name: 'Drop', exact: true }).click()
  await expect(feedback(page)).toHaveText('You dropped the Basic spacesuit.')
  await expect(dialog.locator('[data-gear-id]')).toHaveCount(0)
  expect((await requests(page)).filter(({ kind }) => kind.startsWith('drop'))).toEqual([
    { kind: 'drop-items', itemId: 'mineral', count: 2, carriedRevision: '4' }, { kind: 'drop-gear', gearId: 'gear:0:spare-suit', carriedRevision: '7' }])
  await dialog.getByRole('button', { name: 'Close Equipment' }).click()
  await page.getByRole('button', { name: 'Open loot' }).click()
  const loot = page.getByRole('dialog', { name: 'Dropped belongings' })
  await expect(loot).toContainText('Banded mineral × 2')
  await expect(loot).toContainText('with Poison module · Tier 1')
})

test('the inventory shows one tile for each kind of item and each loose piece of gear, whatever the stacks', async ({ page }, info) => {
  await open(page, 'equipment')
  const dialog = page.getByRole('dialog', { name: 'Equipment' }), grid = dialog.getByRole('list', { name: 'Carried items and gear' })
  await page.evaluate(() => {
    const { server } = window, at = { kind: 'inventory' } as const, gear = (id: string, definitionId: string, remaining: string, location: object = at) => ({ id: 'gear:0:' + id, definitionId, remaining, location })
    server.goods = { ...server.goods, inventory: { ...server.goods.inventory, capacityGrams: 40_000, items: { mineral: 7, biomass: 12, 'gathering-tool': 1, 'ration:v1': 2, 'field-marker-kit:v1': 1 },
      equipment: { version: 1, generation: 0, instances: [gear('one', 'suit:basic', '1000/1'), gear('two', 'suit:basic', '0/1'), gear('in', 'module:temperature:t1', '1000/1', { kind: 'installed', suitId: 'gear:0:one', slot: 0 }),
        gear('a', 'module:radiation:t3', '1000/1'), gear('b', 'module:radiation:t3', '1999/2'), gear('s', 'stabilizer:basic', '1000/1')] as never } } }
    server.carriedRevision++
    server.publish()
  })
  await expect(grid.getByRole('button')).toHaveCount(10)
  // Seven minerals take two slots, and still have one tile.
  await expect(dialog).toContainText('12 / 12 slots')
  await expect(dialog.getByRole('region', { name: 'Inventory' })).toContainText('Slots full')
  for (const name of ['Banded mineral × 7', 'Plate biomass × 12', 'Ration × 2', 'Basic spacesuit · Suit 1 × 1, 1000 HP', 'Basic spacesuit · Suit 2 × 1, Destroyed', 'Radiation module · Tier 3 × 1, 999 HP', 'Stabilizer × 1, 1000 HP']) {
    await expect(grid.getByRole('button', { name, exact: true })).toHaveCount(1)
  }
  await page.screenshot({ path: info.outputPath('inventory-full.png') })
  // Choosing asks for nothing. The arrows move inside the grid, and it is one step for Tab.
  await tile(dialog, 'mineral').focus()
  await page.keyboard.press('ArrowRight')
  await expect(tile(dialog, 'biomass')).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowUp')
  await expect(tile(dialog, 'biomass')).toBeFocused()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await expect(dialog.getByRole('group', { name: 'Selected: Stabilizer' })).toContainText('works from Scout Storage')
  await page.keyboard.press('Tab')
  await expect(dialog.getByRole('button', { name: 'Drop', exact: true })).toBeFocused()
  // The choice stays while the count changes, and goes with the item.
  await tile(dialog, 'mineral').click()
  const have = (count: number) => page.evaluate(count => {
    const { server } = window, { mineral: _, ...rest } = server.goods.inventory.items!
    server.goods = { ...server.goods, inventory: { ...server.goods.inventory, items: count ? { ...rest, mineral: count } : rest } }
    server.carriedRevision++
    server.publish()
  }, count)
  await have(3)
  await expect(tile(dialog, 'mineral')).toHaveAttribute('aria-pressed', 'true')
  await expect(dialog.getByLabel('Banded mineral quantity').locator('option')).toHaveCount(3)
  await have(0)
  await expect(dialog.getByRole('group', { name: /^Selected/ })).toHaveCount(0)
  await have(1)
  await expect(tile(dialog, 'mineral')).toHaveAttribute('aria-pressed', 'false')
  expect(await requests(page)).toEqual([])
})

test('a ration is eaten from the inventory once the server says so, also by an exhausted character', async ({ page }) => {
  await open(page, 'equipment')
  const dialog = page.getByRole('dialog', { name: 'Equipment' }), eat = dialog.getByRole('button', { name: 'Eat 1 Ration' }), ration = tile(dialog, 'ration:v1')
  await page.evaluate(() => {
    const { server } = window
    server.goods = { ...server.goods, inventory: { ...server.goods.inventory, items: { mineral: 1, 'ration:v1': 2 } } }
    Object.assign(server, { hunger: .3, fatigue: 0, network: 'hold' })
    server.publish()
  })
  await tile(dialog, 'mineral').click()
  await expect(eat).toHaveCount(0)
  await ration.click()
  expect(await requests(page)).toEqual([])
  await eat.click()
  await expect(eat).toHaveAttribute('aria-disabled', 'true')
  await expect(ration).toContainText('×2')
  await page.evaluate(() => window.server.release())
  await expect(ration).toContainText('×1')
  expect(await page.evaluate(() => window.server.self!.vitals!.hunger)).toBeCloseTo(.7)
  await eat.click()
  await expect(ration).toHaveCount(0)
  await expect(dialog).toBeFocused()
  expect(await requests(page)).toEqual([{ kind: 'eat', itemId: 'ration:v1', carriedRevision: '4' }, { kind: 'eat', itemId: 'ration:v1', carriedRevision: '5' }])
})

/** Everything in a dialog that is wider than its place. */
const sideways = (dialog: Locator) => dialog.evaluate(el => [el, ...el.querySelectorAll('*')].filter(node => node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).overflowX !== 'visible').map(node => node.className))

test('the cockpit plans, starts and stops flights, and says why it cannot', async ({ page }, info) => {
  await open(page, 'cockpit')
  const dialog = page.getByRole('dialog', { name: 'Scout cockpit' }), button = (name: string) => dialog.getByRole('button', { name })
  await expect(dialog.getByRole('region', { name: 'Maintenance and upgrades' })).toBeVisible()
  await expect(dialog).toHaveCSS('opacity', '1')
  await page.screenshot({ path: info.outputPath('beside-the-chair.png') })
  await expect(button('Plan takeoff')).toHaveCount(0)
  await button('Take the pilot chair').click()
  await expect(feedback(page)).toHaveText('You are in the pilot chair.')
  const camera = dialog.getByRole('region', { name: 'World camera' }), view = async () => JSON.parse((await camera.getAttribute('data-view'))!)
  await expect(camera).toHaveAttribute('data-world-focus', 'scout')
  await expect(dialog).toContainText('Close the entry door first.')
  await expect(button('Coasting path')).toHaveAttribute('aria-disabled', 'true')
  await page.evaluate(() => { window.server.scout = { ...window.server.scout, closed: true }; window.server.publish() })
  await button('Plan takeoff').click()
  await expect(feedback(page)).toHaveText('The takeoff is planned. Nothing has started yet.')
  await expect(dialog.getByRole('region', { name: 'Planned takeoff' })).toContainText('7.5 GJ of 42 GJ free')

  // The camera looks around, and nothing of that reaches the server.
  const asked = await page.evaluate(() => window.server.requests.length)
  const box = (await dialog.locator('canvas').boundingBox())!, before = await view()
  await page.mouse.move(box.x + box.width * .7, box.y + box.height * .7)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * .75, box.y + box.height * .72, { steps: 3 })
  await page.mouse.up()
  await expect.poll(view).not.toEqual(before)
  await dialog.getByRole('button', { name: 'Planet', exact: true }).click()
  await expect(dialog).toContainText('Distance to its surface')
  await button('Focus selection').click()
  await expect(camera).toHaveAttribute('data-world-focus', 'planet')
  await expect(camera).toHaveAttribute('data-physical', /planet/)
  await button("Planet's orbit").click()
  await expect(camera).toHaveAttribute('data-trajectories', 'planet')
  await camera.press('Home')
  await expect(camera).toHaveAttribute('data-world-focus', 'scout')
  expect(await page.evaluate(() => window.server.requests.length)).toBe(asked)
  await page.screenshot({ path: info.outputPath('cockpit.png') })

  await page.evaluate(() => { window.server.network = 'lose' })
  await button('Start takeoff').click()
  await expect(feedback(page)).toHaveText(/Connection lost/)
  await page.evaluate(() => window.server.reconnect())
  // The repeated request reports the one flight that started.
  await expect(feedback(page)).toHaveText('The takeoff has started. It takes about 9 min.')
  expect(await page.evaluate(() => window.server.shipRevision)).toBe(8)
  await expect(dialog.getByRole('region', { name: 'Telemetry' })).toContainText('StateTaking off into orbitAltitude1.2 kmSpeed90 m/s')
  await expect(camera).toHaveAttribute('data-trajectories', 'planet')
  await button('Stop the flight program').click()
  await expect(button('Plan landing')).toBeVisible()
  await expect(camera).toHaveAttribute('data-trajectories', 'scout,planet')
  await expect(camera).toHaveAttribute('data-world-focus', 'scout')

  // One action leaves the view and the chair.
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  expect(await page.evaluate(() => window.server.scout.posture)).toBe('standing')

  // Without energy the view closes, and the pilot stays seated. Returning energy opens nothing by itself.
  const energy = (charged: boolean) => page.evaluate(charged => {
    const { goods } = window.server
    window.server.goods = { ...goods, machines: { ...goods.machines, power: { ...goods.machines.power, freeQ: charged ? 2_520_000_000_000 : 0, safetyQ: charged ? 180_000_000_000 : 0 } } }
    window.server.publish()
  }, charged)
  await page.getByRole('button', { name: 'Open cockpit' }).click()
  await button('Take the pilot chair').click()
  await expect(camera).toBeVisible()
  await energy(false)
  await expect(dialog).toHaveCount(0)
  expect(await page.evaluate(() => window.server.scout.posture)).toBe('seated')
  await page.getByRole('button', { name: 'Open cockpit' }).click()
  await expect(dialog).toContainText('The Scout has no energy.')
  await expect(dialog).toHaveCSS('opacity', '1')
  await page.screenshot({ path: info.outputPath('without-energy.png') })
  await energy(true)
  await expect(camera).toHaveCount(0)
  await button('Look outside').click()
  await expect(camera).toBeVisible()

  // The way out also works while the server owes an answer. The pilot then stays in the chair.
  await page.evaluate(() => { window.server.network = 'busy' })
  await button('Plan landing').click()
  await expect(button('Ask the server again')).toBeVisible()
  await button('Leave the pilot chair').click()
  await expect(dialog).toHaveCount(0)
  expect(await page.evaluate(() => window.server.scout.posture)).toBe('seated')

  // A visitor sees the ship, and cannot fly it.
  await page.evaluate(() => { window.server.scout = { world: window.server.world, positionM: [0, 2_741_085, 0], owned: false, posture: 'standing', closed: true }; window.server.publish() })
  await expect(dialog).toHaveCount(0)
  await page.getByRole('button', { name: 'Open cockpit' }).click()
  await expect(dialog).toContainText('Only the owner of this Scout can fly it.')
})

test('the pilot chooses where to land on the globe or by coordinates, and learns why a site is refused', async ({ page }, info) => {
  await open(page, 'cockpit')
  const dialog = page.getByRole('dialog', { name: 'Scout cockpit' }), button = (name: string) => dialog.getByRole('button', { name, exact: true })
  const camera = dialog.getByRole('region', { name: 'World camera' }), planned = dialog.getByRole('region', { name: 'Planned landing' })
  const last = async () => (await requests(page)).at(-1) as { kind: string; site?: unknown }
  await page.evaluate(() => {
    const { server } = window, positionM = [0, 2_841_085, 0] as const
    server.scout = { ...server.scout, closed: true, positionM,
      flight: { status: 'orbit', altitudeM: 100_000, speedMps: 3500, positionM, velocityMps: [3500, 0, 0], heading: [1, 0, 0] } }
    server.publish()
  })
  await button('Take the pilot chair').click()
  await expect(camera).toHaveAttribute('data-world-focus', 'scout')

  // Without a choice the Scout returns to where it came from.
  await expect(button('The site it left')).toHaveAttribute('aria-pressed', 'true')
  await button('Plan landing').click()
  await expect(planned).toBeVisible()
  expect(await last()).not.toHaveProperty('site')
  await button('Its home site').click()
  await expect(planned).toHaveCount(0)
  await button('Plan landing').click()
  await expect(planned).toBeVisible()
  expect(await last()).toMatchObject({ kind: 'forecast-flight', site: 'home' })

  // The globe comes into view, and a click on it names a place.
  await button('Another place').click()
  await expect(camera).toHaveAttribute('data-world-focus', 'planet')
  await expect(dialog).toContainText('Choose a place on the planet, or type its coordinates.')
  const box = (await dialog.locator('canvas').boundingBox())!, mark = dialog.getByRole('img', { name: 'Selected site marker' })
  const [x, y] = [box.x + box.width * .42, box.y + box.height * .55]
  await page.mouse.click(x, y)
  await expect(mark).toBeVisible()
  const marked = (await mark.boundingBox())!
  expect(Math.hypot(marked.x + marked.width / 2 - x, marked.y + marked.height / 2 - y)).toBeLessThan(6)
  await expect(dialog.getByLabel('Latitude °')).not.toHaveValue('')
  await expect(dialog).toContainText('1 HP/s')
  await page.screenshot({ path: info.outputPath('landing-site.png') })
  await camera.press('s')
  await expect(mark).toBeVisible()

  // Coordinates do the same without a pointer.
  await dialog.getByLabel('Latitude °').fill('91')
  await expect(button('Plan landing')).toHaveAttribute('aria-disabled', 'true')
  await dialog.getByLabel('Latitude °').fill('30')
  await dialog.getByLabel('Longitude °').fill('-90')
  await expect(dialog).toContainText('-1 °C')
  await page.evaluate(() => { window.server.siteRefusal = 'ship' })
  await button('Plan landing').click()
  await expect(feedback(page)).toHaveText(/Another ship is there/)
  await expect(planned).toHaveCount(0)
  await page.evaluate(() => { window.server.siteRefusal = undefined })
  await button('Plan landing').click()
  await expect(planned).toBeVisible()
  // A plan belongs to its place.
  await dialog.getByLabel('Longitude °').fill('-90.5')
  await expect(planned).toHaveCount(0)
  await expect(feedback(page)).toHaveCount(0)
  await dialog.getByLabel('Longitude °').fill('-90')
  await button('Plan landing').click()
  await button('Start landing').click()
  await expect(dialog).toContainText('On its way to a landing')
  expect(await last()).toMatchObject({ kind: 'start-flight', program: 'landing', site: [-.866025404, 0, .5] })
  await expect(dialog.getByRole('group', { name: 'Landing site' })).toHaveCount(0)
})

test('the pilot sees what the scanner found, and what it cannot tell from far away', async ({ page }, info) => {
  await open(page, 'cockpit')
  const dialog = page.getByRole('dialog', { name: 'Scout cockpit' }), button = (name: string) => dialog.getByRole('button', { name, exact: true })
  const view = dialog.getByRole('region', { name: 'In view' })
  const found = (contacts: object[], powered = true) => page.evaluate(([contacts, powered]) => {
    const { server } = window
    server.scout = { ...server.scout, scanner: { ...server.scout.scanner!, contacts: contacts as never, powered } }
    server.publish()
  }, [contacts, powered] as const)
  const contact = (id: string, x: number, rest: object = {}) => ({ id: 'contact:' + id, as: 'ship', positionM: [x, 2_741_085, 0], ageS: 4, ...rest })
  const contacts = [contact('a01', 40), contact('a02', 90, { as: 'wreck' }), contact('a03', 200, { velocity: [0, 60, 0] }), contact('a04', 2_000_000, { as: 'unknown', ageS: 7300 })]
  await found(contacts)
  await button('Take the pilot chair').click()
  await expect(view.getByRole('button', { name: 'Unknown object A04' })).toBeVisible()
  await button('Unknown object A04').click()
  await expect(view).toContainText('2 h 1 min ago')
  await expect(view).not.toContainText('Relative speed')
  await button('Flying Scout A03').click()
  await expect(view).toContainText('60 m/s')
  await button('Landed Scout A01').click()
  await expect(view).toContainText('40 m')
  await expect(view).toContainText('less than a minute ago')
  // Close to the ground the view tells the ships apart, and their labels do not cover each other.
  await button('Focus selection').click()
  for (let count = 0; count < 4; count++) await button('Zoom out').click()
  await expect(dialog.getByRole('button', { name: 'Select Landed Scout A01 in view' })).toBeVisible()
  await page.screenshot({ path: info.outputPath('contacts.png') })
  // What was found before stays while the scanner has no power, and a contact can be forgotten while it is selected.
  await found(contacts.slice(1), false)
  await expect(view).toContainText('The scanner waits for power.')
  await expect(view.getByRole('button', { name: 'Landed Scout A01' })).toHaveCount(0)
  await expect(view.getByRole('button', { name: 'Your Scout' })).toHaveAttribute('aria-pressed', 'true')
})

test('the navigation chart shows only what was measured, saves routes and moves nothing', async ({ page }, info) => {
  await open(page, 'cockpit')
  const dialog = page.getByRole('dialog', { name: 'Scout cockpit' }), button = (name: string) => dialog.getByRole('button', { name, exact: true })
  const view = dialog.getByRole('region', { name: 'In view' }).or(dialog.getByRole('tabpanel', { name: 'In view' })), camera = dialog.getByRole('region', { name: 'World camera' })
  const planet = 'salimon-fiction:awakening.s000007.p00', star = 'salimon-fiction:awakening.s000007.star'
  const seen = (positionM: number[], firstTick: string | null, lastTick: string) => ({ source: 'own-scanner', catalogRevision: 'starter-zone-s000007-v4', frameId: 'planet:starter-s000007', positionM, firstTick, lastTick })
  /** The next report of Core at a tick, with what the chart holds since then. */
  const tell = (tick: number, bodies?: object[], powered = true) => page.evaluate(([tick, bodies, powered]) => {
    const { server } = window
    server.clock = { ...server.clock, tick }
    server.scout = { ...server.scout, scanner: { ...server.scout.scanner!, powered, contacts: [{ id: 'contact:a01', as: 'ship', positionM: [40, 2_741_085, 0], ageS: 4 }] } }
    if (bodies) server.chart = { ...server.chart, bodies: { revision: String(tick), entries: bodies as never } }
    server.publish()
  }, [tick, bodies, powered] as const)
  await tell(300)
  await button('Take the pilot chair').click()
  await expect(button('Landed Scout A01')).toBeVisible()
  await expect.poll(() => page.evaluate(() => window.server.asked.filter(({ kind }) => kind === 'read-chart').length)).toBe(0)
  await button('Navigation chart').click()
  await expect(view).toContainText('Your chart is empty.')
  await expect(button('Landed Scout A01')).toHaveCount(0)
  await expect(button('Save route')).toBeDisabled()

  // One body is known from before places were kept. It has no place, so it cannot be drawn or used.
  await tell(600, [{ id: star, observed: null }, { id: planet, observed: seen([0, 0, 0], '600', '600') }])
  const known = view.getByRole('list', { name: 'Known planets and stars' })
  await expect(known.getByRole('listitem')).toHaveText([/^StarYour scanner knew this before places were kept\..*Known, place not measured$/, 'PlanetMeasured by the latest pulse, less than a minute ago'])
  await expect(known.getByRole('button', { name: 'Star' })).toBeDisabled()
  await expect(view.getByRole('combobox', { name: 'To', exact: true }).getByRole('option')).toHaveText(['Choose a place', 'Planet'])
  const far = [seen([-6e10, 1e9, 2e10], '900', '900'), seen([0, 0, 0], '600', '900')]
  await tell(900, [{ id: star, observed: far[0] }, { id: planet, observed: far[1] }])
  await known.getByRole('button', { name: 'Star' }).click()
  await expect(known.getByRole('button', { name: 'Star' })).toHaveAttribute('aria-pressed', 'true')
  await button('Focus selection').click()
  await expect(camera).toHaveAttribute('data-world-focus', 'star')
  // A day later without power, both are old. Their places stay where they were.
  await tell(900 + 86_400 * 60, undefined, false)
  await expect(known).toContainText('Old measurement, 1 d ago')
  await expect(view).toContainText('The scanner waits for power.')

  await view.getByRole('combobox', { name: 'To', exact: true }).selectOption({ label: 'Star' })
  await view.getByRole('combobox', { name: 'From', exact: true }).selectOption({ label: 'Star' })
  await expect(button('Save route')).toBeDisabled()
  await view.getByRole('combobox', { name: 'From', exact: true }).selectOption({ label: 'Planet' })
  await view.getByLabel('Name (optional)').fill('Homeward')
  await view.getByLabel('Short note (optional)').fill('Check the old fuel cache')
  await button('Back to your Scout').click()
  await button('Save route').click()
  await expect(feedback(page)).toHaveText('Route saved. Your Scout does not fly it.')
  await expect(button('Homeward')).toHaveAttribute('aria-pressed', 'true')
  await expect(camera).toHaveAttribute('data-trajectories', 'route:1')
  await expect(view).toContainText('Check the old fuel cache')
  await button('Show the whole route').click()
  await expect(dialog.getByRole('button', { name: 'Select Star in view' })).toBeVisible()
  expect((await requests(page)).map(({ kind }) => kind)).toEqual(['interact', 'record-route'])
  await page.screenshot({ path: info.outputPath('chart-1280x800.png') })
  expect(await sideways(dialog)).toEqual([])
  await page.setViewportSize({ width: 420, height: 800 })
  await dialog.getByRole('tab', { name: 'In view' }).click()
  await view.getByRole('list', { name: 'Saved routes' }).scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath('chart-420x800.png') })
  expect(await sideways(dialog)).toEqual([])

  await view.getByLabel('Search the chart').fill('fuel')
  await expect(view.getByRole('list', { name: 'Saved routes' }).getByRole('listitem')).toHaveCount(1)
  await expect(known.getByRole('listitem')).toHaveCount(0)
  await view.getByLabel('Search the chart').fill('Earth')
  await expect(view).toContainText('Nothing on the chart matches this search.')
  await view.getByLabel('Search the chart').fill('')
  // Another window saved a route first.
  await page.evaluate(() => { const { chart } = window.server; window.server.chart = { ...chart, routes: { ...chart.routes, revision: '5' } } })
  await button('Save route').click()
  await expect(feedback(page)).toHaveText(/The route was not saved/)

  // Without a connection the chart stays as last seen, and it is read again afterwards.
  await page.evaluate(() => window.server.disconnect())
  await expect(view).toContainText('This is the chart as last seen.')
  await expect(button('Homeward')).toBeVisible()
  await expect(button('Save route')).toHaveAttribute('aria-disabled', 'true')
  await page.evaluate(() => window.server.reconnect())
  await button('Live scanner').click()
  await expect(camera).toHaveAttribute('data-trajectories', '')
  await expect(button('Landed Scout A01')).toBeVisible()
})

test('many reports at once cost one picture, so that a slow device keeps up', async ({ page }) => {
  await open(page, 'cockpit')
  const dialog = page.getByRole('dialog', { name: 'Scout cockpit' })
  await dialog.getByRole('button', { name: 'Take the pilot chair' }).click()
  await expect(dialog.getByRole('region', { name: 'World camera' })).toHaveAttribute('data-physical', /planet/)
  const pictures = await page.evaluate(async () => {
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve)), { prototype } = WebGL2RenderingContext, { clear } = prototype
    let count = 0
    await frame()
    await frame()
    prototype.clear = function (mask) { count++; clear.call(this, mask) }
    for (let report = 0; report < 10; report++) {
      window.server.scout = { ...window.server.scout }
      window.server.publish()
      // The page takes in each report before the next one comes.
      await Promise.resolve()
      await Promise.resolve()
    }
    await frame()
    await frame()
    prototype.clear = clear
    return count
  })
  expect(pictures).toBeGreaterThan(0)
  expect(pictures).toBeLessThanOrEqual(2)
})

test('the pilot chooses a ship to meet, learns why one is refused and calls the meeting off', async ({ page }, info) => {
  await open(page, 'cockpit')
  const dialog = page.getByRole('dialog', { name: 'Scout cockpit' }), button = (name: string) => dialog.getByRole('button', { name, exact: true })
  const planned = dialog.getByRole('region', { name: 'Planned meeting' })
  await page.evaluate(() => {
    const { server } = window, positionM = [0, 2_841_085, 0] as const, contact = { as: 'ship' as const, positionM: [400_000, 2_812_785, 0] as const, ageS: 0 }
    server.scout = { ...server.scout, closed: true, positionM, scanner: { ...server.scout!.scanner!, contacts: [
      { ...contact, id: 'contact:0a1b', velocity: [3466, -493, 0] }, { ...contact, id: 'contact:0a1c' }, { ...contact, id: 'contact:0a1d', as: 'wreck' },
      { ...contact, id: 'contact:0a1e', as: 'wreck', positionM: [-600_000, 2_812_785, 0], velocity: [3466, 493, 0] }] },
      flight: { status: 'orbit', altitudeM: 100_000, speedMps: 3500, positionM, velocityMps: [3500, 0, 0], heading: [1, 0, 0] } }
    server.publish()
  })
  await button('Take the pilot chair').click()
  await expect(button('Land')).toHaveAttribute('aria-pressed', 'true')
  await button('Meet a ship or the station').click()
  await expect(dialog.getByRole('group', { name: 'Where to' }).getByRole('button')).toHaveText(['Flying Scout A1B · 401 km', 'Wreck in orbit A1E · 600.67 km'])
  await expect(dialog).toContainText('Choose where to go first.')
  await button('Flying Scout A1B · 401 km').click()
  await page.evaluate(() => { window.server.meetingRefusal = 'occupied' })
  await button('Plan meeting').click()
  await expect(feedback(page)).toHaveText('Error: Another ship is already on its way to this one, or every port of the station is taken.')
  await page.evaluate(() => { window.server.meetingRefusal = undefined })
  await button('Plan meeting').click()
  await expect(planned).toBeVisible()
  await page.screenshot({ path: info.outputPath('meeting.png') })
  // A plan belongs to one goal.
  await button('Land').click()
  await expect(planned).toHaveCount(0)
  await button('Meet a ship or the station').click()
  await button('Plan meeting').click()
  await button('Start meeting').click()
  await expect(feedback(page)).toHaveText('The meeting has started. It takes about 9 min.')
  expect((await requests(page)).at(-1)).toMatchObject({ kind: 'start-flight', program: 'meeting', targetId: 'contact:0a1b' })
  await expect(dialog).toContainText('On its way to another Scout')
  await button('Stop the flight program').click()
  await expect(feedback(page)).toHaveText('The Scout returns to a round orbit.')
})

test('a waiting pilot docks once the other owner allows it, and undocks behind closed doors', async ({ page }, info) => {
  await open(page, 'cockpit')
  const dialog = page.getByRole('dialog', { name: 'Scout cockpit' }), button = (name: string) => dialog.getByRole('button', { name, exact: true })
  const away = (status: 'holding' | 'docked', otherClosed = true) => page.evaluate(({ status, otherClosed }) => {
    const { server } = window, positionM = [0, 2_841_085, 0] as const, docked = status === 'docked'
    const flight = { status, altitudeM: 100_000, speedMps: 3500, positionM, velocityMps: [3500, 0, 0], heading: [1, 0, 0], ...(docked && { dockedTo: 'other' }) } as const
    const other = { ...flight, status: docked ? 'docked' : 'orbit', positionM: [50, 2_841_085, 0] } as const
    server.scout = { ...server.scout, closed: true, positionM, flight,
      beside: [{ id: 'other', space: 'other', at: [0, 0], positionM: other.positionM, closed: otherClosed, flight: other }] }
    server.publish()
  }, { status, otherClosed })
  await away('holding')
  await button('Take the pilot chair').click()
  await expect(dialog).toContainText('Waiting 50 m behind another Scout')
  await page.evaluate(() => { window.server.meetingRefusal = 'not-allowed' })
  await button('Plan docking').click()
  await expect(feedback(page)).toHaveText('Error: The other owner does not allow docking. They can allow it from their pilot chair.')
  await page.evaluate(() => { window.server.meetingRefusal = undefined })
  await button('Plan docking').click()
  await page.screenshot({ path: info.outputPath('docking.png') })
  await button('Start docking').click()
  expect((await requests(page)).at(-1)).toMatchObject({ kind: 'start-flight', program: 'docking' })
  await expect(dialog).toContainText('Docking with another Scout')
  await expect(button('Plan docking')).toHaveCount(0)

  await away('docked', false)
  await expect(dialog).toContainText('Docked with another Scout')
  await expect(dialog).toContainText('Close the entry door of the other Scout too.')
  await expect(button('Stop the flight program')).toHaveCount(0)
  await away('docked')
  await button('Plan undocking').click()
  await button('Start undocking').click()
  await expect(dialog).toContainText('Backing away from another Scout')

  await button('Allow docking').click()
  await expect(feedback(page)).toHaveText('Another Scout that waits beside yours may dock now.')
  expect((await requests(page)).at(-1)).toMatchObject({ kind: 'interact', action: 'allow-docking' })
  await expect(dialog).toContainText('Other Scouts may dock with yours.')
  await button('Refuse docking').click()
  await expect(dialog).toContainText('Other Scouts may not dock with yours.')
})

test('a pilot stops the turn of the Scout beside with stabilizers that its owner allows, and takes them back', async ({ page }, info) => {
  await open(page, 'cockpit')
  const dialog = page.getByRole('dialog', { name: 'Scout cockpit' }), part = dialog.getByRole('region', { name: 'Stabilizers', exact: true })
  const button = (name: string) => part.getByRole('button', { name, exact: true })
  const beside = (values: object) => page.evaluate(values => {
    const { server } = window, positionM = [0, 2_841_085, 0] as const
    const flight = { status: 'holding', altitudeM: 100_000, speedMps: 3500, positionM, velocityMps: [3500, 0, 0], heading: [1, 0, 0] } as const
    server.scout = { ...server.scout, closed: true, positionM, flight }
    server.stabilizers = { ...server.stabilizers, stored: [{ id: 'gear:0:worn', remaining: '1/2' }, { id: 'gear:0:new', remaining: '1000/1' }],
      beside: { shipId: 'other', allowed: true, hull: [], ...values } }
    server.publish()
  }, values)
  await beside({ allowed: false })
  await dialog.getByRole('button', { name: 'Take the pilot chair' }).click()
  await expect(part).toContainText('The other owner does not allow stabilizers. They can allow it from their pilot chair.')
  await beside({})
  await button('Send a stabilizer').click()
  await expect(feedback(page)).toHaveText('The stabilizer is on the other Scout.')
  // The best unit goes to the first free place.
  expect((await requests(page)).at(-1)).toMatchObject({ kind: 'send-stabilizer', gearId: 'gear:0:new', mount: 'bow-port' })
  await button('Stop its turn').click()
  await expect(feedback(page)).toHaveText('They stop its turn.')
  await expect(button('Stop its turn')).toHaveAttribute('aria-pressed', 'true')
  await part.scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath('stabilizers.png') })
  await button('End the program').click()
  await expect(button('End the program')).toHaveCount(0)
  await button('Take back: Bow, port side').click()
  await expect(part.getByRole('list', { name: 'Stabilizers that you sent' })).toHaveCount(0)

  await button('Allow stabilizers').click()
  await expect(part).toContainText('A Scout beside yours may turn it with stabilizers.')
  await page.evaluate(() => {
    const { server } = window
    server.stabilizers = { allowed: true, stored: [], hull: [{ id: 'gear:0:theirs', mount: 'aft-port', remaining: '900/1', own: false }] }
    server.publish()
  })
  await button('Take off: Stern, port side').click()
  await expect(feedback(page)).toHaveText('The stabilizer is in your storage.')
})

test('a pilot steadies a turning wreck without asking anyone, takes back what others left on it, docks and leaves', async ({ page }, info) => {
  await open(page, 'cockpit')
  const dialog = page.getByRole('dialog', { name: 'Scout cockpit' }), part = dialog.getByRole('region', { name: 'Stabilizers', exact: true })
  const button = (name: string) => dialog.getByRole('button', { name, exact: true })
  const away = (status: 'holding' | 'docked', turning = false) => page.evaluate(({ status, turning }) => {
    const { server } = window, positionM = [0, 2_841_085, 0] as const, docked = status === 'docked'
    const flight = { status, altitudeM: 100_000, speedMps: 3500, positionM, velocityMps: [3500, 0, 0], heading: [1, 0, 0], ...(docked && { dockedTo: 'wreck:1' }) } as const
    const { dockedTo: _, ...drifting } = { ...flight, dockedTo: undefined, status: docked ? 'docked' : 'orbit', positionM: [50, 2_841_085, 0], ...(turning && { spin: [0, 0, Math.PI / 180] as const }) } as const
    server.scout = { ...server.scout, closed: true, positionM, flight,
      beside: [{ id: 'wreck:1', space: 'wreck:1', at: [0, 0], positionM: drifting.positionM, closed: !docked, wreck: true, flight: drifting }] }
    server.stabilizers = { ...server.stabilizers, stored: [{ id: 'gear:0:new', remaining: '1000/1' }],
      ...(docked ? { beside: undefined } : { beside: { shipId: 'wreck:1', allowed: true, hull: [{ id: 'gear:0:left', mount: 'aft-port', remaining: '900/1', own: false }] } }) }
    server.publish()
  }, { status, turning })
  await away('holding', true)
  await button('Take the pilot chair').click()
  await expect(dialog).toContainText('Waiting 50 m behind a wreck')
  await expect(part).toContainText('The wreck turns 1° each second.')
  await button('Send a stabilizer').click()
  await expect(feedback(page)).toHaveText('The stabilizer is on the wreck.')
  await part.scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath('stabilizers-on-a-wreck.png') })
  await button('Take: Stern, port side').click()
  await expect(feedback(page)).toHaveText('The stabilizer is in your storage.')

  await away('holding')
  await expect(dialog).toContainText('nobody owns it')
  await button('Plan docking').click()
  await button('Start docking').click()
  await expect(dialog).toContainText('Docking with a wreck')
  // Its opening has no door that could hold the Scout back.
  await away('docked')
  await expect(dialog).toContainText('Docked with a wreck')
  await button('Plan undocking').click()
  await button('Start undocking').click()
  await expect(dialog).toContainText('Backing away from a wreck')
})

test('a pilot flies to the station, docks with the port that is kept for the Scout, and stops a turn first', async ({ page }, info) => {
  await open(page, 'cockpit')
  const dialog = page.getByRole('dialog', { name: 'Scout cockpit' }), button = (name: string) => dialog.getByRole('button', { name, exact: true })
  const away = (status: 'orbit' | 'holding' | 'docked', more: object = {}) => page.evaluate(({ status, more }) => {
    const { server } = window, positionM = [0, 2_841_085, 0] as const
    server.scout = { ...server.scout, closed: true, positionM, scanner: { ...server.scout!.scanner!, contacts: [
      { as: 'station', id: 'contact:0a1b', positionM: [400_000, 2_812_785, 0], ageS: 0, velocity: [3466, -493, 0] }] },
      flight: { status, altitudeM: 100_000, speedMps: 3500, positionM, velocityMps: [3500, 0, 0], heading: [0, 0, -1], ...more } }
    server.publish()
  }, { status, more })
  await away('orbit', { spin: [0, 0, Math.PI / 180] })
  await button('Take the pilot chair').click()
  await expect(dialog.getByRole('region', { name: 'Telemetry' })).toContainText('StateIn orbitAltitude100 kmSpeed3.5 km/sTurning1° each second')
  await expect(button('Land')).toHaveCount(0)
  await button('Plan steadying').click()
  await button('Start steadying').click()
  expect((await requests(page)).at(-1)).toMatchObject({ kind: 'start-flight', program: 'steadying' })
  await expect(dialog).toContainText('Stopping its turn')

  await away('orbit')
  await button('Meet a ship or the station').click()
  await button('Station · 401 km').click()
  await button('Plan meeting').click()
  await button('Start meeting').click()
  expect((await requests(page)).at(-1)).toMatchObject({ kind: 'start-flight', program: 'meeting', targetId: 'contact:0a1b' })
  await away('holding', { port: 'north' })
  await expect(dialog).toContainText('Waiting 50 m from the station')
  await expect(dialog).toContainText('The station lets everybody dock.')
  await away('docked', { port: 'north', spin: [0, 0, -Math.PI / 180] })
  await expect(dialog).toContainText('Docked with the station')
  await expect(dialog.getByRole('button', { name: 'Station' })).toHaveCount(1)
  await dialog.getByRole('button', { name: 'Station' }).click()
  await button('Focus selection').click()
  await page.screenshot({ path: info.outputPath('station.png') })
  await button('Plan undocking').click()
  await expect(dialog.getByRole('region', { name: 'Planned undocking' })).toBeVisible()
})

/** In the default orbit, with the time of Core and the flying contacts that the scanner found. */
const intoOrbit = (page: Page, contacts: object[] = []) => page.evaluate(contacts => {
  const { server } = window, positionM = [0, 2_841_085, 0] as const, speedMps = 3400
  server.clock = { tick: 60_000, epochS: 1000 }
  server.scout = { ...server.scout, closed: true, posture: 'seated', positionM, scanner: { ...server.scout.scanner!, contacts: contacts as never },
    flight: { status: 'orbit', altitudeM: 100_000, speedMps, positionM, velocityMps: [speedMps, 0, 0], heading: [1, 0, 0] } }
  server.publish()
}, contacts)
const flyingShip = { id: 'contact:b01', as: 'ship', positionM: [5000, 2_841_085, 0], velocity: [3410, 0, 0], ageS: 0 }

test('a pilot plans, starts, queues, stops and repeats free programs, and sees only what Core expects', async ({ page }, info) => {
  // The clock of this computer is a day ahead. Core's own time counts.
  await page.addInitScript(() => { const { now } = Date; Date.now = () => now() + 86_400_000 })
  await open(page, 'cockpit')
  await intoOrbit(page, [flyingShip])
  const dialog = page.getByRole('dialog', { name: 'Scout cockpit' }), button = (name: string | RegExp) => dialog.getByRole('button', { name, exact: true })
  const free = dialog.getByRole('region', { name: 'Free flight' }), plan = dialog.getByRole('region', { name: 'Planned program' }), queue = dialog.getByRole('region', { name: 'Flight queue' })
  const camera = dialog.getByRole('region', { name: 'World camera' }), trails = (names: string) => expect(camera).toHaveAttribute('data-trajectories', names)
  await button('Fly freely').click()
  await trails('scout')
  await button('Up').click()
  await button('Plan the program').click()
  await expect(feedback(page)).toHaveText('The program is planned. Nothing has started yet.')
  await expect(plan).toContainText('Turn the bow: Up, seen from a round orbit here')
  await expect(plan).toContainText('Height on the way100 km to 242.1 km')
  // What Core foresees is drawn next to the coasting path, and can be hidden. Looking around keeps it.
  await trails('scout,plan,after')
  await page.screenshot({ path: info.outputPath('free-plan-1280x800.png') })
  await button('Zoom in').click()
  await button('Planned path').click()
  await trails('scout')
  await button('Planned path').click()
  // Any change of the form drops the forecast, and so does time.
  await free.getByRole('button', { name: 'Planet', exact: true }).click()
  await expect(plan).toHaveCount(0)
  await trails('scout')
  await button('Plan the program').click()
  await expect(plan).toBeVisible()
  const pass = (seconds: number) => page.evaluate(seconds => {
    const { server } = window, { tick, epochS } = server.clock
    server.clock = { tick: tick + seconds * 60, epochS: epochS + seconds }
    server.publish()
  }, seconds)
  await pass(61)
  await expect(free).toContainText('The forecast is out of date, because its start has passed. Plan it again.')
  await expect(plan).toHaveCount(0)
  await trails('scout')

  // A program that needs a target follows what the scanner shows.
  await button('Brake or match').click()
  await button('Ship or station').click()
  await expect(free).toContainText('Choose a ship, a wreck or the station first.')
  await free.getByRole('button', { name: /^Flying Scout B01/ }).click()
  await expect(free).toContainText('Towards it −10 m/s')
  await button('Plan the program').click()
  await expect(plan).toContainText('Match the velocity of Flying Scout B01')
  await page.evaluate(() => {
    const { server } = window
    server.scout = { ...server.scout, scanner: { ...server.scout.scanner!, contacts: [] } }
    server.publish()
  })
  await expect(free).toContainText('the scanner does not show the target any more')
  await page.evaluate(() => { window.server.freeRefusal = { reason: 'no-way-back' } })
  await button('Return to orbit').click()
  await button('Plan the program').click()
  await expect(feedback(page)).toHaveText(/do not last for this program and the way back/)
  await expect(plan).toHaveCount(0)
  await page.evaluate(() => { window.server.freeRefusal = undefined })

  // A burn starts only when the server says so.
  await button('Burn').click()
  await free.getByLabel('Thrust %').fill('0')
  await expect(free).toContainText('Choose a thrust from 1 to 100 %')
  await free.getByLabel('Thrust %').fill('25')
  await button('Plan the program').click()
  await page.evaluate(() => { window.server.network = 'lose' })
  await button('Start it now').click()
  await expect(feedback(page)).toHaveText(/Connection lost/)
  await expect(queue).toHaveCount(0)
  await page.evaluate(() => window.server.reconnect())
  await expect(feedback(page)).toHaveText('The program has started.')
  await expect(queue).toContainText('Now: Burn ahead at 25 % for 20 s')
  await expect(dialog.locator('.flight-status')).toContainText('Burning')
  await expect(free).toContainText('A program is running.')
  await trails('scout')

  // More programs wait in their order. The times follow Core's clock.
  await button('Coast').click()
  await button('After the queue').click()
  await button('Plan the program').click()
  await button('Put it in the queue').click()
  await expect(feedback(page)).toHaveText('The program waits in the queue.')
  await button('Return to orbit').click()
  await button('At a time').click()
  await free.getByLabel('Minutes from now').fill('30')
  await button('Plan the program').click()
  await button('Put it in the queue').click()
  await expect(queue.getByRole('listitem')).toHaveCount(2)
  const [due, start] = await page.evaluate(() => {
    const [, { startTick }] = window.server.autopilot!.queue as unknown as [object, { startTick: string }]
    return [startTick, window.server.clock.tick]
  })
  expect(Number(due) - start).toBe(30 * 3600)
  await expect(queue).toContainText(/Return to the default orbit · not before \d\d:\d\d:\d\d( [AP]M)?, in 30 min/)
  await queue.scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath('free-queue-1280x800.png') })

  // Stopping one holds the rest until the pilot lets it go on.
  await button('Stop the flight program').click()
  await expect(feedback(page)).toHaveText('The program was stopped. The Scout keeps its motion.')
  await expect(queue).toContainText('The queue waits for you.')
  await expect(queue).toContainText('Stopped by you · Burn ahead at 25 % for 20 s was left')
  await button('Remove: Coast for 10 min').click()
  await expect(queue.getByRole('list', { name: 'Queued programs' }).getByRole('listitem')).toHaveCount(1)
  await button('Let the queue go on').click()
  await expect(feedback(page)).toHaveText('The queue goes on.')
  await expect(queue).not.toContainText('The queue waits for you.')
  await queue.scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath('free-stopped-1280x800.png') })
  // Nothing resumes by itself. The pilot can prepare the rest again, and plans it like any other program.
  const asked = (await requests(page)).length
  await button('Prepare again: Burn ahead at 25 % for 20 s').click()
  await expect(free.getByLabel('Thrust %')).toHaveValue('25')
  expect(await requests(page)).toHaveLength(asked)
  // The fixed programs wait until the queue is empty.
  await page.evaluate(() => { const { server } = window; server.scout = { ...server.scout, flight: { ...server.scout.flight!, status: 'orbit' } }; server.publish() })
  await button('Land').click()
  await expect(dialog).toContainText('Empty the flight queue first.')
  await button('Fly freely').click()
  // Someone else changed the queue first.
  await page.evaluate(() => { const { server } = window; server.autopilot = { ...server.autopilot!, revision: '99' } })
  await button('Remove: Return to the default orbit').click()
  await expect(feedback(page)).toHaveText(/The queue did not change/)
  await button('Remove: Return to the default orbit').click()
  await expect(queue).toContainText('Nothing is queued.')
})

test('the cockpit keeps the picture large and its panels in reach at every desktop size', async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  for (const [width, height] of [[960, 600], [1280, 720], [1920, 1080]] as const) for (const scale of ['100', '125']) {
    await page.setViewportSize({ width, height })
    await open(page, 'cockpit')
    await page.evaluate(scale => { document.querySelector<HTMLElement>('main')!.dataset.uiScale = scale }, scale)
    await intoOrbit(page, [flyingShip, { ...flyingShip, id: 'contact:a04', as: 'unknown', positionM: [2_000_000, 2_841_085, 0], velocity: undefined, ageS: 7300 }])
    const dialog = page.getByRole('dialog', { name: 'Scout cockpit' }), button = (name: string) => dialog.getByRole('button', { name, exact: true }), where = `${width} at ${scale}`
    const camera = dialog.getByRole('region', { name: 'World camera' }), shot = (name: string) => page.screenshot({ path: info.outputPath(`${name}-${width}-${scale}.png`) })
    await expect(camera).toHaveAttribute('data-physical', /planet/)
    expect(await dialog.boundingBox(), where).toEqual({ x: 0, y: 0, width, height })
    const picture = (await camera.boundingBox())!, together = width / (Number(scale) / 100) >= 1200
    expect(picture.width / width, where).toBeGreaterThan(.5)
    expect(picture.height / height, where).toBeGreaterThan(.7)
    await expect(dialog.getByRole('tab')).toHaveCount(together ? 0 : 2)
    await button('Plan landing').click()
    await button('Start landing').scrollIntoViewIfNeeded()
    expect(await sideways(dialog), where).toEqual([])
    for (const name of ['Leave the pilot chair', 'Start landing']) await expect(button(name), where).toBeInViewport({ ratio: 1 })
    await expect(feedback(page), where).toBeInViewport({ ratio: 1 })
    await shot('cockpit')
    if (!together) {
      await expect(button('Live scanner')).toBeHidden()
      await dialog.getByRole('tab', { name: 'Flight' }).press('ArrowRight')
      await expect(dialog.getByRole('tab', { name: 'In view' })).toBeFocused()
      await expect(button('Start landing')).toBeHidden()
    }
    await button('Flying Scout B01').click()
    await expect(dialog.getByRole('region', { name: 'Selected object' })).toContainText('Relative speed10 m/s')
    expect(await sideways(dialog), where).toEqual([])
    // Beside each other the two ships are one point here. Only the label of the selected one stays.
    await expect(button('Select Flying Scout B01 in view'), where).toBeVisible()
    await expect(button('Select Your Scout in view'), where).toHaveCount(0)
    await shot('cockpit-view')
    // The forecast survives a look at the other side.
    if (!together) await dialog.getByRole('tab', { name: 'In view' }).press('Home')
    await expect(button('Start landing')).toBeVisible()
    expect((await requests(page)).map(({ kind }) => kind)).toEqual(['forecast-flight'])
  }
})

test('the scanner says when it found nothing, waits for power or shows an old report', async ({ page }) => {
  await open(page, 'cockpit')
  await intoOrbit(page)
  const dialog = page.getByRole('dialog', { name: 'Scout cockpit' }), scanner = dialog.getByRole('region', { name: 'Live scanner' })
  const report = (scanner: object | undefined) => page.evaluate(scanner => {
    const { server } = window
    server.scout = { ...server.scout, scanner: scanner && { ...server.scout.scanner!, ...scanner } as never }
    server.publish()
  }, scanner)
  await expect(scanner).toContainText('2 found')
  await report({ bodies: [], contacts: [] })
  await expect(scanner).toContainText('0 found')
  await expect(scanner).toContainText('The scanner has not found anything yet.')
  await report({ powered: false })
  await expect(scanner).toContainText('No power')
  await report(undefined)
  await expect(scanner).toContainText('The scanner has not reported yet.')
  await page.evaluate(() => window.server.disconnect())
  await expect(scanner).toContainText('Last seen')
  await expect(scanner).toContainText('Connection lost. This is what the scanner showed last.')
  await expect(feedback(page)).toContainText('Connection lost')
})

test('free flight fits a narrow window and works without the picture', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.addInitScript(() => { HTMLCanvasElement.prototype.getContext = () => null })
  await open(page, 'cockpit')
  await intoOrbit(page, [flyingShip])
  const dialog = page.getByRole('dialog', { name: 'Scout cockpit' }), button = (name: string) => dialog.getByRole('button', { name, exact: true })
  await expect(dialog).toContainText('3D rendering is unavailable.')
  await button('Fly freely').click()
  await button('Reach a velocity').click()
  await dialog.getByRole('group', { name: 'Velocity in m/s' }).getByLabel('Up').fill('5')
  await button('Plan the program').click()
  // The same forecast is told in words.
  const plan = dialog.getByRole('region', { name: 'Planned program' })
  await expect(plan).toContainText('Reach Up 5 m/s, relative to a round orbit here')
  await expect(plan).toContainText('Height during the lap after it242.1 km')
  await button('Start it now').scrollIntoViewIfNeeded()
  expect(await sideways(dialog)).toEqual([])
  await page.screenshot({ path: info.outputPath('free-narrow-390x844.png') })
  await button('Start it now').click()
  await expect(dialog.getByRole('region', { name: 'Flight queue' })).toContainText('Now: Reach Up 5 m/s')
})

test('the flight controls work without the picture', async ({ page }) => {
  // The renderer cannot load at first, and this browser has no WebGL.
  let missing = true
  await page.route('**/WorldViewport-*.js', route => missing ? route.abort() : route.continue())
  await page.addInitScript(() => {
    const { getContext } = HTMLCanvasElement.prototype
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, ...rest: unknown[]) {
      return kind.startsWith('webgl') ? null : Reflect.apply(getContext, this, [kind, ...rest])
    } as typeof getContext
  })
  await open(page, 'cockpit')
  const dialog = page.getByRole('dialog', { name: 'Scout cockpit' }), button = (name: string) => dialog.getByRole('button', { name, exact: true })
  await page.evaluate(() => { window.server.scout = { ...window.server.scout, closed: true }; window.server.publish() })
  await button('Take the pilot chair').click()
  await expect(dialog.getByRole('alert').getByText('Navigation artwork could not load.')).toBeVisible()
  await button('Plan takeoff').click()
  await expect(dialog.getByRole('region', { name: 'Planned takeoff' })).toBeVisible()
  missing = false
  await button('Retry navigation').click()
  await expect(dialog).toContainText('3D rendering is unavailable.')
  await button('Star').click()
  await expect(dialog).toContainText('Distance to its surface')
  await button('Leave the pilot chair').click()
  await expect(dialog).toHaveCount(0)
  expect(await page.evaluate(() => window.server.scout.posture)).toBe('standing')
})

test('the pod warns before a logout that ends in death, and before another character dies', async ({ page }, info) => {
  await open(page, 'pod')
  const dialog = page.getByRole('dialog', { name: 'Stasis pod' }), button = (name: string) => dialog.getByRole('button', { name })
  await expect(dialog.getByRole('region', { name: 'Maintenance and upgrades' })).toBeVisible()
  await dialog.getByLabel('Transfer code').fill('AbCd1234')
  await page.evaluate(() => {
    window.server.told = [{ kind: 'rate-limited', retryAt: '2026-01-01T00:00:00.000Z' },
      { kind: 'pending', request: { runId: 'guest', proposalId: 'p' }, expiresAt: '2026-01-01T00:00:00.000Z', offlineDeath: 'sleeper' }, { kind: 'confirmed' }]
    window.server.offers = { podOffer: { proposalId: 'p', podId: 'pod-1', expiresAt: '2026-01-01T00:00:00.000Z', confirm: { runId: 'guest', offlineRunId: 'sleeper' } } }
  })
  await button('Offer my pod').click()
  await expect(feedback(page)).toHaveText(/Too many wrong codes. Try again after/)
  await button('Offer my pod').click()
  await expect(dialog).toContainText('Another character sleeps in this pod')
  await dialog.evaluate(element => Promise.all(element.getAnimations().map(({ finished }) => finished)))
  await page.screenshot({ path: info.outputPath('pod-offer.png') })
  await button('Let the sleeping character die').click()
  await expect(feedback(page)).toHaveText(/You confirmed the death/)
  expect((await requests(page)).at(-1)).toEqual({ kind: 'confirm-transfer-death', runId: 'guest', proposalId: 'p', offlineRunId: 'sleeper' })

  await page.evaluate(() => {
    const { server } = window
    server.scout = { ...server.scout, posture: 'in-pod' }
    server.told = [{ kind: 'confirm-logout', confirmationId: 'c', warning: { survivedTicks: 60 * 3600 * 30, firstFailureTick: 1, cause: 'power', lowReserve: true } }]
    server.publish()
  })
  await button('Prepare to log out').click()
  await expect(dialog).toContainText('expected to fail in about 1 d 6 h, because its power runs out')
  await page.screenshot({ path: info.outputPath('pod-logout.png') })
  await page.evaluate(() => { window.server.told = [{ cancelled: true }] })
  await button('Stay in the world').click()
  await expect(button('Prepare to log out')).toBeVisible()
  expect((await requests(page)).map(({ kind }) => kind)).not.toContain('confirm-logout')
})

test('the pod panel tells every state of a pod, its assignment and its condition as they are', async ({ page }) => {
  await open(page, 'pod')
  const dialog = page.getByRole('dialog', { name: 'Stasis pod' }), status = dialog.getByRole('region', { name: 'Pod status' })
  const reading = (name: string) => status.getByRole('listitem').filter({ hasText: name })
  const show = (pod: SampleServer['pod'], podId: string | null, posture: 'standing' | 'in-pod' = 'standing') => page.evaluate(([pod, podId, posture]) => {
    const { server } = window
    server.pod = pod; server.binding = { podId }; server.scout = { ...server.scout, posture }
    server.publish()
  }, [pod, podId, posture] as const)
  const enter = dialog.getByRole('button', { name: /^Enter/ }), noPod = dialog.getByText('No pod is assigned to you.')
  for (const [pod, podId, state, assignment, entry] of [
    [{ id: 'pod-1', state: 'own', assigned: true }, 'pod-1', 'Ready', 'Assigned to you', 'Enter the pod'],
    [{ id: 'pod-1', state: 'broken', assigned: true }, 'pod-1', 'Does not work', 'Assigned to you', undefined],
    [{ id: 'pod-2', state: 'foreign', assigned: true }, 'pod-1', 'Ready', 'Assigned to someone else', 'Enter and take this pod'],
    [{ id: 'pod-2', state: 'occupied', assigned: true }, 'pod-1', 'Someone is inside', 'Assigned to someone else', undefined],
    [{ id: 'pod-1', state: 'foreign' }, null, 'Ready', 'Assigned to nobody', 'Enter and take this pod'],
  ] as const) {
    await show(pod, podId)
    await expect(reading('State')).toContainText(state)
    await expect(reading('Assignment')).toContainText(assignment)
    if (entry) await expect(enter).toHaveText(entry)
    else await expect(enter).toHaveCount(0)
    await expect(noPod).toHaveCount(podId ? 0 : 1)
  }
  await expect(status).toContainText('Condition: 1000 / 1000 points')
  await expect(reading('Carried Banded mineral')).toContainText('3')
  // Nothing needs a repair, and work on a pod needs an empty one.
  await expect(dialog.getByRole('button', { name: /^Restore/ })).toHaveCount(0)
  await show(undefined, 'pod-1', 'in-pod')
  await expect(reading('State')).toContainText('You are inside')
  await expect(dialog.getByRole('region', { name: 'Maintenance and upgrades' })).toHaveCount(0)
  // Someone ended the assignment while the character was inside.
  await show(undefined, null, 'in-pod')
  await expect(reading('Assignment')).toContainText('Not assigned to you')
  await expect(dialog).toContainText('This pod is not yours any more.')
})

test('a worn pod is repaired with carried mineral only after the server commits', async ({ page }, info) => {
  await open(page, 'pod')
  const dialog = page.getByRole('dialog', { name: 'Stasis pod' }), restore = dialog.getByRole('button', { name: /^Restore/ })
  await page.evaluate(() => {
    const { server } = window, { machines } = server.goods, pod = machines.pod!
    server.goods = { ...server.goods, machines: { ...machines, pod: { ...pod, power: { ...pod.power, durability: Math.round(pod.power.durability * .85) } } } }
    server.shipRevision++
    server.network = 'hold'
    server.publish()
  })
  await expect(dialog).toContainText('Condition: 850 / 1000 points')
  await dialog.getByLabel('Mineral to spend').selectOption('2')
  await page.screenshot({ path: info.outputPath('pod-worn.png') })
  await restore.click()
  await expect(feedback(page)).toHaveText('Waiting for the server.')
  await expect(dialog).toContainText('Condition: 850 / 1000 points')
  await expect(restore).toHaveAttribute('aria-disabled', 'true')
  await page.evaluate(() => window.server.release())
  await expect(feedback(page)).toHaveText('Stasis Pod repaired.')
  await expect(dialog).toContainText('Condition: 1000 / 1000 points')
  await expect(dialog.getByRole('button', { name: 'Upgrade durability' })).toHaveAccessibleDescription('You do not carry enough material.')
})

test('the pod panel fits every desktop size, and a fatal choice takes the focus and stays in view', async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  for (const [width, height] of [[960, 600], [1280, 720], [1920, 1080]] as const) for (const scale of ['100', '125']) {
    await page.setViewportSize({ width, height })
    await open(page, 'pod')
    await page.evaluate(scale => {
      document.querySelector<HTMLElement>('main')!.dataset.uiScale = scale
      window.server.pod = { id: 'pod-1', state: 'own', assigned: true }
      window.server.publish()
    }, scale)
    const dialog = page.getByRole('dialog', { name: 'Stasis pod' }), where = `${width} at ${scale}`
    const fit = await dialog.evaluate(el => {
      const { x, y, right, bottom } = el.getBoundingClientRect()
      return { inside: x >= 0 && y >= 0 && right <= innerWidth && bottom <= innerHeight, sideways: [el, ...el.querySelectorAll('*')].filter(node => node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).overflowX !== 'visible').length,
        columns: new Set([...el.querySelectorAll('.ui-column')].map(column => column.getBoundingClientRect().x)).size }
    })
    expect(fit, where).toEqual({ inside: true, sideways: 0, columns: width === 960 && scale === '125' ? 1 : 2 })
    await page.screenshot({ path: info.outputPath(`pod-${width}-${scale}.png`) })
    await dialog.getByRole('button', { name: 'Give up my pod…' }).press('Enter')
    const choice = dialog.getByRole('group', { name: /your character dies for good when it leaves the world/ })
    await expect(choice).toBeFocused()
    await expect(choice, where).toBeInViewport({ ratio: 1 })
    await page.screenshot({ path: info.outputPath(`pod-choice-${width}-${scale}.png`) })
    await page.keyboard.press('Tab')
    await expect(choice.getByRole('button', { name: 'Give up my pod' })).toBeFocused()
    await choice.getByRole('button', { name: 'Keep my pod' }).press('Enter')
    await expect(choice).toHaveCount(0)
    await expect(dialog).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    expect(await requests(page)).toEqual([])
  }
})

test('an owner without a pod can assign the one in the own Scout, and only the owner can', async ({ page }, info) => {
  await open(page, 'pod')
  const dialog = page.getByRole('dialog', { name: 'Stasis pod' }), button = (name: string) => dialog.getByRole('button', { name })
  const own = (owned: boolean) => page.evaluate(owned => {
    const { server } = window
    server.binding = { podId: null }
    server.pod = { id: 'pod-1', state: 'foreign' }
    server.scout = { ...server.scout, owned }
    server.publish()
  }, owned)
  await own(false)
  await expect(button('Enter and take this pod')).toBeVisible()
  await expect(dialog.getByLabel('Transfer code')).toHaveCount(0)
  await own(true)
  await expect(dialog).toContainText('whoever has it now loses it')
  await dialog.getByLabel('Transfer code').fill('AbCd1234')
  await page.evaluate(() => {
    window.server.told = [{ kind: 'pending', request: { runId: 'guest', proposalId: 'p' }, expiresAt: '2026-01-01T00:00:00.000Z', offlineDeath: 'sleeper' }, { kind: 'confirmed' }]
    window.server.offers = { podOffer: { proposalId: 'p', podId: 'pod-1', expiresAt: '2026-01-01T00:00:00.000Z', confirm: { runId: 'guest', offlineRunId: 'sleeper' } } }
  })
  await button('Offer this pod').click()
  await expect(dialog).toContainText('Another character sleeps in this pod')
  await dialog.evaluate(element => Promise.all(element.getAnimations().map(({ finished }) => finished)))
  await page.screenshot({ path: info.outputPath('foreign-pod-offer.png') })
  await button('Let the sleeping character die').click()
  await expect(feedback(page)).toHaveText(/You confirmed the death/)
  expect(await requests(page)).toEqual([{ kind: 'submit-transfer', podId: 'pod-1', code: 'AbCd1234' },
    { kind: 'confirm-transfer-death', runId: 'guest', proposalId: 'p', offlineRunId: 'sleeper' }])
})

test('a pod offer that ended disappears on both sides by itself, and an open one survives closing the panel', async ({ page }, info) => {
  await open(page, 'pod')
  const pod = page.getByRole('dialog', { name: 'Stasis pod' }), expiresAt = '2026-01-01T00:00:00.000Z'
  const offers = (value: SampleServer['offers']) => page.evaluate(value => { window.server.offers = value; window.server.publish() }, value)
  const podOffer = { proposalId: 'p', podId: 'pod-1', expiresAt, confirm: { runId: 'guest', offlineRunId: 'sleeper' } }
  await offers({ podOffer })
  // The panel never saw the answer to the offer. The snapshot alone tells what is open.
  await expect(pod.getByRole('button', { name: 'Let the sleeping character die' })).toBeVisible()
  await offers({})
  await expect(pod.getByRole('button', { name: 'Let the sleeping character die' })).toHaveCount(0)
  await expect(pod).toContainText('Your offer has ended, and the pod did not change hands.')
  await pod.evaluate(element => Promise.all(element.getAnimations().map(({ finished }) => finished)))
  await page.screenshot({ path: info.outputPath('pod-offer-ended.png') })
  await offers({ podOffer: { ...podOffer, proposalId: 'q' } })
  await expect(pod).not.toContainText('Your offer has ended')

  await open(page, 'transfer')
  const transfer = page.getByRole('dialog', { name: 'Stasis transfer' }), button = (name: string) => transfer.getByRole('button', { name })
  await offers({ transferRequest: { proposalId: 'p', expiresAt } })
  await page.evaluate(expiresAt => { window.server.told = [{ kind: 'prompt', proposalId: 'p', expiresAt, hostName: 'Ada', shipName: 'Ada’s Scout' }, { kind: 'approved' }] }, expiresAt)
  await button('Read the offer').click()
  await button('Accept the offer').click()
  await expect(feedback(page)).toHaveText(/You accepted/)
  await offers({})
  await expect(transfer.getByRole('button', { name: 'Move now and leave everything behind' })).toHaveCount(0)
  await expect(transfer).toContainText('The offer has ended. You did not move.')
  await expect(transfer).not.toContainText('You accepted')
  await page.screenshot({ path: info.outputPath('transfer-offer-ended.png') })
  // Whoever rejects an offer knows that it is over.
  await offers({ transferRequest: { proposalId: 'q', expiresAt } })
  await page.evaluate(() => { window.server.told = [{ kind: 'rejected' }]; window.server.offers = {} })
  await button('Reject').click()
  await expect(feedback(page)).toHaveText('You rejected the offer.')
  await expect(transfer).not.toContainText('The offer has ended')
})

test('a transfer code is shown with its expiry by the time of the server, and is replaced, cancelled and lost as Core says', async ({ page }) => {
  await open(page, 'transfer')
  const dialog = page.getByRole('dialog', { name: 'Stasis transfer' }), own = dialog.getByRole('region', { name: 'Your transfer code' }), button = (name: string) => own.getByRole('button', { name })
  // The page learns the code from the answer. Core's time comes with every snapshot.
  const issued = (text: string) => page.evaluate(([text, start]) => {
    const { server } = window, expiresAt = new Date((start + server.clock.epochS + 3600) * 1000).toISOString()
    server.told = [{ kind: 'transfer-code', code: text, expiresAt }]
    server.binding = { podId: 'pod-1', code: { text, expiresAt } }
    server.release()
  }, [text, motion.reference_unix_seconds] as const)
  const later = (seconds: number) => page.evaluate(seconds => { const { server } = window; server.clock = { ...server.clock, epochS: server.clock.epochS + seconds }; server.publish() }, seconds)
  await expect(own).toContainText('No code shown')
  await page.evaluate(() => { window.server.network = 'hold' })
  await button('Create a code').press('Enter')
  await expect(feedback(page)).toHaveText('Waiting for the server.')
  await expect(own.locator('.transfer-code')).toHaveCount(0)
  await expect(button('Cancel my code')).toHaveAttribute('aria-disabled', 'true')
  await issued('AbCd1234')
  await expect(feedback(page)).toHaveText('Your new code is ready. Earlier codes no longer work.')
  await expect(own.locator('.transfer-code strong')).toHaveText('AbCd1234')
  await expect(own).toContainText('1 h left')
  await later(3000)
  await expect(own).toContainText('10 min left')
  await later(600)
  await expect(own).toContainText('Your code expired at')
  await expect(own.locator('.transfer-code')).toHaveCount(0)
  // A new code replaces the expired one, and cancelling removes it.
  await page.evaluate(() => { window.server.network = 'hold' })
  await button('Create a new code').click()
  await issued('EfGh5678')
  await expect(own.locator('.transfer-code strong')).toHaveText('EfGh5678')
  await page.evaluate(() => { const { server } = window; server.told = [{ revoked: true }]; server.binding = { podId: 'pod-1' } })
  await button('Cancel my code').click()
  await expect(feedback(page)).toHaveText('No code of yours works now.')
  await expect(own).toContainText('No code shown')
  // Core tells a code once, so the answer after a reconnect has none.
  await page.evaluate(() => { const { server } = window; server.told = [{ kind: 'transfer-code', expiresAt: '2026-01-01T00:00:00.000Z' }]; server.network = 'lose' })
  await button('Create a code').click()
  await expect(feedback(page)).toHaveText(/Connection lost/)
  await page.evaluate(() => window.server.reconnect())
  await expect(feedback(page)).toHaveText(/Your new code got lost with the connection/)
  expect((await requests(page)).map(({ kind }) => kind)).toEqual(['issue-transfer-code', 'issue-transfer-code', 'revoke-transfer-code', 'issue-transfer-code', 'issue-transfer-code'])
})

test('a received pod offer is read, accepted and confirmed step by step, and nothing is shown before Core says it', async ({ page }) => {
  await open(page, 'transfer')
  const dialog = page.getByRole('dialog', { name: 'Stasis transfer' }), offer = dialog.getByRole('region', { name: 'Pod offer' }), button = (name: string) => offer.getByRole('button', { name })
  const expiresAt = '2026-01-01T00:00:00.000Z', move = 'Move now and leave everything behind', prompt = { kind: 'prompt', proposalId: 'p', expiresAt, hostName: 'Ada', shipName: 'Ada’s Scout' }
  const serve = (change: Partial<Pick<SampleServer, 'told' | 'offers' | 'binding' | 'network'>>) => page.evaluate(change => { Object.assign(window.server, change); window.server.publish() }, change)
  await expect(offer).toContainText('No open offer')
  await expect(offer.getByRole('button')).toHaveCount(0)
  // Something changed since the offer was made. The next snapshot no longer has it.
  await serve({ offers: { transferRequest: { proposalId: 'old', expiresAt } }, told: [{ kind: 'unavailable' }] })
  await button('Read the offer').click()
  await expect(feedback(page)).toHaveText(/This offer has ended or something changed. Nothing moved./)
  await expect(button('Accept the offer')).toHaveCount(0)
  await serve({ offers: {} })
  await serve({ offers: { transferRequest: { proposalId: 'p', expiresAt } }, told: [prompt] })
  await expect(offer).not.toContainText('Ada')
  await button('Read the offer').press('Enter')
  const choice = offer.getByRole('group', { name: /Everything that your character carries and wears stays behind/ })
  await expect(choice).toBeFocused()
  for (const text of ['Ada’s Scout', 'You give it up', 'Every Scout stays with its owner.']) await expect(offer).toContainText(text)
  await expect(button(move)).toHaveCount(0)
  // The terms stay readable while the answer is open.
  await serve({ network: 'hold', told: [{ kind: 'approved' }] })
  await button('Accept the offer').press('Enter')
  await expect(feedback(page)).toHaveText('Waiting for the server.')
  await expect(offer).toContainText('Ada’s Scout')
  await expect(button(move)).toHaveCount(0)
  await page.evaluate(() => { window.server.binding = { podId: 'pod-1', approvedId: 'p' }; window.server.release() })
  await expect(feedback(page)).toHaveText('You accepted. Nothing has moved yet.')
  await expect(choice).toBeFocused()
  await expect(offer).toContainText('Ada’s Scout')
  // A panel that opens again asks for the names again. The offer stays accepted.
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await page.getByRole('button', { name: 'Open transfer' }).click()
  await expect(button(move)).toBeVisible()
  await serve({ told: [prompt] })
  await button('Read the offer again').click()
  await expect(offer).toContainText('Ada’s Scout')
  // Core refuses after recent damage, and the client offers no way around it.
  await button(move).click()
  await expect(feedback(page)).toHaveText(/You did not move.*lost health in the last minute/)
  await expect(button(move)).toBeVisible()
  // The answer to the move gets lost. It is asked again once, with the same operation.
  await serve({ told: [{ kind: 'transferred', podId: 'pod-2' }], network: 'lose' })
  await button(move).click()
  await expect(feedback(page)).toHaveText(/Connection lost/)
  await expect(button(move)).toHaveAttribute('aria-disabled', 'true')
  await page.evaluate(() => {
    const { server } = window
    server.offers = {}; server.binding = { podId: 'pod-2' }; server.scout = { ...server.scout, posture: 'in-pod' }
    server.reconnect()
  })
  await expect(feedback(page)).toHaveText('You moved. This pod is yours now.')
  await expect(offer).toContainText('No open offer')
  await expect(offer).not.toContainText('The offer has ended')
  const moves = await page.evaluate(() => window.server.requests.filter(({ intent }) => intent.kind === 'commit-transfer').map(({ operationId }) => operationId))
  expect([moves.length, new Set(moves).size]).toEqual([3, 2])
})

test('the transfer panel fits every desktop size with long names, and the last step stays in view', async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const expiresAt = new Date((motion.reference_unix_seconds + 3000) * 1000).toISOString()
  for (const [width, height] of [[960, 600], [1280, 720], [1920, 1080]] as const) for (const scale of ['100', '125']) for (const hostName of ['Ada', 'W'.repeat(80)]) {
    await page.setViewportSize({ width, height })
    await open(page, 'transfer')
    const dialog = page.getByRole('dialog', { name: 'Stasis transfer' }), where = `${width} at ${scale} for ${hostName}`
    const shot = async (name: string) => { if (hostName === 'Ada') await page.screenshot({ path: info.outputPath(`${name}-${width}-${scale}.png`) }) }
    const fits = async () => expect(await dialog.evaluate(el => {
      const { x, y, right, bottom } = el.getBoundingClientRect()
      return { inside: x >= 0 && y >= 0 && right <= innerWidth && bottom <= innerHeight, sideways: [el, ...el.querySelectorAll('*')].filter(node => node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).overflowX !== 'visible').length,
        columns: new Set([...el.querySelectorAll('.ui-column')].map(column => column.getBoundingClientRect().x)).size }
    }), where).toEqual({ inside: true, sideways: 0, columns: width === 960 && scale === '125' ? 1 : 2 })
    await page.evaluate(([scale, hostName, expiresAt]) => {
      const { server } = window
      document.querySelector<HTMLElement>('main')!.dataset.uiScale = scale
      server.binding = { podId: 'pod-1', code: { text: 'AbCd1234', expiresAt } }
      server.told = [{ kind: 'prompt', proposalId: 'p', expiresAt, hostName, shipName: `${hostName}’s Scout`.slice(-80) }]
      server.publish()
    }, [scale, hostName, expiresAt] as const)
    await fits()
    await shot('code')
    await page.evaluate(expiresAt => { window.server.offers = { transferRequest: { proposalId: 'p', expiresAt } }; window.server.publish() }, expiresAt)
    await expect(dialog.getByRole('button', { name: 'Read the offer' }), where).toBeInViewport({ ratio: 1 })
    await shot('received')
    await dialog.getByRole('button', { name: 'Read the offer' }).press('Enter')
    const choice = dialog.getByRole('group', { name: /stays behind where it stands now/ })
    await expect(choice).toBeFocused()
    await expect(choice, where).toBeInViewport({ ratio: 1 })
    await fits()
    await shot('read')
    await page.evaluate(() => { window.server.binding = { ...window.server.binding, approvedId: 'p' }; window.server.publish() })
    await expect(choice).toBeFocused()
    await expect(choice, where).toBeInViewport({ ratio: 1 })
    await fits()
    await shot('accepted')
    await page.keyboard.press('Tab')
    await expect(choice.getByRole('button', { name: 'Move now and leave everything behind' })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    expect((await requests(page)).map(({ kind }) => kind)).toEqual(['review-transfer'])
  }
})

test('a pod of someone else says what taking it means, and asks again before a sleeper dies', async ({ page }, info) => {
  await open(page, 'pod')
  const dialog = page.getByRole('dialog', { name: 'Stasis pod' }), button = (name: string) => dialog.getByRole('button', { name })
  const reach = (state: 'foreign' | 'occupied' | 'broken') => page.evaluate(state => { window.server.pod = { id: 'pod-2', state }; window.server.publish() }, state)
  await reach('occupied')
  await expect(dialog).toContainText('Someone is inside this pod.')
  await expect(button('Offer my pod')).toHaveCount(0)
  await reach('broken')
  await expect(dialog).toContainText('This pod does not work.')
  await expect(button('Offer this pod')).toHaveCount(0)
  await reach('foreign')
  await expect(dialog).toContainText('it becomes yours, and you give up the one that you have now')
  await page.evaluate(() => { window.server.told = [{ kind: 'confirm-claim', podId: 'pod-2', confirmationId: 'c' }, { cancelled: true }, { kind: 'confirm-claim', podId: 'pod-2', confirmationId: 'd' }] })
  await button('Enter and take this pod').click()
  await expect(dialog).toContainText('that character dies for good')
  await expect(feedback(page)).toHaveText('Nothing has changed yet. Read the warning first.')
  await dialog.evaluate(element => Promise.all(element.getAnimations().map(({ finished }) => finished)))
  await page.screenshot({ path: info.outputPath('pod-claim-warning.png') })
  await button('Leave the pod alone').click()
  await expect(feedback(page)).toHaveText('You left the pod alone.')
  await button('Enter and take this pod').click()
  await button('Take the pod and let the character die').click()
  // The server says that something changed meanwhile, so the old warning is gone.
  await expect(feedback(page)).toHaveText(/You did not take the pod, because something changed/)
  await expect(button('Enter and take this pod')).toBeVisible()
  expect(await requests(page)).toEqual([{ kind: 'interact', action: 'enter-pod', targetId: 'pod-2' }, { kind: 'cancel-claim', confirmationId: 'c' },
    { kind: 'interact', action: 'enter-pod', targetId: 'pod-2' }, { kind: 'confirm-claim', podId: 'pod-2', confirmationId: 'd' }])
})

test('ending an assignment says what it means, and asks again before the own pod or a sleeper is lost', async ({ page }, info) => {
  await open(page, 'pod')
  const dialog = page.getByRole('dialog', { name: 'Stasis pod' }), section = dialog.getByRole('region', { name: 'End the assignment' }), button = (name: string) => section.getByRole('button', { name })
  const pod = (value: SampleServer['pod']) => page.evaluate(value => { window.server.pod = value; window.server.publish() }, value)
  const still = () => dialog.evaluate(element => Promise.all(element.getAnimations().map(({ finished }) => finished)))
  await pod({ id: 'pod-1', state: 'foreign' })
  // Nobody has this pod.
  await expect(section).toHaveCount(0)
  await pod({ id: 'pod-1', state: 'own', assigned: true })
  await button('Give up my pod…').click()
  await expect(section).toContainText('your character dies for good when it leaves the world')
  await section.scrollIntoViewIfNeeded()
  await still()
  await page.screenshot({ path: info.outputPath('own-pod-warning.png') })
  await button('Keep my pod').click()
  expect(await requests(page)).toEqual([])
  await button('Give up my pod…').click()
  await page.evaluate(() => { window.server.told = [{ kind: 'pod-unassigned', podId: 'pod-1' }] })
  await button('Give up my pod').click()
  await expect(feedback(page)).toHaveText('You have no pod now.')

  // A broken pod or one that is in use can also lose its assignment.
  for (const state of ['occupied', 'broken', 'foreign'] as const) {
    await pod({ id: 'pod-2', state, assigned: true })
    await expect(button('End the assignment')).toBeVisible()
  }
  await page.evaluate(() => { window.server.told = [{ kind: 'confirm-unassign', podId: 'pod-2', confirmationId: 'c' }, { cancelled: true }, { kind: 'confirm-unassign', podId: 'pod-2', confirmationId: 'd' }] })
  await button('End the assignment').click()
  await expect(section).toContainText('that character dies for good')
  await expect(feedback(page)).toHaveText('Nothing has changed yet. Read the warning first.')
  await section.scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath('sleeper-warning.png') })
  await button('Leave the assignment alone').click()
  await expect(feedback(page)).toHaveText('You left the assignment alone.')
  await button('End the assignment').click()
  await button('End it and let the character die').click()
  await expect(feedback(page)).toHaveText(/The assignment stays, because something changed/)
  expect(await requests(page)).toEqual([{ kind: 'unassign-pod', podId: 'pod-1' }, { kind: 'unassign-pod', podId: 'pod-2' }, { kind: 'cancel-unassign', confirmationId: 'c' },
    { kind: 'unassign-pod', podId: 'pod-2' }, { kind: 'confirm-unassign', podId: 'pod-2', confirmationId: 'd' }])
})

test('the vitals show the conditions outside and what the suit does against them', async ({ page }, info) => {
  await page.goto(url)
  const meet = (surroundings: object, remaining: string) => page.evaluate(([surroundings, remaining]) => {
    const { server } = window, { inventory } = server.goods
    const worn = { id: 'gear:0:worn', definitionId: 'suit:basic', remaining: '1000/1', location: { kind: 'equipped' } } as const
    const shield = { id: 'gear:0:shield', definitionId: 'module:radiation:t1', remaining, location: { kind: 'installed', suitId: worn.id, slot: 0 } } as const
    server.surroundings = surroundings
    server.goods = { ...server.goods, inventory: { ...inventory, equipment: { version: 1, generation: 0, instances: remaining ? [worn, shield] : [worn] } } }
    server.publish()
  }, [surroundings, remaining] as const)
  const hud = page.getByRole('complementary', { name: 'Survival condition' }), protection = hud.getByRole('list', { name: 'Suit protection outside' })
  const climate = { temperatureC: -26, radiation: 1, toxicity: 0 }
  await meet({ climate, exposure: { radiation: 0, poison: 0, harm: ['temperature'] } }, '3/1')
  await expect(hud).toContainText('Outside: -26°C · Radiation 1 HP/s')
  await expect(protection.getByRole('listitem')).toHaveText(['Temperature · Missing protection', 'Radiation · Protection sufficient'])
  await expect(hud.getByRole('status').first()).toContainText('The temperature is harming you. Get into a Scout. Radiation module · Tier 1 has 1% left.')
  await expect(hud.getByLabel('Radiation exposure')).toHaveCount(0)
  await meet({ climate, exposure: { radiation: 41.2, poison: 0, harm: ['temperature'] } }, '')
  await expect(hud.getByText('Radiation module · Tier 1 is used up. Its protection is gone.')).toBeVisible()
  await expect(hud.getByLabel('Radiation exposure')).toBeVisible()
  await page.screenshot({ path: info.outputPath('conditions.png') })
  await meet({ climate: { temperatureC: 24, radiation: 0, toxicity: 0 } }, '')
  await expect(hud).toContainText('Outside: 24°C')
  await expect(protection).toHaveCount(0)
  await expect(hud.getByText('is used up')).toBeHidden({ timeout: 8000 })
})

test('the notebook records, searches and names, and deploys only a reviewed spot', async ({ page }, info) => {
  await page.goto(url)
  await page.evaluate(() => {
    const { server } = window
    server.goods = { ...server.goods, inventory: { ...server.goods.inventory, items: { 'field-marker-kit:v1': 2 } } }
    server.publish()
  })
  await page.getByRole('button', { name: 'Open notebook' }).click()
  const notebook = page.getByRole('dialog', { name: 'Field notebook' }), notes = notebook.getByRole('list', { name: 'Notes and observations' })
  await expect(notebook.getByText('Nothing recorded yet.')).toBeVisible()
  await notebook.getByLabel('Name (optional)').fill('Quiet hollow')
  await notebook.getByLabel('Short note (optional)').fill('Flat enough for a camp')
  await notebook.getByRole('button', { name: 'Mark current location' }).click()
  await expect(feedback(page)).toHaveText('Location recorded.')
  await expect(notebook.getByLabel('Name (optional)')).toHaveValue('')
  await notebook.getByRole('button', { name: 'Inspect Mineral outcrop' }).click()
  await expect(notes.getByRole('listitem')).toHaveCount(2)
  await notebook.getByLabel('Search notes').fill('camp')
  await expect(notes.getByRole('listitem')).toHaveText([/Quiet hollow.*pilot note.*Flat enough/])
  await expect(notebook).toContainText('2 / 256')
  await notebook.getByLabel('Search notes').fill('ridge')
  await expect(notebook.getByText('Nothing here matches this search.')).toBeVisible()
  // Another list starts without the search, and the arrow keys move between them.
  const tab = (name: string) => notebook.getByRole('tab', { name, exact: true })
  await tab('Notes').focus()
  await page.keyboard.press('ArrowRight')
  await expect(tab('Regions')).toBeFocused()
  await expect(notebook.getByLabel('Search regions')).toHaveValue('')
  await expect(notebook.getByRole('list', { name: 'Visited regions, latest first' }).getByRole('listitem')).toHaveText([/Region 0 \/ 0.*Latest/])
  await page.keyboard.press('ArrowRight')
  await expect(notebook.getByText('You have not deployed a marker.')).toBeVisible()

  // A step, a changed load, Escape and Cancel all end the review, and nothing was asked.
  const deploy = notebook.getByRole('button', { name: 'Deploy field marker' }), confirm = notebook.getByRole('button', { name: 'Confirm deployment' })
  const asked = (await requests(page)).length
  for (const interrupt of [
    () => page.evaluate(() => { const { server } = window; server.ground = { ...server.ground!, placeId: server.world.placeIdOf([31.4, 2_741_085, 18]), positionM: [31.4, 2_741_085, 18] }; server.publish() }),
    () => page.evaluate(() => { window.server.carriedRevision++; window.server.publish() }),
    () => page.keyboard.press('Escape'),
    () => notebook.getByRole('button', { name: 'Cancel deployment' }).click(),
  ]) {
    await deploy.click()
    await expect(notebook.getByRole('group', { name: /cannot be taken back/ })).toBeFocused()
    await interrupt()
    await expect(confirm).toHaveCount(0)
    await expect(notebook).toBeVisible()
  }
  expect(await requests(page)).toHaveLength(asked)
  await deploy.click()
  await notebook.getByLabel('Marker name').fill('North camp')
  await page.screenshot({ path: info.outputPath('notebook-review.png') })
  await page.evaluate(() => { window.server.network = 'lose' })
  await confirm.click()
  await expect(feedback(page)).toHaveText(/Connection lost/)
  await page.evaluate(() => window.server.reconnect())
  await expect(feedback(page)).toHaveText('Field marker deployed.')
  await expect(notebook.getByRole('list', { name: 'Marker kits' })).toContainText('1 carried')
  await expect(notebook.getByText('One of your markers already stands here.')).toBeVisible()

  const marker = notebook.getByRole('list', { name: 'Your field markers' }).getByRole('listitem')
  await marker.getByRole('button', { name: 'Rename' }).click()
  await marker.getByLabel('New name').fill('Base')
  await marker.getByRole('button', { name: 'Save name' }).click()
  await expect(marker).toContainText('Base')
  await expect(marker.getByRole('button', { name: 'Rename' })).toBeFocused()
  await marker.getByRole('button', { name: 'Guide me' }).click()
  await expect(marker.getByRole('button', { name: 'Stop guidance' })).toBeVisible()
  await expect(marker).toContainText('You are at the marker.')
  await expect.poll(() => page.evaluate(() => window.server.followed)).toMatch(/^marker:/)

  // Aboard there is nothing to mark, and the records stay readable.
  await page.evaluate(() => { window.server.ground = undefined; window.server.publish() })
  await expect(notebook.getByText('Stand outdoors to record where you are')).toBeVisible()
  await expect(notebook.getByText('Stand outdoors to deploy a marker.')).toBeVisible()
  await page.setViewportSize({ width: 420, height: 800 })
  await page.screenshot({ path: info.outputPath('notebook-420x800.png') })
  await page.keyboard.press('Escape')
  await expect(notebook).toHaveCount(0)
})

test('the notebook says what is missing, refused or full', async ({ page }) => {
  await page.goto(url)
  await page.getByRole('button', { name: 'Open notebook' }).click()
  const notebook = page.getByRole('dialog', { name: 'Field notebook' }), mark = notebook.getByRole('button', { name: 'Mark current location' })
  await mark.click()
  await expect(notebook.getByRole('listitem').filter({ hasText: 'Field location' })).toBeVisible()
  // Another character starts with nothing of the last one, also while its own notebook is still on the way.
  await page.evaluate(() => {
    const { server } = window, ask = server.ask.bind(server)
    let answer = () => {}
    const asked = new Promise<void>(resolve => { answer = resolve })
    server.ask = async intent => { await asked; return ask(intent) }
    Object.assign(window, { answer })
    server.characterId = 'run-2'
    server.marks = { revision: 0, entries: [] }
    server.publish()
  })
  await expect(notebook.getByText('Reading your notebook.')).toBeVisible()
  await expect(notebook.getByText('Field location')).toHaveCount(0)
  await page.evaluate(() => { window.server.disconnect() })
  await expect(notebook.getByText('Your notebook is not read yet.')).toBeVisible()
  await expect(mark).toBeDisabled()
  await page.evaluate(() => { (window as unknown as { answer: () => void }).answer(); window.server.reconnect() })
  await expect(notebook.getByText('Nothing recorded yet.')).toBeVisible()
  await expect(notebook.getByText('Carry a field marker kit first.')).toBeVisible()
  await expect(notebook.getByRole('list', { name: 'Marker kits' })).toContainText('0 carried')

  // A marker that changed elsewhere keeps the name that the server has.
  await page.evaluate(() => {
    const { server } = window
    server.markers = { revision: 1, entries: [{ id: 'marker:far', revision: '0', name: 'Far camp', position: [90, 2_741_085, 18] }] }
    server.publish()
  })
  await notebook.getByRole('tab', { name: 'Markers' }).click()
  const marker = notebook.getByRole('list', { name: 'Your field markers' }).getByRole('listitem')
  await marker.getByRole('button', { name: 'Rename' }).click()
  await marker.getByLabel('New name').fill(' ')
  await expect(marker.getByText('Enter a marker name.')).toBeVisible()
  await marker.getByRole('button', { name: 'Keep name' }).click()
  await expect(marker).toContainText('Far camp')
  await marker.getByRole('button', { name: 'Rename' }).click()
  await marker.getByLabel('New name').fill('Lost camp')
  await page.evaluate(() => { const { server } = window; server.markers = { ...server.markers, entries: server.markers.entries.map(entry => ({ ...entry, revision: '7' })) } })
  await marker.getByRole('button', { name: 'Save name' }).click()
  await expect(feedback(page)).toHaveText(/^Error: /)
  await expect(marker).toContainText('Far camp')

  await page.evaluate(() => {
    const { server } = window
    server.marks = { revision: 9, entries: Array.from({ length: 256 }, (_, i) => ({ id: `mark:v1:${i}`, landmarkId: null, provenance: 'user-note' as const, name: `Spot ${i}`, note: 'Seen', position: [i, 2_741_085, 18] as const })) }
    server.publish()
  })
  await expect(notebook.getByText('Your notebook is full (256 records).').first()).toBeVisible()
  await expect(mark).toBeDisabled()
})

test('the notebook keeps entry and lists side by side at every desktop size', async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  for (const [width, height] of [[960, 600], [1280, 720], [1920, 1080]] as const) for (const scale of ['100', '125']) {
    await page.setViewportSize({ width, height })
    await page.goto(url)
    await page.evaluate(scale => {
      const { server } = window, notes = [['Quiet hollow', 'Flat enough for a camp'], ['Mineral outcrop', ''], ['North ridge', 'Wind picks up after dusk'], ['Field location', '']] as const
      document.querySelector<HTMLElement>('main')!.dataset.uiScale = scale
      server.goods = { ...server.goods, inventory: { ...server.goods.inventory, items: { 'field-marker-kit:v1': 2 } } }
      server.marks = { revision: 1, entries: Array.from({ length: 24 }, (_, i) => { const [name, note] = notes[i % 4]!; return { id: `mark:v1:${i}`, landmarkId: null, name, note,
        provenance: note ? 'user-note' as const : i % 4 === 1 ? 'known-physical-source' as const : 'personally-observed-estimate' as const, position: [i, 2_741_085, 18] as const } }) }
      server.markers = { revision: 1, entries: [{ id: 'marker:a', revision: '0', name: 'North camp', position: [90, 2_741_085, 18] }, { id: 'marker:b', revision: '0', name: 'Water', position: [10, 2_741_085, 18] }] }
      server.publish()
    }, scale)
    await page.getByRole('button', { name: 'Open notebook' }).click()
    const notebook = page.getByRole('dialog', { name: 'Field notebook' }), where = `${width} at ${scale}`
    const entries = notebook.getByRole('tabpanel')
    await expect(entries.getByRole('listitem')).toHaveCount(24)
    const fit = await notebook.evaluate(dialog => {
      const box = dialog.getBoundingClientRect(), content = dialog.querySelector('.ui-dialog-content')!
      return { inside: box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight, sideways: content.scrollWidth - content.clientWidth,
        columns: new Set([...dialog.querySelectorAll('.ui-column')].map(column => Math.round(column.getBoundingClientRect().left))).size }
    })
    expect(fit, where).toEqual({ inside: true, sideways: 0, columns: width === 960 && scale === '125' ? 1 : 2 })
    await page.screenshot({ path: info.outputPath(`notebook-${width}-${scale}.png`) })
    // The keyboard reaches a list that scrolls by itself.
    await entries.focus()
    await page.keyboard.press('End')
    await expect(entries.getByRole('listitem').last(), where).toBeInViewport()
    await notebook.getByRole('tab', { name: 'Markers' }).click()
    await entries.getByRole('button', { name: 'Guide me' }).first().click()
    await expect(entries.getByRole('listitem').first()).toContainText('You are at the marker.')
    await notebook.getByRole('button', { name: 'Deploy field marker' }).click()
    await expect(notebook.getByRole('button', { name: 'Confirm deployment' }), where).toBeInViewport()
    await page.screenshot({ path: info.outputPath(`notebook-review-${width}-${scale}.png`) })
  }
})

test('the locker takes its materials, gives them back until it has all, and opens once it stands', async ({ page }, info) => {
  await page.goto(url)
  await page.getByRole('button', { name: 'Open locker' }).click()
  const locker = page.getByRole('dialog', { name: 'Utility locker' }), stock = locker.getByRole('list', { name: 'Materials' })
  await expect(locker).toContainText('5 kg in 2 slots. It takes 2 Banded mineral and 1 Plate biomass, and 5 seconds of assembly.')
  await locker.getByRole('button', { name: 'Plan the locker' }).click()
  await expect(feedback(page)).toHaveText('The mount is marked. Put the materials in.')
  await locker.getByRole('button', { name: 'Put in 2 Banded mineral' }).click()
  await expect(stock).toContainText('2 of 2 in place · 1 carried')
  await page.screenshot({ path: info.outputPath('locker-plan.png') })
  await locker.getByRole('button', { name: 'Cancel the plan' }).click()
  await expect(feedback(page)).toHaveText('The plan is cancelled. You have everything back.')
  expect((await page.evaluate(() => window.server.self!.cargo!.items)).mineral).toBe(3)

  // A lost answer settles once.
  await locker.getByRole('button', { name: 'Plan the locker' }).click()
  await page.evaluate(() => { window.server.network = 'lose' })
  await locker.getByRole('button', { name: 'Put in 2 Banded mineral' }).click()
  await expect(feedback(page)).toHaveText(/Connection lost/)
  await page.evaluate(() => { window.server.reconnect(); window.server.mountBlocked = true })
  await expect(feedback(page)).toHaveText('Put 2 Banded mineral into the locker.')
  await locker.getByRole('button', { name: 'Put in 1 Plate biomass' }).click()
  await expect(locker.getByRole('button', { name: 'Cancel the plan' })).toHaveCount(0)
  await page.evaluate(() => window.server.step(150))
  await expect(locker.getByRole('progressbar', { name: 'Assembly' })).toHaveAttribute('value', '50')
  await page.evaluate(() => window.server.step(400))
  await expect(locker.getByText('Someone stands at the mount.')).toBeVisible()
  await page.evaluate(() => { window.server.mountBlocked = false; window.server.step(1) })
  await locker.getByRole('button', { name: 'Store 1 Banded mineral' }).click()
  await locker.getByRole('button', { name: 'Confirm store' }).click()
  await expect(feedback(page)).toHaveText('Stored in Utility locker.')
  await page.screenshot({ path: info.outputPath('locker-open.png') })
  // Crafting counts it with Scout Storage.
  expect((await page.evaluate(() => window.server.self!.ship!.stock)).mineral).toBe(10)
})

test('a trade shows both offers, takes confirmations back after a change and moves nothing before both confirm', async ({ page }, info) => {
  await open(page, 'trade')
  const dialog = page.getByRole('dialog', { name: 'Trade' }), press = (name: string) => dialog.getByRole('button', { name, exact: true }).click()
  await expect(dialog).toContainText('Nobody is close enough to trade with.')
  await page.evaluate(() => {
    const { server } = window
    server.partners = [{ id: 'run-2', direction: [1.5, 0] }, { id: 'run-3', direction: [0, -1] }]
    server.publish()
  })
  await expect(dialog.getByRole('list', { name: 'Travelers' }).getByRole('listitem')).toHaveText([/Traveler → right/, /Traveler ↑ up/])
  await expect(dialog.getByRole('list', { name: 'Carried items' })).toContainText('Banded mineral×3')
  await page.screenshot({ path: info.outputPath('trade-partners.png') })
  await dialog.getByRole('listitem').filter({ hasText: 'right' }).getByRole('button').click()
  await expect(feedback(page)).toHaveText('You asked for a trade.')
  await expect(dialog).toContainText('You asked the other traveler (→ right).')
  await press('Take the request back')
  await expect(feedback(page)).toHaveText('You took your request back.')
  await expect(dialog).not.toContainText('Your last trade')
  // Now the other one asks.
  await page.evaluate(() => {
    const { server } = window, nothing = { items: {}, confirmed: false, overfull: false }
    server.trading = { trade: { tradeId: 'trade:2', revision: '0', characterId: 'run-3', state: 'invited', own: nothing, other: nothing } }
    server.publish()
  })
  await expect(dialog).toContainText('The other traveler (↑ up) wants to trade with you.')
  await page.screenshot({ path: info.outputPath('trade-invited.png') })
  // Everything can be done with the keyboard.
  await dialog.getByRole('button', { name: 'Accept' }).focus()
  await page.keyboard.press('Enter')
  await expect(feedback(page)).toHaveText('You accepted. Now both of you can offer something.')
  const give = dialog.getByRole('region', { name: 'You give' }), get = dialog.getByRole('region', { name: 'You get' }), confirm = dialog.getByRole('button', { name: 'Confirm these terms' }), agreement = dialog.getByRole('status', { name: 'Agreement' })
  await expect(confirm).toHaveAttribute('aria-disabled', 'true')
  await dialog.getByLabel('Banded mineral quantity').selectOption('2')
  await press('Offer 2 Banded mineral')
  await expect(feedback(page)).toHaveText('You offer 2 more Banded mineral.')
  await press('Offer Basic spacesuit')
  await expect(give).toContainText('Banded mineral × 2')
  await expect(give).toContainText('with Poison module · Tier 1')
  await expect(dialog).toContainText('This is a gift. You get nothing in return.')
  // The offered suit took its button along, but not the focus.
  await expect(dialog).toBeFocused()
  await expect(dialog.getByRole('list', { name: 'Loads after the trade' })).toContainText('Your load2 / 12 slots · 2 / 10 kg')
  await press('Keep Basic spacesuit')
  await expect(give).not.toContainText('Basic spacesuit')
  await page.evaluate(() => { const { server } = window; server.trading = { trade: server.terms(undefined, { items: { biomass: 3 }, gear: [] }) }; server.publish() })
  await expect(get).toContainText('Plate biomass × 3')
  await confirm.click()
  await expect(feedback(page)).toHaveText('You confirmed. The other traveler has to confirm too.')
  await expect(give).toContainText('✓ Confirmed')
  await expect(agreement).toHaveText('The exchange happens when the other traveler confirms these terms too.')
  await page.screenshot({ path: info.outputPath('trade-confirmed.png') })
  expect(await page.evaluate(() => window.server.goods.inventory.items)).toEqual({ mineral: 3, biomass: 2 })

  await dialog.getByRole('button', { name: 'Offer Basic spacesuit' }).scrollIntoViewIfNeeded()
  await expect(give.getByRole('heading')).not.toBeInViewport()
  // The other one changes its offer just before this player confirms what it no longer sees.
  await page.evaluate(() => { const { server } = window; server.trading = { trade: server.terms(undefined, { items: { biomass: 1 }, gear: [] }) }; server.publish() })
  await expect(give).toContainText('Not confirmed')
  // Both offers come back into view.
  await expect(give.getByRole('heading')).toBeInViewport({ ratio: 1 })
  // The old answer goes, because it would contradict what holds now.
  await expect(agreement).toHaveText('Something changed after you confirmed. Check both offers and confirm again.')
  await expect(feedback(page)).toHaveCount(0)
  await page.evaluate(() => {
    const { server } = window
    server.network = 'hold'
    document.querySelectorAll<HTMLElement>('dialog button').forEach(button => { if (button.textContent === 'Confirm these terms') button.click() })
    server.trading = { trade: server.terms(undefined, { items: { biomass: 5 }, gear: [] }) }
    server.release()
    server.network = 'up'
  })
  await expect(feedback(page)).toHaveText(/You did not confirm/)

  // A lost answer is asked again and settles once.
  await page.evaluate(() => {
    const { server } = window, trade = server.trading.trade!
    server.trading = { trade: { ...trade, other: { ...trade.other, confirmed: true } } }
    server.network = 'lose'
    server.publish()
  })
  await expect(dialog).toContainText('Your confirmation completes the exchange.')
  await confirm.click()
  await expect(feedback(page)).toHaveText(/Connection lost/)
  await page.evaluate(() => window.server.reconnect())
  await expect(feedback(page)).toHaveText('The trade is complete. Both of you have what you agreed on.')
  expect(await page.evaluate(() => window.server.goods.inventory.items)).toEqual({ mineral: 1, biomass: 7 })
  const confirmations = await page.evaluate(() => window.server.requests.filter(({ intent }) => intent.kind === 'confirm-trade').map(({ operationId }) => operationId))
  expect(confirmations.at(-1)).toBe(confirmations.at(-2))
})

test('a trade that would be too heavy cannot be confirmed, and one that the other player ends says so', async ({ page }, info) => {
  await page.setViewportSize({ width: 900, height: 600 })
  await open(page, 'trade')
  const dialog = page.getByRole('dialog', { name: 'Trade' }), confirm = dialog.getByRole('button', { name: 'Confirm these terms' })
  await page.evaluate(() => {
    const { server } = window, nothing = { items: {}, confirmed: false, overfull: false }
    server.partners = [{ id: 'run-2', direction: [-1, 1] }]
    server.theirs = { ...server.theirs, items: { mineral: 9 } }
    server.trading = { trade: { tradeId: 'trade:1', revision: '1', characterId: 'run-2', state: 'open', own: nothing, other: nothing } }
    server.trading = { trade: server.terms(undefined, { items: { mineral: 4 }, gear: [] }) }
    server.publish()
  })
  await expect(dialog).toContainText('You could not carry everything after this trade.')
  await expect(confirm).toHaveAttribute('aria-disabled', 'true')
  await expect(dialog.getByRole('list', { name: 'Loads after the trade' })).toContainText('Too full')
  await page.screenshot({ path: info.outputPath('trade-overfull-900x600.png') })
  await page.evaluate(() => { window.server.fatigue = 0; window.server.publish() })
  await expect(dialog.getByRole('button', { name: 'Offer 1 Banded mineral' })).toHaveAttribute('aria-disabled', 'true')
  await page.evaluate(() => {
    const { server } = window
    server.fatigue = 1
    server.trading = { tradeEnd: { tradeId: 'trade:1', outcome: 'ended' } }
    server.publish()
  })
  await expect(dialog).toContainText('Your last trade ended without an exchange. You keep what you offered.')
  expect(await requests(page)).toEqual([])
  // This player confirms first, and the other one completes the exchange.
  await page.evaluate(() => {
    const { server } = window, nothing = { items: {}, confirmed: false, overfull: false }
    server.trading = { trade: { tradeId: 'trade:3', revision: '1', characterId: 'run-2', state: 'open', own: nothing, other: nothing } }
    server.trading = { trade: server.terms({ items: { mineral: 1 }, gear: [] }, undefined) }
    server.publish()
  })
  await confirm.click()
  await expect(feedback(page)).toHaveText(/The other traveler has to confirm too/)
  await page.evaluate(() => { const { server } = window; server.trading = { tradeEnd: { tradeId: 'trade:3', outcome: 'completed' } }; server.publish() })
  await expect(dialog).toContainText('Your last trade is complete.')
  await expect(feedback(page)).toHaveCount(0)
})

test('an open trade survives closing the window and a short outage, and a restart of the server ends it', async ({ page }) => {
  await page.goto(url)
  await page.evaluate(() => {
    const { server } = window, nothing = { items: {}, confirmed: false, overfull: false }
    server.partners = [{ id: 'run-2', direction: [1, 0] }]
    server.trading = { trade: { tradeId: 'trade:1', revision: '1', characterId: 'run-2', state: 'open', own: nothing, other: nothing } }
    server.trading = { trade: server.terms({ items: { mineral: 1 }, gear: [] }, { items: { biomass: 2 }, gear: [] }) }
    server.publish()
  })
  const dialog = page.getByRole('dialog', { name: 'Trade' }), confirm = dialog.getByRole('button', { name: 'Confirm these terms' })
  await page.getByRole('button', { name: 'Open trade' }).click()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  expect(await requests(page)).toEqual([])
  await page.getByRole('button', { name: 'Open trade' }).click()
  await expect(dialog.getByRole('region', { name: 'You get' })).toContainText('Plate biomass × 2')
  await page.evaluate(() => { window.server.disconnect() })
  await expect(feedback(page)).toContainText('Connection lost.')
  for (const name of ['Confirm these terms', 'Stop trading', 'Keep Banded mineral']) await expect(dialog.getByRole('button', { name })).toBeDisabled()
  await page.evaluate(() => window.server.reconnect())
  await expect(confirm).toBeEnabled()
  await page.evaluate(() => { const { server } = window; server.trading = {}; server.publish() })
  await expect(dialog.getByRole('region', { name: 'Travelers in reach' })).toBeVisible()
  await expect(confirm).toHaveCount(0)
  expect(await requests(page)).toEqual([])
})

test('the trade panel fits every desktop size, with both offers side by side and the confirmation always in view', async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  for (const [width, height] of [[960, 600], [1280, 720], [1920, 1080]] as const) for (const scale of ['100', '125']) for (const full of [false, true]) {
    await page.setViewportSize({ width, height })
    await open(page, 'trade')
    await page.evaluate(([scale, full]) => {
      document.querySelector<HTMLElement>('main')!.dataset.uiScale = scale
      const { server } = window, nothing = { items: {}, confirmed: false, overfull: false }
      const gear = (id: string, definitionId: string, location: object, remaining = '1000/1') => ({ id: 'gear:0:' + id, definitionId, remaining, location }) as never
      server.partners = [{ id: 'run-2', direction: [1, 0] }]
      server.theirs = { ...server.theirs, items: { biomass: 1, mineral: 3, 'gathering-tool': 1 }, equipment: { version: 1, generation: 0, instances: [
        gear('theirs', 'suit:basic', { kind: 'inventory' }, '500/1'), gear('mask', 'module:poison:t1', { kind: 'installed', suitId: 'gear:0:theirs', slot: 0 })] } }
      server.trading = { trade: { tradeId: 'trade:1', revision: '1', characterId: 'run-2', state: 'open', own: nothing, other: nothing } }
      const trade = server.terms({ items: { mineral: 2 }, gear: [] }, { items: full ? { mineral: 3 } : { biomass: 1, 'gathering-tool': 1 }, gear: full ? ['gear:0:theirs'] : [] })
      server.trading = { trade: { ...trade, other: { ...trade.other, confirmed: !full } } }
      server.publish()
    }, [scale, full] as const)
    const dialog = page.getByRole('dialog', { name: 'Trade' }), where = `${width} at ${scale}${full ? ', too full' : ''}`
    await expect(dialog.getByRole('region', { name: 'You get' })).toContainText(full ? 'Basic spacesuit' : 'Gathering tool × 1')
    const confirm = dialog.getByRole('button', { name: 'Confirm these terms' })
    await (full ? expect(confirm, where).toBeDisabled() : expect(confirm, where).toBeEnabled())
    const fit = await dialog.evaluate(el => {
      const { x, y, right, bottom } = el.getBoundingClientRect()
      return { inside: x >= 0 && y >= 0 && right <= innerWidth && bottom <= innerHeight, sideways: [el, ...el.querySelectorAll('*')].filter(node => node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).overflowX !== 'visible').length,
        columns: new Set([...el.querySelectorAll('.ui-column')].map(column => column.getBoundingClientRect().x)).size }
    })
    expect(fit, where).toEqual({ inside: true, sideways: 0, columns: width === 960 && scale === '125' ? 1 : 2 })
    await page.screenshot({ path: info.outputPath(`${full ? 'full' : 'terms'}-${width}-${scale}.png`) })
    const last = dialog.getByRole('button', { name: 'Offer Basic spacesuit' })
    await last.focus()
    for (const button of [last, confirm, dialog.getByRole('button', { name: 'Close Trade' })]) await expect(button, where).toBeInViewport({ ratio: 1 })
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    expect(await requests(page)).toEqual([])
  }
})

/** The world with its HUD, over the bright ground or dark space. */
async function world(page: Page, change: (server: SampleServer) => void, { scene = 'ground', scale = 100 } = {}) {
  await page.goto(`${url}?scene=${scene}&scale=${scale}`)
  await page.evaluate(`(${change.toString()})(window.server); window.server.publish()`)
}

const worst = (server: SampleServer) => {
  Object.assign(server, { outcrops: ['mineral', 'biomass'], health: 40, hunger: 0, fatigue: .15, tips: true, gathering: { targetId: 'outcrop-0', progress: .4 },
    surroundings: { climate: { temperatureC: -26, radiation: 1, toxicity: 0 }, exposure: { radiation: 41, poison: 0, harm: ['temperature'] } } })
  server.goods = { ...server.goods, inventory: { ...server.goods.inventory, items: { 'gathering-tool': 1, 'ration:v1': 2, mineral: 3 } } }
}

for (const [width, height] of [[960, 600], [1280, 720], [1920, 1080]] as const) for (const scale of [100, 125]) {
  test(`the HUD keeps its corners apart and in the window at ${width}×${height} and ${scale}%`, async ({ page }, info) => {
    await page.setViewportSize({ width, height })
    await world(page, worst, { scale, scene: scale === 100 ? 'ground' : 'space' })
    const surfaces = page.locator('.online-hud .ui-context:visible')
    const apart = async () => {
      const boxes = (await Promise.all((await surfaces.all()).map(surface => surface.boundingBox()))).map(box => box!)
      expect(boxes.length).toBeGreaterThanOrEqual(5)
      boxes.forEach((a, i) => {
        expect(Math.min(a.x, a.y, width - a.x - a.width, height - a.y - a.height)).toBeGreaterThanOrEqual(0)
        for (const b of boxes.slice(i + 1)) expect(a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height, JSON.stringify([a, b])).toBe(false)
        // The character in the middle stays in view.
        expect(a.x < width / 2 && width / 2 < a.x + a.width && a.y < height / 2 && height / 2 < a.y + a.height).toBe(false)
      })
    }
    await apart()
    const danger = page.getByLabel('Survival condition').getByRole('status').first()
    await expect(danger).toContainText('Low health.')
    expect(await danger.evaluate(element => { const { bottom } = element.getBoundingClientRect(); return bottom <= element.parentElement!.getBoundingClientRect().bottom })).toBe(true)
    await page.getByRole('button', { name: 'Menu', exact: true }).click()
    await apart()
    await expect(page.getByRole('button', { name: 'Leave world' })).toBeInViewport({ ratio: 1 })
    expect(await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.scrollHeight])).toEqual([width, height])
    await page.screenshot({ path: info.outputPath('hud.png') })
  })
}

test('the HUD says what is critical, full or missing, and an open window repeats what is critical', async ({ page }) => {
  await world(page, worst)
  const vitals = page.getByLabel('Survival condition'), load = page.getByRole('complementary', { name: 'Inventory' })
  await expect(vitals).toContainText(/Health · Critical.*Hunger · Critical.*Fatigue · Low/)
  await expect(vitals.getByRole('status').first()).toHaveText('Warning: The temperature is harming you. Get into a Scout. Starving. You lose health until you eat. Low health.')
  await expect(vitals.getByText(/Caution: .*Radiation builds up.*Very tired/)).toBeVisible()
  await expect(load).toContainText(/Gathering toolIn hand/)
  for (const key of ['i', 'm', 'F1']) {
    await page.keyboard.press(key)
    await expect(page.getByRole('dialog').getByRole('status', { name: 'Persistent warnings' })).toHaveText(/Low health/)
    await expect(page.getByRole('dialog')).not.toContainText('Very tired')
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
  }
  await page.evaluate(() => {
    const { server } = window
    server.gathering = undefined
    server.goods = { ...server.goods, inventory: { ...server.goods.inventory, items: { mineral: 3 } } }
    server.publish()
    server.goods = { ...server.goods, inventory: { ...server.goods.inventory, capacityGrams: server.self!.cargo!.grams } }
    server.publish()
  })
  await expect(load).toContainText(/Weight · Full/)
  await expect(load).toContainText(/Gathering toolNone/)
  // Without a tool the reason is told, and nothing is asked.
  await page.keyboard.press('e')
  await expect(page.getByLabel('Nearby interaction')).toContainText('Error: You carry no gathering tool.')
  expect(await requests(page)).toEqual([])
})

test('nearby actions show their real key, and gathering shows its source', async ({ page }) => {
  await world(page, server => { server.outcrops = ['mineral', 'biomass']; server.goods = { ...server.goods, inventory: { ...server.goods.inventory, items: { 'gathering-tool': 1 } } } })
  const nearby = page.getByLabel('Nearby interaction'), actions = nearby.getByRole('listitem')
  await expect(actions).toHaveText(['E Gather Banded mineral', 'Gather Plate biomass'])
  await actions.last().getByRole('button').click()
  await expect.poll(() => requests(page)).toEqual([expect.objectContaining({ action: 'equip-tool' }), expect.objectContaining({ action: 'gather', targetId: 'outcrop-1' })])
  // After a click the keys still belong to the world.
  await page.keyboard.press('e')
  await expect.poll(async () => (await requests(page)).at(-1)).toMatchObject({ action: 'gather', targetId: 'outcrop-0' })
  await page.evaluate(() => { const { server } = window; server.gathering = { targetId: 'outcrop-0', progress: .4 }; server.publish() })
  await expect(page.getByRole('region', { name: 'Gathering' })).toContainText('Gathering Banded mineral')
  await expect(page.getByRole('progressbar', { name: 'Next item' })).toHaveAttribute('aria-valuetext', '40 / 100 %')
  await expect(actions).toHaveCount(1)
  await page.evaluate(() => { const { server } = window; server.gathering = { stopped: 'full' }; server.publish() })
  await expect(page.getByText('You have no room for another item.')).toBeVisible()

  await world(page, server => { server.route = 'failed' })
  await expect(nearby).toContainText('There is no way to walk there.')
  await page.evaluate(() => { const { server } = window; server.route = undefined; server.publish() })
  await expect(nearby).toBeHidden()
  await page.evaluate(() => window.server.disconnect())
  await expect(page.locator('.online-hud')).toHaveCount(0)
})

test('the menu, help, settings and leaving work from the keyboard and give the focus back', async ({ page }, info) => {
  await world(page, server => { server.outcrops = ['mineral'] })
  const button = (name: string) => page.getByRole('button', { name, exact: true }), menu = page.getByRole('group', { name: 'Menu' })
  await button('Menu').focus()
  await page.keyboard.press('Enter')
  await expect(button('Menu')).toHaveAttribute('aria-expanded', 'true')
  await page.keyboard.press('Tab')
  await expect(menu.getByRole('button', { name: 'Help' })).toBeFocused()
  // A key in the menu is no command for the world.
  await page.keyboard.press('i')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  await expect(button('Menu')).toBeFocused()
  for (const [name, title] of [['Help', 'Help'], ['Settings', 'Settings'], ['Leave world', 'Leave the world?']] as const) {
    await page.keyboard.press('Enter')
    await menu.getByRole('button', { name }).press('Enter')
    const dialog = page.getByRole('dialog', { name: title })
    await expect(dialog.getByRole('heading', { name: title, exact: true })).toBeFocused()
    await expect(dialog).toContainText('The world goes on while this is open.')
    await page.screenshot({ path: info.outputPath(`${name.toLowerCase().replace(' ', '-')}.png`) })
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(button('Menu')).toBeFocused()
  }
  await button('Menu').click()
  await page.mouse.click(640, 400)
  await expect(menu).toBeHidden()

  await page.keyboard.press('F1')
  const help = page.getByRole('dialog', { name: 'Help' }), topic = help.getByText(/Leave things in Scout Storage/)
  await expect(topic).toBeHidden()
  await help.getByRole('searchbox', { name: 'Search help' }).fill('carry less')
  await expect(topic).toBeVisible()
  await help.getByRole('searchbox', { name: 'Search help' }).fill('jump drive')
  await expect(help.getByText('No help topics match this search.')).toBeVisible()
})

test('dialogs of the game open without motion when the player asks for less', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await world(page, () => {})
  await page.keyboard.press('F1')
  expect(await page.getByRole('dialog').evaluate(element => getComputedStyle(element).animationName)).toBe('none')
})

const panelTitles = { storage: 'Scout Storage', core: 'Energy Core', fabricator: 'Fabricator', bench: 'Gear Crafting Bench', equipment: 'Equipment', loot: 'Dropped belongings', cockpit: 'Scout cockpit', pod: 'Stasis pod', transfer: 'Stasis transfer', trade: 'Trade', notebook: 'Field notebook', locker: 'Utility locker' }

/** What is wrong with the layout of an open window, whatever it shows. */
const flaws = (dialog: Locator) => dialog.evaluate(el => {
  const found: string[] = [], { x, y, right, bottom } = el.getBoundingClientRect()
  if (x < 0 || y < 0 || right > innerWidth || bottom > innerHeight) found.push('The window is larger than the screen')
  for (const node of [el, ...el.querySelectorAll('*')]) {
    if (node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).overflowX !== 'visible') found.push(`Scrolls sideways: ${node.className}`)
  }
  for (const columns of el.querySelectorAll('.ui-columns')) {
    const tops = new Map<number, number[]>()
    for (const column of columns.children) {
      const frame = column.querySelector('.ui-section')?.getBoundingClientRect(), row = Math.round(column.getBoundingClientRect().top)
      if (frame) tops.set(row, [...tops.get(row) ?? [], Math.round(frame.top)])
    }
    for (const row of tops.values()) if (new Set(row).size > 1) found.push(`Frames side by side start at ${row.join(' and ')}`)
  }
  if ([...el.querySelectorAll('.ui-button--mechanical')].filter(button => button.checkVisibility()).length > 1) found.push('More than one main action')
  const warning = el.querySelector('.ui-warning-summary')?.getBoundingClientRect()
  if (!warning || warning.top < 0 || warning.bottom > innerHeight || !warning.height) found.push('The critical warning is out of sight')
  const next = el.querySelector('.ui-warning-summary')?.nextElementSibling?.getBoundingClientRect()
  if (warning && next && next.top - warning.bottom < 8) found.push('The critical warning touches what follows')
  // Everything that can be used can be scrolled into sight, and nothing covers it there.
  for (const control of el.querySelectorAll('button, input, select, textarea')) {
    if (!control.checkVisibility()) continue
    control.scrollIntoView({ block: 'nearest' })
    const box = control.getBoundingClientRect(), hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
    const whole = box.top >= 0 && box.left >= 0 && box.bottom <= innerHeight && box.right <= innerWidth
    if (!whole || !hit || !(control.contains(hit) || control.closest('label')?.contains(hit))) found.push(`Cannot be reached: ${control.getAttribute('aria-label') ?? control.textContent}`)
  }
  return found
})

for (const [width, height] of [[960, 600], [1280, 720], [1920, 1080]] as const) for (const scale of ['100', '125']) {
  test(`all twelve panels keep to one frame, warning and way out at ${width}×${height} and ${scale}%`, async ({ page }, info) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.setViewportSize({ width, height })
    await page.goto(url)
    await page.evaluate(scale => {
      document.querySelector<HTMLElement>('main')!.dataset.uiScale = scale
      const { server } = window
      server.health = 40
      server.offers = { transferRequest: { proposalId: 'p', expiresAt: '2100-01-01T00:00:00.000Z' } }
      server.publish()
    }, scale)
    for (const [name, title] of Object.entries(panelTitles)) {
      const opener = page.getByRole('button', { name: 'Open ' + name }), dialog = page.getByRole('dialog', { name: title, exact: true })
      await opener.press('Enter')
      await expect(dialog).toBeVisible()
      expect(await dialog.evaluate(el => el.contains(document.activeElement)), name).toBe(true)
      await page.screenshot({ path: info.outputPath(`${name}.png`) })
      expect.soft(await flaws(dialog), name).toEqual([])
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
      await expect(opener).toBeFocused()
    }
    expect(await requests(page)).toEqual([])
  })
}
