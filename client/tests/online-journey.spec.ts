import { expect, test } from '@playwright/test'
import type { Point2 } from '../../core/src/movement/scout-geometry.ts'
import { RESOURCE_SAVE_KEY } from '../src/resourceCatalog.ts'
import { canonical, distance, join, live, localSave, ownId, server, travel, type Player } from './online-world/players.ts'

const self = (player: Player) => player.view().self!
const carried = (player: Player, itemId: string) => self(player).cargo!.items[itemId] ?? 0
const dialog = ({ page }: Player, name: string) => page.getByRole('dialog', { name, exact: true })

/** A new character stands 14 m behind its own Scout. */
function home(player: Player) {
  const [x, y] = canonical(player, ownId(player))
  const scout: Point2 = [x, y - 14]
  return (point: Point2): Point2 => [scout[0] + point[0], scout[1] + point[1]]
}

/** Spots that Core's own journey uses to reach the fixtures. */
const spots = { storage: [.7, 4.25], fabricator: [-.6, 3.9], bench: [1.2, -.1], core: [.9, 1.8] } as const satisfies Record<string, Point2>

test.afterEach(async ({ browser }) => { for (const context of browser.contexts()) await context.close() })

test('AC-1 AC-2 a player mines, stores, fuels, crafts and dresses through Core', async ({ browser }, info) => {
  const player = await join(browser, 'Maker', { width: 1280, height: 800 })
  const { page } = player
  const aboard = home(player)
  const start = canonical(player, ownId(player))

  async function gather(itemId: string, name: string, count: number) {
    const [at] = [...player.view().objects.values()].filter(({ deposit }) => deposit?.itemId === itemId && deposit.remaining > count)
      .map(({ place: { point } }) => point).sort((a, b) => distance(a, start) - distance(b, start))
    await travel(player, [at![0], at![1] + 1.4])
    await expect(page.locator('[data-prompt]')).toContainText('Gather ' + name)
    await page.keyboard.press('e')
    await expect(page.getByRole('progressbar', { name: 'Next item' })).toBeVisible()
    await page.screenshot({ path: info.outputPath(itemId + '-1280x800.png') })
    await expect.poll(() => carried(player, itemId)).toBeGreaterThanOrEqual(count)
    await page.getByRole('button', { name: 'Stop gathering' }).click()
    await expect(page.getByRole('progressbar', { name: 'Next item' })).toBeHidden()
    await expect(page.locator(`[data-item="${itemId}"]`)).toContainText(`× ${carried(player, itemId)}`)
  }
  const use = async (name: string, spot: Point2) => {
    await travel(player, aboard(spot))
    await page.getByRole('button', { name: 'Open ' + name }).click()
    await expect(dialog(player, name)).toBeVisible()
    return dialog(player, name)
  }
  const close = (name: string) => dialog(player, name).getByRole('button', { name: 'Close ' + name }).click()

  await test.step('gather whole items from shared outcrops', async () => {
    await gather('mineral', 'Banded mineral', 5)
    await gather('biomass', 'Plate biomass', 1)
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
    await fabricator.getByRole('combobox', { name: 'Recipe' }).selectOption({ label: 'Ration' })
    await fabricator.getByRole('button', { name: 'Start fabrication' }).click()
    await expect(fabricator.getByRole('button', { name: 'Claim output' })).toBeEnabled({ timeout: 40_000 })
    await fabricator.getByRole('button', { name: 'Claim output' }).click()
    await expect.poll(() => carried(player, 'ration:v1')).toBe(1)
    await close('Fabricator')
    const { hunger } = self(player).vitals!
    await page.getByRole('button', { name: 'Eat' }).click()
    await expect(page.getByText('You ate a ration.')).toBeVisible()
    expect(carried(player, 'ration:v1')).toBe(0)
    expect(self(player).vitals!.hunger).toBeGreaterThan(hunger)
  })

  await test.step('fuel the Core and improve the tool', async () => {
    const core = await use('Energy Core', spots.core)
    await core.getByRole('button', { name: 'Load position 1' }).click()
    await expect(core.getByLabel('Server feedback')).toHaveText('Banded mineral loaded.')
    await close('Energy Core')
    const bench = await use('Gear Crafting Bench', spots.bench)
    await bench.getByRole('button', { name: 'Upgrade gathering tool' }).click()
    await expect.poll(() => self(player).toolUpgrades?.length).toBe(1)
    await page.screenshot({ path: info.outputPath('bench-1280x800.png') })
    await close('Gear Crafting Bench')
  })

  await test.step('change the suit, aboard only', async () => {
    await page.keyboard.press('i')
    const equipment = dialog(player, 'Equipment'), answer = equipment.getByLabel('Server feedback')
    await equipment.getByRole('button', { name: 'Take off' }).click()
    await expect(answer).toHaveText(/moved to your inventory/)
    await close('Equipment')
    await travel(player, aboard([0, 8]))
    await page.keyboard.press('i')
    await equipment.getByRole('button', { name: 'Wear suit' }).click()
    await expect(answer).toHaveText(/Stand inside a Scout/)
    await close('Equipment')
  })
  // The local expedition of this browser was never touched.
  expect(await page.evaluate(key => localStorage.getItem(key), RESOURCE_SAVE_KEY)).toBe(localSave)
})
