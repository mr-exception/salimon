import { expect, test } from '@playwright/test'
import type { Point2 } from '../../core/src/movement/scout-geometry.ts'
import { outOf } from '../../core/src/movement/step.ts'
import { onlineGuide } from '../src/online/guide.ts'
import { spotOf } from '../src/online/world.ts'
import { onlineWorlds } from '../src/online/worlds.ts'
import { RESOURCE_SAVE_KEY } from '../src/resourceCatalog.ts'
import { agrees, canonical, carried, clickGround, distance, free, freshWorld, gather, join, live, localSave, openFromMenu, ownId, server, time, travel, type Player } from './online-world/players.ts'

const [{ planet: homePlanet, station }] = onlineWorlds
const self = (player: Player) => player.view().self!
const dialog = ({ page }: Player, name: string) => page.getByRole('dialog', { name, exact: true })

/** A new character stands 14 m behind its own Scout. */
function home(player: Player) {
  const [x, y] = canonical(player, ownId(player))
  const scout: Point2 = [x, y - 14]
  return (point: Point2): Point2 => [scout[0] + point[0], scout[1] + point[1]]
}

/** Spots that Core's own journey uses to reach the fixtures. */
const spots = { storage: [.7, 4.25], fabricator: [-.6, 3.9], bench: [1.2, -.1], core: [.9, 1.8] } as const satisfies Record<string, Point2>

test.beforeEach(freshWorld)
test.afterEach(async ({ browser }) => { for (const context of browser.contexts()) await context.close() })

test('AC-1 AC-2 a player mines, stores, fuels, crafts and dresses through Core', async ({ browser }, info) => {
  const player = await join(browser, 'Maker', { width: 1280, height: 800 })
  const { page } = player
  const aboard = home(player)
  const use = async (name: string, spot: Point2) => {
    await travel(player, aboard(spot))
    await page.getByRole('button', { name: 'Open ' + name }).click()
    await expect(dialog(player, name)).toBeVisible()
    return dialog(player, name)
  }
  const close = (name: string) => dialog(player, name).getByRole('button', { name: 'Close ' + name }).click()

  await test.step('gather whole items from shared outcrops', async () => {
    await gather(player, 'mineral', 'Banded mineral', 5)
    await gather(player, 'biomass', 'Plate biomass', 1)
    expect(await player.heard()).toEqual(expect.arrayContaining(['step-regolith', 'mine-mineral', 'mine-biomass']))
    expect(await player.heard()).not.toContain('scout-core')
  })

  await test.step('store and take, also after the server was away', async () => {
    const mined = carried(player, 'mineral')
    const storage = await use('Scout Storage', spots.storage)
    const answer = storage.getByLabel('Server feedback')
    await storage.getByRole('button', { name: 'Store 1 Banded mineral' }).click()
    await storage.getByRole('button', { name: 'Confirm store' }).click()
    await expect(answer).toHaveText('Stored in Scout Storage.')
    expect([carried(player, 'mineral'), self(player).storage![0]!.items.mineral]).toEqual([mined - 1, 1])
    await page.screenshot({ path: info.outputPath('storage-1280x800.png') })
    await server(player, false)
    await expect(answer).toHaveText(/Connection lost/)
    await expect(storage.getByRole('button', { name: 'Take 1 Banded mineral' })).toBeDisabled()
    await server(player, true)
    await live(player)
    await storage.getByRole('button', { name: 'Take 1 Banded mineral' }).click()
    await storage.getByRole('button', { name: 'Confirm take' }).click()
    await expect(answer).toHaveText('Moved to your inventory.')
    expect(carried(player, 'mineral')).toBe(mined)
    await close('Scout Storage')
  })

  await test.step('make a ration and eat it', async () => {
    const fabricator = await use('Fabricator', spots.fabricator)
    await fabricator.getByRole('radio', { name: 'Ration' }).check()
    await fabricator.getByRole('button', { name: 'Start fabrication' }).click()
    await expect(fabricator.getByRole('status', { name: 'Machine status' })).toHaveText('Working')
    await page.screenshot({ path: info.outputPath('fabricator-1280x800.png') })
    await expect(fabricator.getByRole('button', { name: 'Claim output' })).toBeEnabled({ timeout: 40_000 })
    await fabricator.getByRole('button', { name: 'Claim output' }).click()
    await expect.poll(() => carried(player, 'ration:v1')).toBe(1)
    await close('Fabricator')
    const { hunger } = self(player).vitals!
    expect(await player.heard()).toEqual(expect.arrayContaining(['step-deck', 'scout-core', 'scout-cockpit', 'scout-ventilation', 'scout-fabricator',
      'ui-deposit', 'ui-complete', 'ui-withdraw']))
    await page.getByRole('button', { name: 'Items', exact: true }).click()
    await page.getByRole('button', { name: 'Eat' }).click()
    await expect(page.getByText('You ate a ration.')).toBeVisible()
    expect(carried(player, 'ration:v1')).toBe(0)
    expect(self(player).vitals!.hunger).toBeGreaterThan(hunger)
  })

  await test.step('fuel the Core and improve the tool', async () => {
    const core = await use('Energy Core', spots.core)
    await core.getByRole('button', { name: 'Load position 1' }).click()
    await expect(core.getByLabel('Server feedback')).toHaveText('Banded mineral loaded.')
    await page.screenshot({ path: info.outputPath('core-1280x800.png') })
    await close('Energy Core')
    const bench = await use('Gear Crafting Bench', spots.bench)
    await bench.getByRole('tab', { name: 'Tool upgrade' }).click()
    await bench.getByRole('button', { name: 'Upgrade gathering tool' }).click()
    await expect.poll(() => self(player).toolUpgrades?.length).toBe(1)
    await page.screenshot({ path: info.outputPath('bench-1280x800.png') })
    await close('Gear Crafting Bench')
  })

  await test.step('change the suit, aboard only', async () => {
    await page.keyboard.press('i')
    const equipment = dialog(player, 'Equipment'), answer = equipment.getByLabel('Server feedback')
    // What the bench taught shows at once, with its cause.
    const stats = equipment.getByRole('region', { name: 'Player stats & active effects' })
    await expect(stats.getByLabel('Health')).toBeVisible()
    await expect(stats.getByRole('list', { name: 'Effects on gathering speed' })).toContainText(/^\+\d+% Gathering tool upgrade · Learned/)
    await equipment.getByRole('button', { name: /^Worn: Basic spacesuit/ }).click()
    await equipment.getByRole('button', { name: 'Take off' }).click()
    await expect(answer).toHaveText(/moved to your inventory/)
    await close('Equipment')
    await travel(player, aboard([0, 8]))
    await page.keyboard.press('i')
    await equipment.getByRole('button', { name: /^Basic spacesuit/ }).click()
    await expect(equipment.getByRole('button', { name: 'Wear suit' })).toHaveAccessibleDescription('Stand inside a Scout to change gear.')
    await close('Equipment')
  })
  // The local expedition of this browser was never touched.
  expect(await page.evaluate(key => localStorage.getItem(key), RESOURCE_SAVE_KEY)).toBe(localSave)
})

test('a player crafts gear and repairs a worn suit at the bench, through an outage and without energy for a while', async ({ browser }, info) => {
  const player = await join(browser, 'Tailor', { width: 1280, height: 720 })
  const { page } = player, aboard = home(player), bench = dialog(player, 'Gear Crafting Bench'), answer = bench.getByLabel('Server feedback')
  const claim = bench.getByRole('button', { name: 'Claim output' }), machine = bench.getByRole('status', { name: 'Machine status' })
  const gear = () => self(player).cargo!.gear ?? [], suit = gear().find(({ definitionId }) => definitionId === 'suit:basic')!
  /** Change the stored world while Core is down. */
  const meanwhile = async (...changes: object[]) => {
    await server(player, false)
    for (const data of changes) expect((await page.request.post('/server/core', { data })).ok()).toBe(true)
    await server(player, true)
    await live(player)
  }
  const free = (freeJ: number) => ({ charge: { shipId: self(player).ship!.id, freeJ } })
  await gather(player, 'mineral', 'Banded mineral', 2)
  const mined = carried(player, 'mineral')
  await meanwhile({ wearGear: { gearId: suit.id, remaining: '700/1' } })
  await travel(player, aboard(spots.bench))
  await page.keyboard.press('i')
  await dialog(player, 'Equipment').getByRole('button', { name: /^Worn: Basic spacesuit/ }).click()
  await dialog(player, 'Equipment').getByRole('button', { name: 'Take off' }).click()
  await expect(dialog(player, 'Equipment').getByLabel('Server feedback')).toHaveText(/moved to your inventory/)
  await dialog(player, 'Equipment').getByRole('button', { name: 'Close Equipment' }).click()
  await page.getByRole('button', { name: 'Open Gear Crafting Bench' }).click()

  await test.step('craft a module, which pauses without energy and goes on after it', async () => {
    await bench.getByRole('radio', { name: 'Radiation module · Tier 1' }).check()
    await bench.getByRole('button', { name: 'Start gear crafting' }).click()
    await expect(answer).toHaveText('Radiation module · Tier 1 started.')
    expect(carried(player, 'mineral')).toBe(mined - 1)
    await meanwhile(free(0))
    await expect(machine).toHaveText('Error: Paused · not enough energy')
    await page.screenshot({ path: info.outputPath('bench-paused-1280x720.png') })
    await expect(claim).toHaveCount(0)
    await meanwhile(free(3e10))
    await expect(claim).toBeEnabled({ timeout: 40_000 })
    await claim.click()
    await expect.poll(() => gear().filter(({ definitionId }) => definitionId === 'module:radiation:t1').length).toBe(1)
  })

  await test.step('repair the suit by a chosen amount', async () => {
    await bench.getByRole('tab', { name: 'Repair' }).click()
    await bench.getByLabel('HP to restore').fill('200')
    await expect(bench).toContainText('restores 200 HP, to 900 / 1000 HP')
    await page.screenshot({ path: info.outputPath('bench-repair-1280x720.png') })
    await bench.getByRole('button', { name: 'Start repair' }).click()
    await expect(answer).toHaveText('Repair started.')
    // The bench holds the suit with the module in it.
    expect(gear().map(({ definitionId }) => definitionId)).toEqual(['module:radiation:t1'])
    expect(carried(player, 'mineral')).toBe(mined - 2)
    await expect(claim).toBeEnabled({ timeout: 40_000 })
    await claim.click()
    await expect(answer).toHaveText('Repaired gear moved to your inventory.')
    expect(gear().find(({ id }) => id === suit.id)).toMatchObject({ remaining: '900/1', location: { kind: 'inventory' } })
  })
})

test('a new player gets tips, completes them by playing and finds them again in the help', async ({ browser }, info) => {
  const player = await join(browser, 'Learner', { width: 1280, height: 800 })
  const { page } = player
  const tip = page.getByRole('complementary', { name: 'First-use guidance' }), help = dialog(player, 'Help')
  const progress = () => page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? 'null'), onlineGuide.key)
  const openHelp = () => page.keyboard.press('F1')
  await expect(tip).toContainText('Movement')
  for (const viewport of [{ width: 900, height: 600 }, { width: 390, height: 780 }, { width: 1280, height: 800 }]) {
    await page.setViewportSize(viewport)
    const { x, y, width, height } = (await tip.boundingBox())!
    expect(Math.min(x, y, viewport.width - x - width, viewport.height - y - height)).toBeGreaterThanOrEqual(0)
    for (const other of ['.online-hud__vitals', '.online-inventory', '.online-hud__actions > footer']) {
      const box = (await page.locator(other).boundingBox())!
      expect(x < box.x + box.width && box.x < x + width && y < box.y + box.height && box.y < y + height, `tip covers ${other} at ${viewport.width}`).toBe(false)
    }
    await page.screenshot({ path: info.outputPath(`tip-${viewport.width}x${viewport.height}.png`) })
  }
  // The ground under the tip stays in reach.
  const start = canonical(player, ownId(player)), covered = (await tip.boundingBox())!
  await page.mouse.click(covered.x + covered.width - 20, covered.y + covered.height - 12, { button: 'right' })
  await expect.poll(() => distance(canonical(player, ownId(player)), start)).toBeGreaterThan(1)
  await page.keyboard.press('Escape')
  // Only a new walk completes the topic again below.
  await expect(async () => {
    const at = canonical(player, ownId(player))
    await page.waitForTimeout(400)
    expect(distance(canonical(player, ownId(player)), at)).toBe(0)
  }).toPass()
  await expect.poll(progress).toEqual({ movement: 'complete' })
  await expect(tip).toHaveCount(0)
  await openHelp()
  await help.getByRole('button', { name: 'Reset first-use guide' }).click()
  await page.keyboard.press('Escape')
  await tip.getByRole('button', { name: 'Dismiss tip' }).click()
  await expect(tip).toHaveCount(0)
  await expect.poll(progress).toEqual({ movement: 'dismissed' })

  // Doing it still completes a dismissed topic. The next tip comes with its subject.
  await gather(player, 'mineral', 'Banded mineral', 1)
  await expect.poll(progress).toMatchObject({ movement: 'complete', gathering: 'complete' })
  await expect(tip).toContainText('Inventory and equipment')
  await page.keyboard.press('i')
  await expect(dialog(player, 'Equipment')).toBeVisible()
  await expect(tip).toHaveCount(0)
  await dialog(player, 'Equipment').getByRole('button', { name: 'Close Equipment' }).click()
  await expect.poll(progress).toMatchObject({ inventory: 'complete' })

  await openHelp()
  await expect(help.getByRole('heading', { name: 'Help', exact: true })).toBeFocused()
  await expect(help.getByText('Gathering · Completed')).toBeVisible()
  await help.getByRole('searchbox', { name: 'Search help' }).fill('log out')
  await expect(help.getByText('Logging out safely')).toBeVisible()
  await expect(help.getByText('Gathering · Completed')).toHaveCount(0)
  // Typing a letter is no command here.
  await expect(help).toBeVisible()
  await page.screenshot({ path: info.outputPath('help-1280x800.png') })
  await help.getByRole('button', { name: 'Reset first-use guide' }).click()
  await expect.poll(progress).toEqual({})
  await page.keyboard.press('Escape')
  await expect(help).toHaveCount(0)
  await expect(tip).toContainText('Movement')

  // The setting hides every tip, also after a reload.
  await openFromMenu(player, 'Settings')
  const settings = dialog(player, 'Settings')
  await expect(tip).toHaveCount(0)
  await settings.getByText('General', { exact: true }).click()
  await settings.getByRole('checkbox', { name: 'Show first-use guidance' }).uncheck()
  await page.reload()
  await page.getByRole('button', { name: 'Enter the world' }).click()
  await live(player)
  await expect(page.getByRole('button', { name: 'Menu', exact: true })).toBeVisible()
  await expect(tip).toHaveCount(0)
  await openFromMenu(player, 'Help')
  await expect(help).toBeVisible()
  // A lost connection closes the help, so its notice can be read.
  await server(player, false)
  await expect(help).toHaveCount(0)
  await server(player, true)
  await live(player)
})

test('AC-1 AC-3 a player builds a locker that everyone sees and nobody walks through', async ({ browser }, info) => {
  const [joiner, visitor] = await Promise.all([join(browser, 'Joiner', { width: 1280, height: 800 }), join(browser, 'Visitor', { width: 900, height: 600 })])
  const { page } = joiner, aboard = home(joiner), mount = aboard([-1.2, -1.5])
  await gather(joiner, 'mineral', 'Banded mineral', 3)
  await gather(joiner, 'biomass', 'Plate biomass', 1)
  await travel(joiner, aboard([0, 4.6]))
  await travel(joiner, mount)
  const id = self(joiner).ship!.id, drawn = ({ page }: Player) => page.locator(`[data-scout="${id}"] [data-locker]`)
  await expect(drawn(joiner)).toHaveCount(0)
  await page.getByRole('button', { name: 'Open Utility locker' }).click()
  const locker = dialog(joiner, 'Utility locker'), answer = locker.getByLabel('Server feedback')
  await locker.getByRole('button', { name: 'Plan the locker' }).click()
  await expect(drawn(joiner)).toHaveAttribute('data-locker', 'planned')
  await page.screenshot({ path: info.outputPath('locker-plan-1280x800.png') })
  await locker.getByRole('button', { name: 'Put in 2 Banded mineral' }).click()
  await expect(answer).toHaveText('Put 2 Banded mineral into the locker.')
  await locker.getByRole('button', { name: 'Put in 1 Plate biomass' }).click()
  await locker.getByRole('button', { name: 'Store 1 Banded mineral' }).click({ timeout: 20_000 })
  await locker.getByRole('button', { name: 'Confirm store' }).click()
  await expect(answer).toHaveText('Stored in Utility locker.')
  await locker.getByRole('button', { name: 'Close Utility locker' }).click()

  // It stands in the way now, and the page never predicts otherwise.
  await page.keyboard.down('a')
  await page.waitForTimeout(800)
  await page.keyboard.up('a')
  await agrees(joiner, ownId(joiner))
  expect(canonical(joiner, ownId(joiner))[0]).toBeCloseTo(aboard([-2.18 + .29 + .46, 0])[0], 2)
  await page.screenshot({ path: info.outputPath('locker-built-1280x800.png') })
  await travel(visitor, aboard([0, 9]))
  await expect(drawn(visitor)).toHaveAttribute('data-locker', 'built')

  await server(joiner, false)
  await server(joiner, true)
  await live(joiner)
  await page.getByRole('button', { name: 'Open Utility locker' }).click()
  await expect(locker.getByRole('button', { name: 'Take 1 Banded mineral' })).toBeEnabled()
})

test('AC-1 AC-2 belongings that one player drops go to another, once', async ({ browser }, info) => {
  const [loser, finder] = await Promise.all([join(browser, 'Loser', { width: 1280, height: 800 }), join(browser, 'Finder', { width: 900, height: 600 })])
  await gather(loser, 'mineral', 'Banded mineral', 2)
  const dropped = carried(loser, 'mineral'), spot = canonical(loser, ownId(loser))
  await openFromMenu(loser, 'Leave world')
  await dialog(loser, 'Leave the world?').getByRole('button', { name: 'Leave world' }).click()
  await expect(loser.page.locator('.online-notice')).toContainText('You left the world')
  // Some places lie near the edge of the starting zone, so step towards its middle.
  await travel(finder, [spot[0] + (spot[0] > 0 ? -1 : 1), spot[1]])
  await finder.page.getByRole('button', { name: 'Search dropped belongings' }).click()
  const loot = dialog(finder, 'Dropped belongings'), answer = loot.getByLabel('Server feedback')
  await expect(loot.getByRole('list', { name: 'Grade and lifetime' })).toHaveText(/Grade\s*Uncommon.*6 d 23 h left/)
  await loot.getByRole('button', { name: `Take ${dropped} Banded mineral` }).click()
  await expect(answer).toHaveText(`You took ${dropped} Banded mineral.`)
  await finder.page.screenshot({ path: info.outputPath('loot-900x600.png') })
  await loot.getByRole('button', { name: 'Take Basic spacesuit' }).click()
  await expect(answer).toHaveText('You took the Basic spacesuit.')
  await loot.getByRole('button', { name: 'Take 1 Gathering tool' }).click()
  await expect(answer).toHaveText('You took 1 Gathering tool.')
  await expect(loot).toContainText('Nothing is left here.')
  expect(carried(finder, 'mineral')).toBe(dropped)
  await loot.getByRole('button', { name: 'Close Dropped belongings' }).click()

  // One of them is put down again on purpose and stays there.
  await finder.page.keyboard.press('i')
  const equipment = dialog(finder, 'Equipment')
  await equipment.getByRole('button', { name: /^Banded mineral ×/ }).click()
  await equipment.getByRole('button', { name: 'Drop 1 Banded mineral' }).click()
  await expect(equipment.getByLabel('Server feedback')).toHaveText('You dropped 1 Banded mineral.')
  await equipment.getByRole('button', { name: 'Close Equipment' }).click()
  await finder.page.getByRole('button', { name: 'Search dropped belongings' }).click()
  await expect(loot).toContainText('Banded mineral × 1')
  await expect(loot.getByRole('list', { name: 'Grade and lifetime' })).toHaveText(/Grade\s*Common.*23 h 5\d min left/)
  expect(carried(finder, 'mineral')).toBe(dropped - 1)

  // The loser comes back in its pod with nothing.
  await loser.page.getByRole('button', { name: 'Enter again' }).click()
  await live(loser)
  expect(self(loser).cargo!.items).toEqual({})
  expect(self(loser).cargo!.gear ?? []).toEqual([])
})

test('AC-1 AC-2 a private notebook and a marker that everyone sees', async ({ browser }, info) => {
  const [surveyor, passer] = await Promise.all([join(browser, 'Surveyor', { width: 1280, height: 800 }), join(browser, 'Passer', { width: 900, height: 600 })])
  const { page } = surveyor, aboard = home(surveyor), kit = 'field-marker-kit:v1'
  const notebook = dialog(surveyor, 'Field notebook'), answer = notebook.getByLabel('Server feedback')
  const secret = 'Private camp ' + Date.now().toString(36)
  const close = () => notebook.getByRole('button', { name: 'Close Field notebook' }).click()

  await test.step('inspect a feature and write a note', async () => {
    await gather(surveyor, 'mineral', 'Banded mineral', 5)
    await page.keyboard.press('m')
    await notebook.getByRole('button', { name: 'Inspect Mineral outcrop' }).first().click()
    await expect(answer).toHaveText('Mineral outcrop recorded.')
    await notebook.getByLabel('Name (optional)').fill(secret)
    await notebook.getByRole('button', { name: 'Mark current location' }).click()
    await expect(answer).toHaveText('Location recorded.')
    await expect(notebook.getByRole('list', { name: 'Notes and observations' }).getByRole('listitem')).toHaveCount(2)
    await notebook.getByRole('tab', { name: 'Regions' }).click()
    await expect(notebook.getByRole('list', { name: 'Visited regions, latest first' }).getByText('Latest')).toBeVisible()
    await expect(notebook.getByText('Carry a field marker kit first.')).toBeVisible()
    await close()
    await expect(page.locator('[data-field-mark]')).toHaveCount(2)
  })

  await test.step('make a kit and put it into the ground', async () => {
    await travel(surveyor, aboard(spots.fabricator))
    await page.getByRole('button', { name: 'Open Fabricator' }).click()
    const fabricator = dialog(surveyor, 'Fabricator')
    await fabricator.getByRole('radio', { name: 'Field marker kit' }).check()
    await fabricator.getByRole('button', { name: 'Start fabrication' }).click()
    await expect(fabricator.getByRole('button', { name: 'Claim output' })).toBeEnabled({ timeout: 40_000 })
    await fabricator.getByRole('button', { name: 'Claim output' }).click()
    await expect.poll(() => carried(surveyor, kit)).toBe(1)
    await fabricator.getByRole('button', { name: 'Close Fabricator' }).click()
    // The other player may stand behind the same Scout.
    await travel(surveyor, ([[3, 12], [-3, 12], [0, 11]] as const).map(([x, y]) => aboard([x, y])).find(place => free(surveyor, place))!)
    await page.keyboard.press('m')
    await notebook.getByRole('button', { name: 'Deploy field marker' }).click()
    await notebook.getByLabel('Marker name').fill(secret)
    await notebook.getByRole('button', { name: 'Confirm deployment' }).click()
    await expect(answer).toHaveText('Field marker deployed.')
    expect(carried(surveyor, kit)).toBe(0)
    await notebook.getByRole('button', { name: 'Guide me' }).click()
    await expect(notebook.getByRole('button', { name: 'Stop guidance' })).toBeVisible()
    await page.screenshot({ path: info.outputPath('notebook-1280x800.png') })
    await close()
  })

  const spot = canonical(surveyor, ownId(surveyor)), marker = page.locator('[data-field-marker]')
  await test.step('find the way back, also after an outage', async () => {
    // Where the first player lands decides which side of the marker is free.
    const [away, arrow] = ([[[0, 6], '↑ up'], [[6, 0], '← left'], [[-6, 0], '→ right'], [[0, -6], '↓ down']] as const)
      .find(([[x, y]]) => free(surveyor, [spot[0] + x, spot[1] + y]))!
    await travel(surveyor, [spot[0] + away[0], spot[1] + away[1]])
    await expect(page.getByRole('complementary', { name: 'Marker guidance' })).toContainText(`${secret}: ${arrow} · 6 m`)
    await expect(marker.locator('title')).toHaveText(secret)
    await page.screenshot({ path: info.outputPath('guidance-1280x800.png') })
    await server(surveyor, false)
    await server(surveyor, true)
    await live(surveyor)
    await expect(page.getByRole('complementary', { name: 'Marker guidance' })).toContainText('6 m')
    await expect(marker).toHaveCount(1)
  })

  await test.step('another player sees the marker and nothing else', async () => {
    await live(passer)
    await travel(passer, ([[2, 0], [-2, 0], [0, 2], [0, -2]] as const).map(([x, y]): Point2 => [spot[0] + x, spot[1] + y]).find(place => free(passer, place))!)
    await expect(passer.page.locator('[data-field-marker] title')).toHaveText('Field marker')
    await expect(passer.page.locator('[data-field-mark]')).toHaveCount(0)
    await passer.page.keyboard.press('m')
    const theirs = dialog(passer, 'Field notebook')
    await expect(theirs.getByText('Nothing recorded yet.')).toBeVisible()
    await theirs.getByRole('tab', { name: 'Markers' }).click()
    await expect(theirs.getByText('You have not deployed a marker.')).toBeVisible()
    await passer.page.screenshot({ path: info.outputPath('passer-900x600.png') })
    expect(JSON.stringify(passer.results) + await passer.page.content()).not.toContain(secret)
  })
})

/** The Scout of this player, for walks to its fixtures on any ground. */
const ownScout = (player: Player) => player.view().scouts.get(self(player).ship!.id)!
/** Time passes while Core is down. */
async function outage(player: Player, seconds: number) {
  const { tick } = player.view()
  await server(player, false)
  await time(player, { skipS: seconds })
  await server(player, true)
  // The page can take a moment to notice that its connection is gone.
  await expect.poll(() => player.view().self && player.view().tick - tick).toBeGreaterThanOrEqual(seconds * 60)
  await live(player)
}
/** The Scout lands within a few minutes, after everything else passed while Core was down. */
async function touchDown(player: Player) {
  const { seconds } = player.results.filter(({ kind }) => kind === 'flight-started').at(-1)!
  await outage(player, Math.floor(seconds as number) - 30)
  for (let waited = 0; ownScout(player).flight && waited < 300; waited += 10) await time(player, { advanceS: 10 })
  await expect.poll(() => ownScout(player).flight).toBe(undefined)
}

test('AC-1 AC-2 a pilot flies to orbit and lands again, through outages', async ({ browser }, info) => {
  const player = await join(browser, 'Pilot', { width: 1280, height: 800 })
  const { page } = player, aboard = home(player)
  const cockpit = dialog(player, 'Scout cockpit'), answer = cockpit.getByLabel('Server feedback')
  const camera = cockpit.getByRole('region', { name: 'World camera' })
  const flight = () => player.view().scouts.get(id)!.flight?.status
  await travel(player, aboard([0, 4.6]))
  const { id, at: site } = [...player.view().scouts.values()].find(({ id }) => id === self(player).ship?.id)!
  await page.getByRole('button', { name: 'Close door' }).click()
  await expect.poll(player.heard).toContain('scout-door-lock')
  // A leg of 8 m would end outside, behind the closed door.
  await travel(player, aboard(spots.bench))
  await travel(player, aboard([.9, -3.6]))
  await page.getByRole('button', { name: 'Open Scout cockpit' }).click()
  await cockpit.getByRole('button', { name: 'Take the pilot chair' }).click()
  // The view outside comes with the chair.
  await expect(camera).toHaveAttribute('data-physical', /planet/)
  await cockpit.getByRole('button', { name: 'Plan takeoff' }).click()
  await expect(answer).toHaveText('The takeoff is planned. Nothing has started yet.')
  await page.screenshot({ path: info.outputPath('takeoff-plan-1280x800.png') })
  await cockpit.getByRole('button', { name: 'Start takeoff' }).click()
  await expect(answer).toHaveText(/The takeoff has started/)
  await time(player, { advanceS: 30 })
  await expect(cockpit).toContainText('Taking off into orbit')
  await page.screenshot({ path: info.outputPath('cockpit-takeoff-1280x800.png') })
  await cockpit.getByRole('button', { name: 'Leave the pilot chair' }).click()
  await expect(cockpit).toHaveCount(0)
  const posture = () => player.view().characters.get(ownId(player))!.posture
  await expect.poll(posture).toBe('standing')
  await expect.poll(player.heard).toEqual(expect.arrayContaining(['flight-start', 'flight-drive']))
  await expect(page.locator('.flight-status')).toContainText('Taking off into orbit')
  await expect(page.locator('main')).toHaveAttribute('data-surface-bound', 'false')
  await page.screenshot({ path: info.outputPath('takeoff-1280x800.png') })

  // The Scout flies on while Core is down. Its pilot returns standing, so the view does not open again by itself.
  await page.keyboard.press('e')
  await cockpit.getByRole('button', { name: 'Take the pilot chair' }).click()
  await expect(camera).toBeVisible()
  await outage(player, 900)
  await expect(page.locator('.flight-status').first()).toContainText('In orbit')
  await expect.poll(posture).toBe('standing')
  await expect(cockpit).toHaveCount(0)
  await page.keyboard.press('e')
  await cockpit.getByRole('button', { name: 'Take the pilot chair' }).click()
  await expect(camera).toHaveAttribute('data-trajectories', 'scout')
  await page.screenshot({ path: info.outputPath('cockpit-orbit-1280x800.png') })
  await cockpit.getByRole('button', { name: 'Plan landing' }).click()
  await expect(cockpit.getByRole('region', { name: 'Planned landing' })).toContainText('Touchdown speed')
  await cockpit.getByRole('button', { name: 'Start landing' }).click()
  await expect(answer).toHaveText(/The landing has started/)
  await cockpit.getByRole('button', { name: 'Stop the flight program' }).click()
  await expect.poll(flight).toBe('orbit')
  await cockpit.getByRole('button', { name: 'Plan landing' }).click()
  await cockpit.getByRole('button', { name: 'Start landing' }).click()
  await expect(answer).toHaveText(/The landing has started/)
  await touchDown(player)
  expect(player.view().scouts.get(id)!.at).toEqual(site)
  await expect(page.locator('.flight-status')).toHaveCount(0)
  await expect.poll(player.heard).toEqual(expect.arrayContaining(['flight-landing', 'flight-touchdown']))
})

test('AC-1 AC-2 a pilot lands on another site and walks there', async ({ browser }, info) => {
  // Without a graphics card, each step beside the drawn globe can take several seconds.
  test.setTimeout(300_000)
  const player = await join(browser, 'Settler', { width: 1280, height: 800 })
  // Someone else's Scout stands in the starting area.
  const neighbour = await join(browser, 'Neighbour', { width: 900, height: 600 })
  await neighbour.page.context().close()
  const { page } = player, cockpit = dialog(player, 'Scout cockpit'), answer = cockpit.getByLabel('Server feedback')
  const inside = (point: Point2): Point2 => { const [x, y] = ownScout(player).at!; return [x + point[0], y + point[1]] }
  const board = async () => {
    await travel(player, inside([0, 4.6]))
    await page.getByRole('button', { name: 'Close door' }).click()
    await travel(player, inside([.9, -3.6]))
    await page.getByRole('button', { name: 'Open Scout cockpit' }).click()
    await cockpit.getByRole('button', { name: 'Take the pilot chair' }).click()
  }
  await expect.poll(() => self(player).ship).toBeUndefined()
  const scoutId = [...player.view().scouts.values()].map(({ id, at }) => ({ id, away: distance(at!, home(player)([0, 0])) })).sort((a, b) => a.away - b.away)[0]!.id
  const start = player.view().scouts.get(scoutId)!.at!
  await travel(player, [start[0], start[1] + 4.6])
  await board()
  // The scanner finds the planet, the star and the other Scout. From far away nobody can tell what stands there.
  const inView = cockpit.getByRole('region', { name: 'In view' })
  for (const name of ['Planet', 'Star', /^Landed Scout/]) await expect(inView.getByRole('button', { name }).first()).toBeVisible()
  // The chart holds what was measured, and nothing of other Scouts. A saved route moves nothing.
  await inView.getByRole('button', { name: 'Navigation chart' }).click()
  const known = inView.getByRole('list', { name: 'Known planets and stars' })
  await expect(known.getByRole('button')).toHaveText(['Planet', 'Star'])
  await expect(known).toContainText('Measured by the latest pulse')
  await expect(inView.getByRole('button', { name: /^Landed Scout/ })).toHaveCount(0)
  await inView.getByRole('combobox', { name: 'To', exact: true }).selectOption({ label: 'Star' })
  await inView.getByLabel('Name (optional)').fill('Toward the light')
  await inView.getByRole('button', { name: 'Save route' }).click()
  await expect(answer).toHaveText('Route saved. Your Scout does not fly it.')
  await expect(inView.getByRole('button', { name: 'Toward the light' })).toHaveAttribute('aria-pressed', 'true')
  expect(ownScout(player).flight).toBeUndefined()
  await page.screenshot({ path: info.outputPath('chart-1280x800.png') })
  await inView.getByRole('button', { name: 'Live scanner' }).click()
  await cockpit.getByRole('button', { name: 'Plan takeoff' }).click()
  await cockpit.getByRole('button', { name: 'Start takeoff' }).click()
  await expect(answer).toHaveText(/The takeoff has started/)
  await outage(player, 900)
  await expect.poll(() => ownScout(player).flight?.status).toBe('orbit')
  await page.keyboard.press('e')
  await cockpit.getByRole('button', { name: 'Take the pilot chair' }).click()
  // The route is still there after a restart of Core.
  await inView.getByRole('button', { name: 'Navigation chart' }).click()
  await expect(inView.getByRole('list', { name: 'Saved routes' })).toContainText('Toward the lightYour Scout to Star')
  await inView.getByRole('button', { name: 'Live scanner' }).click()

  // 220 m from the starting area is too close. The refusal costs nothing.
  await cockpit.getByRole('button', { name: 'Another place' }).click()
  await cockpit.getByLabel('Latitude °').fill('0.0046')
  await cockpit.getByLabel('Longitude °').fill('0')
  await cockpit.getByRole('button', { name: 'Plan landing' }).click()
  await expect(answer).toHaveText(/within 600 m of the starting area/)
  await cockpit.getByLabel('Latitude °').fill('30')
  await cockpit.getByLabel('Longitude °').fill('60')
  await cockpit.getByRole('button', { name: 'Plan landing' }).click()
  await expect(cockpit.getByRole('region', { name: 'Planned landing' })).toContainText('Touchdown speed')
  await expect(cockpit.getByRole('img', { name: 'Selected site marker' }).or(cockpit.locator('canvas')).first()).toBeVisible()
  await page.screenshot({ path: info.outputPath('landing-plan-1280x800.png') })
  await cockpit.getByRole('button', { name: 'Start landing' }).click()
  await expect(answer).toHaveText(/The landing has started/)
  await touchDown(player)

  // The Scout stands on the chosen place, and the ground there is as good for walking as at home.
  const { positionM } = ownScout(player), { chart } = player.view(), length = Math.hypot(...positionM)
  expect(Math.asin(positionM[2] / length) * 180 / Math.PI).toBeCloseTo(30, 3)
  expect(Math.atan2(positionM[0], positionM[1]) * 180 / Math.PI).toBeCloseTo(60, 3)
  expect(chart.id).not.toBe('')
  // The other Scout is more than 1,000 km away now. The outage freed the chair.
  await page.keyboard.press('e')
  await cockpit.getByRole('button', { name: 'Take the pilot chair' }).click()
  await expect(inView.getByRole('button', { name: /^Unknown object/ }).first()).toBeVisible()
  await expect(inView.getByRole('button', { name: /^Landed Scout/ })).toHaveCount(0)
  await cockpit.getByRole('button', { name: 'Leave the pilot chair' }).click()
  await expect.poll(() => player.view().characters.get(ownId(player))!.posture).toBe('standing')
  await travel(player, inside([0, 4.6]))
  await page.getByRole('button', { name: 'Open door' }).click()
  await travel(player, inside([0, 14]))
  await agrees(player, ownId(player))
  await expect(page.getByText('Outside: -1°C · Radiation 1 HP/s')).toBeVisible()
  await page.screenshot({ path: info.outputPath('other-site-1280x800.png') })
  // A note is drawn where it was written.
  await page.keyboard.press('m')
  const notebook = dialog(player, 'Field notebook')
  await notebook.getByRole('button', { name: 'Mark current location' }).click()
  await expect(notebook.getByLabel('Server feedback')).toHaveText('Location recorded.')
  await notebook.getByRole('button', { name: 'Close Field notebook' }).click()
  const [x, y] = canonical(player, ownId(player)), drawn = page.locator('[data-field-mark]')
  await expect(drawn).toHaveCount(1)
  const [left, top] = (await drawn.getAttribute('transform'))!.match(/-?[\d.]+(?:e-?\d+)?/g)!.map(Number)
  expect(distance([left!, top!], [x, y])).toBeLessThan(.05)
  // Held keys go where the picture shows, too.
  const before = canonical(player, ownId(player))
  await page.locator('.top-down-scene').focus()
  await page.keyboard.down('d')
  await expect.poll(() => canonical(player, ownId(player))[0] - before[0]).toBeGreaterThan(2)
  await page.keyboard.up('d')
  await agrees(player, ownId(player))
  expect(Math.abs(canonical(player, ownId(player))[1] - before[1])).toBeLessThan(.05)
})

/** Close the door of the own landed Scout and sit down at its controls. */
async function takeControls(player: Player) {
  const { page } = player, aboard = home(player)
  await travel(player, aboard([0, 4.6]))
  await page.getByRole('button', { name: 'Close door' }).click()
  await travel(player, aboard([.9, -3.6]))
  await page.getByRole('button', { name: 'Open Scout cockpit' }).click()
  await dialog(player, 'Scout cockpit').getByRole('button', { name: 'Take the pilot chair' }).click()
}
async function takeOff(player: Player) {
  const cockpit = dialog(player, 'Scout cockpit')
  await cockpit.getByRole('button', { name: 'Plan takeoff' }).click()
  await cockpit.getByRole('button', { name: 'Start takeoff' }).click()
  await expect(cockpit.getByLabel('Server feedback')).toHaveText(/The takeoff has started/)
}

/** Walk aboard ships in flight, to a spot in the space that the page draws. */
async function stepTo(player: Player, goal: Point2) {
  const place = () => {
    const view = player.view()
    return spotOf(view.characters.get(ownId(player))!.place, view)!.point
  }
  await clickGround(player, goal)
  await expect.poll(() => distance(place(), goal)).toBeLessThan(.12)
}

test('AC-2 a pilot meets another Scout in orbit, docks with it and walks across', async ({ browser }, info) => {
  const [host, visitor] = await Promise.all([join(browser, 'Host', { width: 900, height: 700 }), join(browser, 'Visitor', { width: 1280, height: 800 })])
  const { page } = visitor, cockpit = dialog(visitor, 'Scout cockpit'), answer = cockpit.getByLabel('Server feedback')
  await Promise.all([takeControls(host), takeControls(visitor)])
  await takeOff(host)
  await time(host, { advanceS: 120 })
  await takeOff(visitor)
  await outage(visitor, 900)
  await expect.poll(() => ownScout(visitor).flight?.status).toBe('orbit')
  await page.keyboard.press('e')
  await cockpit.getByRole('button', { name: 'Take the pilot chair' }).click()
  await cockpit.getByRole('button', { name: 'Meet a ship or the station' }).click()
  await cockpit.getByRole('group', { name: 'Where to' }).getByRole('button', { name: /^Flying Scout/ }).click()
  await cockpit.getByRole('button', { name: 'Plan meeting' }).click()
  await expect(cockpit.getByRole('region', { name: 'Planned meeting' })).toBeVisible()
  await cockpit.getByRole('button', { name: 'Start meeting' }).click()
  await expect(answer).toHaveText(/The meeting has started/)
  const { seconds } = visitor.results.filter(({ kind }) => kind === 'flight-started').at(-1) as unknown as { seconds: number }
  await outage(visitor, Math.ceil(seconds))
  await time(visitor, { advanceS: 30 })
  await expect.poll(() => ownScout(visitor).flight?.status).toBe('holding')
  const [mine, other] = [ownScout(visitor), [...visitor.view().scouts.values()].find(({ id }) => id !== ownScout(visitor).id)!]
  expect(Math.abs(Math.hypot(...mine.positionM.map((value, axis) => value - other.positionM[axis]!)) - 50)).toBeLessThan(1)
  // The other owner allows docking first. Only one of the pages looks outside at a time, because both draw without a graphics card.
  const hostCockpit = dialog(host, 'Scout cockpit'), hostSits = async () => {
    await host.page.keyboard.press('e')
    await hostCockpit.getByRole('button', { name: 'Take the pilot chair' }).click()
  }
  await hostSits()
  await hostCockpit.getByRole('button', { name: 'Allow docking' }).click()
  await expect(hostCockpit).toContainText('Other Scouts may dock with yours.')
  await hostCockpit.getByRole('button', { name: 'Leave the pilot chair' }).click()
  await page.keyboard.press('e')
  await cockpit.getByRole('button', { name: 'Take the pilot chair' }).click()
  await expect(cockpit).toContainText('Waiting 50 m behind another Scout')
  await cockpit.getByRole('button', { name: 'Scout beside you' }).click()
  await cockpit.getByRole('button', { name: 'Focus selection' }).click()
  await page.screenshot({ path: info.outputPath('beside-another-scout-1280x800.png') })

  await cockpit.getByRole('button', { name: 'Plan docking' }).click()
  await cockpit.getByRole('button', { name: 'Start docking' }).click()
  await expect(answer).toHaveText(/The docking has started/)
  for (let waited = 0; ownScout(visitor).flight?.status !== 'docked' && waited < 600; waited += 60) await time(visitor, { advanceS: 60 })
  await expect.poll(() => ownScout(visitor).flight?.dockedTo).toBe(other.id)
  await expect(cockpit).toContainText('Docked with another Scout')
  await page.screenshot({ path: info.outputPath('docked-cockpit-1280x800.png') })

  // Both Scouts are one picture now. The visitor opens both doors, walks across and comes back.
  await cockpit.getByRole('button', { name: 'Leave the pilot chair' }).click()
  await expect(page.locator('[data-scout]')).toHaveCount(2)
  const aboard = (id: string) => (point: Point2) => outOf(visitor.view().scouts.get(id)!, point)
  await expect.poll(() => visitor.view().characters.get(ownId(visitor))!.posture).toBe('standing')
  // The help covers the bottom of the picture.
  for (const y of [1, 4.8]) await stepTo(visitor, aboard(mine.id)([0, y]))
  await page.getByRole('button', { name: 'Open door', exact: true }).click()
  await page.getByRole('button', { name: 'Open the other door' }).click()
  await expect(page.getByRole('button', { name: 'Close the other door' })).toBeVisible()
  await page.screenshot({ path: info.outputPath('docked-doors-1280x800.png') })
  await stepTo(visitor, aboard(other.id)([0, 1]))
  expect(visitor.view().characters.get(ownId(visitor))!.place.shipId).toBe(other.id)
  await expect.poll(() => host.view().characters.get(ownId(visitor))!.place.shipId).toBe(other.id)
  await expect(host.page.locator(`[data-character="${ownId(visitor)}"]`)).toHaveCount(1)
  await page.screenshot({ path: info.outputPath('aboard-another-scout-1280x800.png') })
  await stepTo(visitor, aboard(mine.id)([0, 4.8]))
  await page.getByRole('button', { name: 'Close the other door' }).click()
  await page.getByRole('button', { name: 'Close door', exact: true }).click()

  // Either owner can part the ships again.
  await hostSits()
  await hostCockpit.getByRole('button', { name: 'Plan undocking' }).click()
  await hostCockpit.getByRole('button', { name: 'Start undocking' }).click()
  await expect(hostCockpit.getByLabel('Server feedback')).toHaveText(/The undocking has started/)
  for (let waited = 0; ownScout(host).flight?.status !== 'holding' && waited < 600; waited += 60) await time(host, { advanceS: 60 })
  await expect.poll(() => ownScout(host).flight?.status).toBe('holding')
  await expect(page.locator('[data-scout]')).toHaveCount(1)
})

test('AC-1 AC-2 a pilot flies freely, lets the queue fly on alone, and lands, while another player only watches', async ({ browser }, info) => {
  // Each step beside the drawn globe can take several seconds without a graphics card.
  test.setTimeout(300_000)
  const [watcher, pilot] = await Promise.all([join(browser, 'Watcher', { width: 900, height: 700 }), join(browser, 'Pilot', { width: 1280, height: 800 })])
  const { page } = pilot, cockpit = dialog(pilot, 'Scout cockpit'), answer = cockpit.getByLabel('Server feedback'), button = (name: string) => cockpit.getByRole('button', { name, exact: true })
  const free = cockpit.getByRole('region', { name: 'Free flight' }), plan = cockpit.getByRole('region', { name: 'Planned program' }), queue = cockpit.getByRole('region', { name: 'Flight queue' })
  const camera = cockpit.getByRole('region', { name: 'World camera' }), flight = () => ownScout(pilot).flight!, autopilot = (player = pilot) => self(player).ship!.autopilot
  const sits = async (player: Player) => {
    await player.page.getByRole('button', { name: 'Open Scout cockpit' }).click()
    await dialog(player, 'Scout cockpit').getByRole('button', { name: 'Take the pilot chair' }).click()
  }
  const begin = async () => {
    await button('Plan the program').click()
    await expect(answer).toHaveText('The program is planned. Nothing has started yet.')
    await button('Start it now').click()
    await expect(answer).toHaveText('The program has started.')
  }
  const enqueue = async () => {
    await button('Plan the program').click()
    await expect(answer).toHaveText('The program is planned. Nothing has started yet.')
    await button('Put it in the queue').click()
    await expect(answer).toHaveText('The program waits in the queue.')
  }
  await Promise.all([takeControls(watcher), takeControls(pilot)])
  await takeOff(watcher)
  await time(watcher, { advanceS: 120 })
  await takeOff(pilot)
  await outage(pilot, 900)
  await expect.poll(() => flight().status).toBe('orbit')

  await test.step('turn and see the way that Core foresees', async () => {
    await sits(pilot)
    await button('Fly freely').click()
    await expect(free).toContainText(/Velocity nowAhead −?[\d.]+ m\/s/)
    await free.getByRole('button', { name: 'Ahead', exact: true }).click()
    await begin()
    await time(pilot, { advanceS: 60 })
    await expect(queue).toContainText('Done · Turn the bow: Ahead')
    await button('Burn').click()
    await button('Plan the program').click()
    await expect(plan).toContainText('Burn ahead at 10 % for 20 s')
    await expect(camera).toHaveAttribute('data-trajectories', 'scout,plan,after')
    // The foreseen way begins where the Scout is, and its lap ends far above the ground.
    const { path, lap, startTick } = pilot.results.filter(({ kind }) => kind === 'free-forecast').at(-1) as unknown as { path: number[][]; lap: number[][]; startTick: string }
    const awayS = Math.abs(pilot.view().tick - Number(startTick)) / 60
    expect(Math.hypot(...path[0]!.slice(1).map((value, axis) => value - flight().positionM[axis]!))).toBeLessThan(flight().speedMps * (awayS + 1))
    for (const [, x, y, z] of [...path, ...lap]) expect(Math.hypot(x!, y!, z!)).toBeGreaterThan(homePlanet.radiusM + 50_000)
    await page.screenshot({ path: info.outputPath('free-plan-1280x800.png') })
    await button('Start it now').click()
    await expect(answer).toHaveText('The program has started.')
  })

  const speed = () => Math.hypot(...watcher.view().contacts.find(({ as, velocity }) => as === 'ship' && velocity)?.velocity ?? [0])
  await test.step('the queue flies on while the page is closed, and the other player sees the motion', async () => {
    const before = flight().speedMps
    await button('Coast').click()
    await free.getByLabel('Minutes').fill('0.5')
    await button('After the queue').click()
    await enqueue()
    await button('Return to orbit').click()
    await enqueue()
    await expect(queue.getByRole('list', { name: 'Queued programs' }).getByRole('listitem')).toHaveCount(2)
    await page.goto('about:blank')
    await sits(watcher)
    await time(watcher, { advanceS: 30 })
    await expect.poll(speed).toBeGreaterThan(before + 10)
    // The small window of this player shows one side of the cockpit at a time.
    await dialog(watcher, 'Scout cockpit').getByRole('tab', { name: 'In view' }).click()
    await expect(dialog(watcher, 'Scout cockpit').getByRole('tabpanel', { name: 'In view' }).getByRole('button', { name: /^Flying Scout/ })).toBeVisible()
    // More than a minute away, the pilot falls asleep in the pod. The Scout flies on.
    await time(watcher, { advanceS: 45 })
    // The other player has only the own Scout to fly.
    expect([autopilot(watcher), ownScout(watcher).flight!.status]).toEqual([undefined, 'orbit'])
    await dialog(watcher, 'Scout cockpit').getByRole('button', { name: 'Leave the pilot chair' }).click()
    await page.goto('/')
    await page.getByRole('button', { name: 'Enter the world' }).click()
    await live(pilot)
    await expect.poll(() => autopilot()!.outcomes.map(({ program, why }) => program.kind + ' ' + why)).toEqual(['orient done', 'burn done', 'coast done'])
    expect(flight().status).toBe('capture')
    await expect(page.locator('.flight-status')).toContainText('Returning to the default orbit')
    await expect(page.locator('.top-down-scene')).toHaveAttribute('data-render-ready', 'true')
    expect(pilot.view().characters.get(ownId(pilot))!.posture).toBe('in-pod')
    for (const [x, y] of [[0, 1], [.9, -3.6]] as const) await stepTo(pilot, outOf(ownScout(pilot), [x, y]))
  })

  await test.step('it returns to the default orbit through an outage', async () => {
    await sits(pilot)
    await expect(queue).toContainText('Now: Return to the default orbit')
    await page.screenshot({ path: info.outputPath('free-capture-1280x800.png') })
    await outage(pilot, 6000)
    await expect.poll(() => flight().status).toBe('orbit')
    expect(autopilot()!.outcomes.at(-1)).toMatchObject({ program: { kind: 'capture' }, why: 'done' })
    expect(Math.abs(flight().altitudeM - 100_000)).toBeLessThan(2000)
  })

  await test.step('a target that flies off holds the queue', async () => {
    await sits(pilot)
    await button('Fly freely').click()
    await button('Turn').click()
    await button('Ship or station').click()
    await free.getByRole('group', { name: 'Target' }).getByRole('button', { name: /^Flying Scout/ }).click()
    await button('At a time').click()
    await free.getByLabel('Minutes from now').fill('2')
    await button('Plan the program').click()
    await button('Put it in the queue').click()
    await expect(queue).toContainText(/Turn the bow: Towards it, seen from Flying Scout \w+ · not before/)
    await sits(watcher)
    const theirs = dialog(watcher, 'Scout cockpit')
    await theirs.getByRole('button', { name: 'Plan landing' }).click()
    await theirs.getByRole('button', { name: 'Start landing' }).click()
    await expect(theirs.getByLabel('Server feedback')).toHaveText(/The landing has started/)
    await watcher.page.context().close()
    await time(pilot, { advanceS: 125 })
    await expect(queue).toContainText('The queue waits for you. The scanner does not show this target now, or the target flies on a program of its own.')
    await queue.scrollIntoViewIfNeeded()
    await page.screenshot({ path: info.outputPath('free-held-1280x800.png') })
    await queue.getByRole('button', { name: /^Remove/ }).click()
    await expect(queue).toContainText('Nothing is queued.')
  })

  await test.step('the pilot stops a program, and learns that the energy would not last', async () => {
    await button('Coast').click()
    await button('Now').click()
    await begin()
    await button('Stop the flight program').click()
    await expect(answer).toHaveText('The program was stopped. The Scout keeps its motion.')
    await expect(queue).toContainText('Stopped by you · Coast for')
    const charge = async (freeJ: number) => {
      await server(pilot, false)
      expect((await page.request.post('/server/core', { data: { charge: { shipId: self(pilot).ship!.id, freeJ } } })).ok()).toBe(true)
      await server(pilot, true)
      await live(pilot)
      await expect.poll(() => pilot.view().characters.get(ownId(pilot))!.posture).toBe('standing')
      await sits(pilot)
    }
    await charge(1e6)
    await button('Fly freely').click()
    await button('Burn').click()
    await button('Plan the program').click()
    await expect(answer).toHaveText(/The energy or the thrusters do not last for this program and the way back/)
    await expect(plan).toHaveCount(0)
    await charge(3e10)
  })

  await button('Land').click()
  await button('Plan landing').click()
  await button('Start landing').click()
  await expect(answer).toHaveText(/The landing has started/)
  await touchDown(pilot)
})

test('AC-1 a pilot finds the wreck in orbit, docks with it, takes what lies there and leaves', async ({ browser }, info) => {
  const pilot = await join(browser, 'Salvager', { width: 1280, height: 800 })
  const { page } = pilot, cockpit = dialog(pilot, 'Scout cockpit'), answer = cockpit.getByLabel('Server feedback')
  const sit = async () => {
    await page.keyboard.press('e')
    await cockpit.getByRole('button', { name: 'Take the pilot chair' }).click()
  }
  const fly = async (name: string) => {
    await cockpit.getByRole('button', { name: 'Plan ' + name }).click()
    await cockpit.getByRole('button', { name: 'Start ' + name }).click()
    await expect(answer).toHaveText(new RegExp(`The ${name} has started`))
    return Math.ceil((pilot.results.filter(({ kind }) => kind === 'flight-started').at(-1) as unknown as { seconds: number }).seconds)
  }
  await takeControls(pilot)
  await takeOff(pilot)
  await outage(pilot, 900)
  await expect.poll(() => ownScout(pilot).flight?.status).toBe('orbit')
  await sit()
  await cockpit.getByRole('button', { name: 'Meet a ship or the station' }).click()
  await cockpit.getByRole('group', { name: 'Where to' }).getByRole('button', { name: /^Wreck in orbit/ }).click()
  await outage(pilot, await fly('meeting'))
  await time(pilot, { advanceS: 60 })
  await expect.poll(() => ownScout(pilot).flight?.status).toBe('holding')
  const wreck = () => [...pilot.view().scouts.values()].find(({ wreck }) => wreck)!
  expect(wreck().flight!.spin).toBeDefined()
  await sit()
  await expect(cockpit).toContainText('Waiting 50 m behind a wreck')
  await expect(cockpit).toContainText(/The wreck turns [\d.]+° each second/)
  await cockpit.getByRole('button', { name: 'Wreck beside you' }).click()
  await cockpit.getByRole('button', { name: 'Focus selection' }).click()
  await page.screenshot({ path: info.outputPath('beside-the-wreck-1280x800.png') })
  await cockpit.getByRole('button', { name: 'Plan docking' }).click()
  await expect(answer).toHaveText(/It turns too much to dock with it/)

  // Core's own journey stops the turn with stabilizers.
  await server(pilot, false)
  await page.request.post('/server/core', { data: { steadyWreck: true } })
  await server(pilot, true)
  await live(pilot)
  await sit()
  const seconds = await fly('docking')
  await time(pilot, { advanceS: seconds + 20 })
  await expect.poll(() => ownScout(pilot).flight?.dockedTo).toBe(wreck().id)
  await expect(cockpit).toContainText('Docked with a wreck')
  await page.screenshot({ path: info.outputPath('docked-with-the-wreck-1280x800.png') })
  await cockpit.getByRole('button', { name: 'Leave the pilot chair' }).click()
  await expect(page.locator('.online-wreck[data-wreck]')).toHaveCount(1)

  const aboard = (id: string) => (point: Point2) => outOf(pilot.view().scouts.get(id)!, point), mine = ownScout(pilot).id, abandoned = wreck().id
  await expect.poll(() => pilot.view().characters.get(ownId(pilot))!.posture).toBe('standing')
  for (const y of [1, 4.8]) await stepTo(pilot, aboard(mine)([0, y]))
  await page.getByRole('button', { name: 'Open door', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Close door', exact: true })).toBeVisible()
  await stepTo(pilot, aboard(abandoned)([.7, 4.25]))
  expect(pilot.view().characters.get(ownId(pilot))!.place.shipId).toBe(abandoned)
  await expect(page.getByLabel('Nearby interaction')).toContainText(/Wreck · Grade: Rare · \d+ d/)
  await page.screenshot({ path: info.outputPath('inside-the-orbiting-wreck-1280x800.png') })
  await page.keyboard.press('e')
  const found = dialog(pilot, 'Dropped belongings')
  await found.getByRole('button', { name: /^Take .*module/i }).first().click()
  await expect(found.getByLabel('Server feedback')).toHaveText(/^You took the/)
  await page.screenshot({ path: info.outputPath('orbiting-wreck-belongings-1280x800.png') })
  await found.getByRole('button', { name: 'Close Dropped belongings' }).click()

  await stepTo(pilot, aboard(mine)([0, 4.8]))
  await page.getByRole('button', { name: 'Close door', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Open door', exact: true })).toBeVisible()
  for (const [x, y] of [[0, 1], [.9, -3.6]] as const) await stepTo(pilot, aboard(mine)([x, y]))
  await sit()
  await time(pilot, { advanceS: await fly('undocking') + 20 })
  await expect.poll(() => ownScout(pilot).flight?.status).toBe('holding')
  await expect(page.locator('.online-wreck[data-wreck]')).toHaveCount(0)
})

test('AC-2 two Scouts dock with the turning station, and one pilot walks through its hall into the other Scout', async ({ browser }, info) => {
  const pilots = await Promise.all([join(browser, 'Early', { width: 900, height: 700 }), join(browser, 'Late', { width: 1280, height: 800 })])
  const [early, late] = pilots, { page } = late
  await Promise.all(pilots.map(takeControls))
  await takeOff(early)
  await time(early, { advanceS: 120 })
  await takeOff(late)
  await outage(late, 900)
  const cockpitOf = (player: Player) => dialog(player, 'Scout cockpit')
  // Only one of the pages looks outside at a time, because both draw without a graphics card.
  const seated = async (player: Player, work: () => Promise<void>) => {
    await player.page.keyboard.press('e')
    await cockpitOf(player).getByRole('button', { name: 'Take the pilot chair' }).click()
    await work()
    await cockpitOf(player).getByRole('button', { name: 'Leave the pilot chair' }).click()
  }
  const fly = async (player: Player, name: string) => {
    await cockpitOf(player).getByRole('button', { name: 'Plan ' + name }).click()
    await cockpitOf(player).getByRole('button', { name: 'Start ' + name }).click()
    await expect(cockpitOf(player).getByLabel('Server feedback')).toHaveText(new RegExp(`The ${name} has started`))
    return (player.results.filter(({ kind }) => kind === 'flight-started').at(-1) as unknown as { seconds: number }).seconds
  }
  let seconds = 0
  for (const pilot of pilots) {
    await expect.poll(() => ownScout(pilot).flight?.status).toBe('orbit')
    await seated(pilot, async () => {
      await cockpitOf(pilot).getByRole('button', { name: 'Meet a ship or the station' }).click()
      await cockpitOf(pilot).getByRole('group', { name: 'Where to' }).getByRole('button', { name: /^Station/ }).click()
      seconds = Math.max(seconds, await fly(pilot, 'meeting'))
    })
  }
  await outage(late, Math.ceil(seconds) + 20)
  for (const pilot of pilots) {
    await expect.poll(() => ownScout(pilot).flight?.status).toBe('holding')
    await seated(pilot, async () => { seconds = await fly(pilot, 'docking') })
  }
  await outage(late, Math.ceil(seconds) + 60)
  for (const pilot of pilots) await expect.poll(() => ownScout(pilot).flight?.status).toBe('docked')

  // The hall and both Scouts are one picture. The way leads through both open doors.
  await expect(page.locator('[data-scout]')).toHaveCount(2)
  await expect(page.locator('.online-station-shut')).toHaveCount(2)
  const mine = ownScout(late).id, other = ownScout(early).id
  const aboard = (id: string) => (point: Point2) => outOf(late.view().scouts.get(id)!, point)
  const at = () => late.view().characters.get(ownId(late))!.place.shipId
  for (const y of [1, 4.8]) await stepTo(late, aboard(mine)([0, y]))
  await page.getByRole('button', { name: 'Open door', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Close door', exact: true })).toBeVisible()
  await stepTo(late, [0, 0])
  expect(at()).toBe(station!.id)
  await page.screenshot({ path: info.outputPath('station-hall-1280x800.png') })
  await stepTo(late, aboard(other)([0, 6.5]))
  await page.getByRole('button', { name: 'Open door', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Close door', exact: true })).toBeVisible()
  await stepTo(late, aboard(other)([0, 1]))
  expect(at()).toBe(other)
  await expect(early.page.locator(`[data-character="${ownId(late)}"]`)).toHaveCount(1)
  await page.screenshot({ path: info.outputPath('through-the-station-1280x800.png') })

  // Back on the deck, the other Scout leaves and its opening shuts.
  await stepTo(late, aboard(other)([0, 6.5]))
  await page.getByRole('button', { name: 'Close door', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Open door', exact: true })).toBeVisible()
  await stepTo(late, [0, 0])
  await seated(early, async () => { seconds = await fly(early, 'undocking') })
  await expect(page.locator('.online-station-shut')).toHaveCount(3)
  await expect(page.locator('[data-scout]')).toHaveCount(1)
  await time(early, { advanceS: Math.ceil(seconds) + 20 })
  await expect.poll(() => ownScout(early).flight?.status).toBe('holding')
  expect(at()).toBe(station!.id)
})

test('AC-1 a finder walks into the wreck of a crashed Scout and takes what lies there', async ({ browser }, info) => {
  const [pilot, finder] = await Promise.all([join(browser, 'Unlucky', { width: 900, height: 700 }), join(browser, 'Finder', { width: 1280, height: 800 })])
  const cockpit = dialog(pilot, 'Scout cockpit'), { page } = finder, id = ownId(finder)
  const aboard = home(pilot), site = aboard([0, 0])
  await travel(finder, [site[0] + 2, site[1] + 11])
  await travel(pilot, aboard([0, 4.6]))
  await expect.poll(() => self(pilot).ship).toBeDefined()
  const shipId = self(pilot).ship!.id
  await pilot.page.getByRole('button', { name: 'Close door' }).click()
  await travel(pilot, aboard([.9, -3.6]))
  await pilot.page.getByRole('button', { name: 'Open Scout cockpit' }).click()
  await cockpit.getByRole('button', { name: 'Take the pilot chair' }).click()
  await cockpit.getByRole('button', { name: 'Plan takeoff' }).click()
  await cockpit.getByRole('button', { name: 'Start takeoff' }).click()
  await expect(cockpit.getByLabel('Server feedback')).toHaveText(/The takeoff has started/)
  await server(pilot, false)
  await pilot.page.request.post('/server/core', { data: { dropShip: shipId } })
  await server(pilot, true)
  await live(finder)
  await time(finder, { advanceS: 30 })
  await expect(pilot.page.locator('.online-notice')).toContainText('Your character has died')

  const wreck = page.locator('.online-wreck[data-wreck]')
  await expect(wreck).toHaveCount(1)
  await page.screenshot({ path: info.outputPath('wreck-from-outside-1280x800.png') })
  // Its open back is the only way in, and nothing in it can be used.
  await travel(finder, [site[0] + .5, site[1] + 4.3])
  await agrees(finder, id)
  expect(finder.view().scouts.get(finder.view().characters.get(id)!.place.shipId!)).toMatchObject({ wreck: true })
  await expect(page.getByRole('button', { name: /Open (Scout|Energy|Fabricator|Gear|Stasis)|(Open|Close) door/ })).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('inside-wreck-1280x800.png') })
  await travel(finder, [site[0] + .9, site[1] - 3.2])
  await page.keyboard.press('e')
  const found = dialog(finder, 'Dropped belongings')
  await found.getByRole('button', { name: /^Take .*suit/i }).first().click()
  await expect(found.getByLabel('Server feedback')).toHaveText(/^You took the/)
  await page.screenshot({ path: info.outputPath('wreck-belongings-1280x800.png') })
  await found.getByRole('button', { name: 'Close Dropped belongings' }).click()
  await travel(finder, [site[0], site[1] + 11])
  await agrees(finder, id)
  expect(finder.view().characters.get(id)!.place.shipId).toBeNull()
})

test('AC-1 AC-2 a traveler moves into the pod of another Scout and logs out there', async ({ browser }, info) => {
  const [host, guest] = await Promise.all([join(browser, 'Host', { width: 1280, height: 800 }), join(browser, 'Guest', { width: 900, height: 700 })])
  const transfer = dialog(guest, 'Stasis transfer'), pod = dialog(host, 'Stasis pod'), own = dialog(guest, 'Stasis pod')
  const moved = transfer.getByLabel('Server feedback'), offered = pod.getByLabel('Server feedback')
  await openFromMenu(guest, 'Stasis transfer')
  await transfer.getByRole('button', { name: 'Create a code' }).click()
  const code = (await transfer.locator('.transfer-code strong').textContent())!
  await travel(host, home(host)([-1.2, .5]))
  await host.page.getByRole('button', { name: 'Open Stasis pod' }).click()
  await pod.getByLabel('Transfer code').fill(code[0] === 'A' ? 'B' + code.slice(1) : 'A' + code.slice(1))
  await pod.getByRole('button', { name: 'Offer my pod' }).click()
  await expect(offered).toHaveText(/The pod was not offered/)
  await pod.getByLabel('Transfer code').fill(code)
  await pod.getByRole('button', { name: 'Offer my pod' }).click()
  await expect(offered).toHaveText(/The offer was sent/)

  await transfer.getByRole('button', { name: 'Read the offer' }).click()
  await expect(transfer.getByRole('listitem').filter({ hasText: 'Offered by' })).toContainText(host.name)
  await guest.page.screenshot({ path: info.outputPath('pod-offer-900x700.png') })
  await transfer.getByRole('button', { name: 'Accept the offer' }).click()
  await transfer.getByRole('button', { name: 'Move now and leave everything behind' }).click()
  await expect(moved).toHaveText('You moved. This pod is yours now.')
  const hostScout = self(host).ship!.id
  expect(guest.view().characters.get(ownId(guest))).toMatchObject({ posture: 'in-pod', place: { shipId: hostScout } })
  expect(self(guest).cargo!.gear ?? []).toEqual([])
  await transfer.getByRole('button', { name: 'Close Stasis transfer' }).click()
  // Neither the code nor anything else of the transfer stays in the browser.
  expect(await guest.page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]))).not.toContain(code)

  await guest.page.getByRole('button', { name: 'Open Stasis pod' }).click()
  await own.getByRole('button', { name: 'Prepare to log out' }).click()
  await expect(own).toContainText('expected to keep your character alive for at least 10 d')
  await guest.page.screenshot({ path: info.outputPath('logout-900x700.png') })
  await own.getByRole('button', { name: 'Log out now' }).click()
  await expect(guest.page.locator('.online-notice')).toContainText('You logged out safely')
  await expect.poll(() => host.view().characters.has(ownId(guest))).toBe(false)
  await guest.page.getByRole('button', { name: 'Enter again' }).click()
  await live(guest)
  expect(guest.view().characters.get(ownId(guest))).toMatchObject({ posture: 'in-pod', place: { shipId: hostScout } })

  // The host gave its only pod away.
  await pod.getByRole('button', { name: 'Close Stasis pod' }).click()
  await openFromMenu(host, 'Leave world')
  const leave = dialog(host, 'Leave the world?')
  await expect(leave).toContainText('You have no pod. Your character dies for good if you leave.')
  await leave.getByRole('button', { name: 'Leave world' }).click()
  await expect(host.page.locator('.online-notice')).toContainText('Your character has died')
})

test('a player without a gathering tool learns why nothing happens, gets one from another player and makes a second one', async ({ browser }, info) => {
  const tool = 'gathering-tool'
  const [loser, helper] = await Promise.all([join(browser, 'Loser', { width: 1280, height: 800 }), join(browser, 'Helper', { width: 900, height: 600 })])
  const aboard = home(loser)
  await expect.poll(() => [carried(loser, tool), carried(helper, tool)]).toEqual([1, 1])
  await gather(loser, 'mineral', 'Banded mineral', 1)
  const { page } = loser, equipment = dialog(loser, 'Equipment'), mined = carried(loser, 'mineral')
  await page.keyboard.press('i')
  await equipment.getByRole('button', { name: /^Gathering tool ×/ }).click()
  await equipment.getByRole('button', { name: 'Drop 1 Gathering tool' }).click()
  await expect(equipment.getByLabel('Server feedback')).toHaveText('You dropped 1 Gathering tool.')
  await equipment.getByRole('button', { name: 'Close Equipment' }).click()
  await page.getByRole('button', { name: 'Gather Banded mineral' }).click()
  await expect(page.getByText(/You carry no gathering tool\./)).toBeVisible()
  await expect(page.getByRole('progressbar', { name: 'Next item' })).toBeHidden()
  await page.screenshot({ path: info.outputPath('no-tool-1280x800.png') })
  expect(carried(loser, 'mineral')).toBe(mined)

  const spot = canonical(loser, ownId(loser))
  await travel(helper, [spot[0] + (spot[0] > 0 ? -1.3 : 1.3), spot[1]])
  await helper.page.getByRole('button', { name: 'Search dropped belongings' }).click()
  await dialog(helper, 'Dropped belongings').getByRole('button', { name: 'Take 1 Gathering tool' }).click()
  await expect.poll(() => carried(helper, tool)).toBe(2)
  await dialog(helper, 'Dropped belongings').getByRole('button', { name: 'Close Dropped belongings' }).click()

  // It comes back as a present.
  await helper.page.getByRole('button', { name: 'Trade', exact: true }).click()
  await dialog(helper, 'Trade').getByRole('button', { name: 'Ask for a trade' }).click()
  await page.getByRole('button', { name: 'Someone wants to trade' }).click()
  await dialog(loser, 'Trade').getByRole('button', { name: 'Accept', exact: true }).click()
  await dialog(helper, 'Trade').getByRole('button', { name: 'Offer 1 Gathering tool' }).click()
  await dialog(helper, 'Trade').getByRole('button', { name: 'Confirm these terms' }).click()
  await expect(dialog(loser, 'Trade').getByRole('region', { name: 'You get' })).toContainText('✓ Confirmed')
  await dialog(loser, 'Trade').getByRole('button', { name: 'Confirm these terms' }).click()
  await expect.poll(() => [carried(loser, tool), carried(helper, tool)]).toEqual([1, 1])
  await dialog(loser, 'Trade').getByRole('button', { name: 'Close Trade' }).click()
  await gather(loser, 'mineral', 'Banded mineral', mined + 1)

  await travel(loser, aboard(spots.fabricator))
  await page.getByRole('button', { name: 'Open Fabricator' }).click()
  const fabricator = dialog(loser, 'Fabricator')
  await fabricator.getByRole('radio', { name: 'Gathering tool' }).check()
  await fabricator.getByRole('button', { name: 'Start fabrication' }).click()
  await expect(fabricator.getByRole('button', { name: 'Claim output' })).toBeEnabled({ timeout: 40_000 })
  await fabricator.getByRole('button', { name: 'Claim output' }).click()
  await expect.poll(() => carried(loser, tool)).toBe(2)
  await page.screenshot({ path: info.outputPath('second-tool-1280x800.png') })
})
