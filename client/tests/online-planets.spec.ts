import { expect, test } from '@playwright/test'
import { decodeGameplayCommand } from '../../core/src/gameplay-network/protocol.ts'
import type { Point2 } from '../../core/src/movement/scout-geometry.ts'
import { onlineWorlds, type PublishedWorld } from '../src/online/worlds.ts'
import { agrees, canonical, distance, freshWorld, gather, join, live, openFromMenu, ownId, server, startIn, time, travel, type Player } from './online-world/players.ts'

const [home, far] = onlineWorlds as unknown as readonly [PublishedWorld, PublishedWorld]
const dialog = ({ page }: Player, name: string) => page.getByRole('dialog', { name, exact: true })
/** The nearest Scout and a spot in it. */
function scoutOf(player: Player) {
  const me = canonical(player, ownId(player))
  return [...player.view().scouts.values()].sort((a, b) => distance(a.at, me) - distance(b.at, me))[0]!
}
const inside = (player: Player, id: string, [x, y]: Point2): Point2 => { const { at } = player.view().scouts.get(id)!; return [at[0] + x, at[1] + y] }

test.beforeEach(freshWorld)
test.afterEach(async ({ browser }) => { for (const context of browser.contexts()) await context.close() })

test('a player mines, flies and lands on another planet, through an outage', async ({ browser, request }, info) => {
  test.setTimeout(300_000)
  await startIn({ request }, far)
  const player = await join(browser, 'Settler', { width: 1280, height: 800 }), { page } = player
  expect(player.view().world.revision).toBe(far.revision)
  await gather(player, 'mineral', 'Banded mineral', 2)
  await agrees(player, ownId(player))
  await page.screenshot({ path: info.outputPath('far-ground-1280x800.png') })
  const { id } = scoutOf(player), scout = () => player.view().scouts.get(id)!
  const cockpit = dialog(player, 'Scout cockpit'), answer = cockpit.getByLabel('Server feedback'), inView = cockpit.getByRole('region', { name: 'In view' })
  await travel(player, inside(player, id, [0, 4.6]))
  await page.getByRole('button', { name: 'Close door' }).click()
  await travel(player, inside(player, id, [.9, -3.6]))
  await page.getByRole('button', { name: 'Open Scout cockpit' }).click()
  await cockpit.getByRole('button', { name: 'Take the pilot chair' }).click()
  for (const name of ['Planet', 'Star']) await expect(inView.getByRole('button', { name }).first()).toBeVisible()
  await cockpit.getByRole('button', { name: 'Plan takeoff' }).click()
  await cockpit.getByRole('button', { name: 'Start takeoff' }).click()
  await expect(answer).toHaveText(/The takeoff has started/)
  await server(player, false)
  await time(player, { skipS: 900 })
  await server(player, true)
  await live(player)
  await expect.poll(() => scout().flight?.status).toBe('orbit')
  expect(player.view().world.revision).toBe(far.revision)
  // Its height counts from the radius of this planet.
  expect(Math.abs(scout().flight!.altitudeM - 100_000)).toBeLessThan(5_000)
  await page.keyboard.press('e')
  await cockpit.getByRole('button', { name: 'Take the pilot chair' }).click()
  // This planet has no station, so nothing offers one.
  await expect(cockpit.getByRole('button', { name: 'Meet a ship', exact: true })).toBeVisible()
  await expect(inView.getByRole('button', { name: /^Station/ })).toHaveCount(0)
  await cockpit.getByRole('button', { name: 'Another place' }).click()
  await cockpit.getByLabel('Latitude °').fill('10')
  await cockpit.getByLabel('Longitude °').fill('20')
  await cockpit.getByRole('button', { name: 'Plan landing' }).click()
  await expect(cockpit.getByRole('region', { name: 'Planned landing' })).toContainText('Touchdown speed')
  await page.screenshot({ path: info.outputPath('far-orbit-1280x800.png') })
  await cockpit.getByRole('button', { name: 'Start landing' }).click()
  await expect(answer).toHaveText(/The landing has started/)
  await server(player, false)
  await time(player, { skipS: 6600 })
  await server(player, true)
  await live(player)
  await expect.poll(() => scout().flight).toBeUndefined()
  const [x, y, z] = scout().positionM, radians = Math.PI / 180
  expect(Math.asin(z / Math.hypot(x, y, z)) / radians).toBeCloseTo(10, 3)
  expect(Math.atan2(x, y) / radians).toBeCloseTo(20, 3)
})

test('a traveler moves into a pod on another planet, and nothing of the old one stays on the screen', async ({ browser, request }, info) => {
  test.setTimeout(300_000)
  await startIn({ request }, far)
  const host = await join(browser, 'Host', { width: 1280, height: 800 })
  await startIn({ request }, home)
  const guest = await join(browser, 'Guest', { width: 1280, height: 800 }), { page } = guest
  await live(host)
  expect([host, guest].map(player => player.view().world.revision)).toEqual([far.revision, home.revision])
  const notebook = dialog(guest, 'Field notebook'), closeNotebook = () => notebook.getByRole('button', { name: 'Close Field notebook' }).click()
  await page.keyboard.press('m')
  await notebook.getByLabel('Name (optional)').fill('First camp')
  await notebook.getByRole('button', { name: 'Mark current location' }).click()
  await expect(notebook.getByLabel('Server feedback')).toHaveText('Location recorded.')
  await closeNotebook()
  await expect(page.locator('[data-field-mark]')).toHaveCount(1)
  await page.screenshot({ path: info.outputPath('guest-before-1280x800.png') })

  const transfer = dialog(guest, 'Stasis transfer'), pod = dialog(host, 'Stasis pod')
  await openFromMenu(guest, 'Stasis transfer')
  await transfer.getByRole('button', { name: 'Create a code' }).click()
  const code = (await transfer.locator('.transfer-code strong').textContent())!
  const { id: hostScout } = scoutOf(host)
  await travel(host, inside(host, hostScout, [0, 4.6]))
  await travel(host, inside(host, hostScout, [-1.2, .5]))
  await host.page.getByRole('button', { name: 'Open Stasis pod' }).click()
  await pod.getByLabel('Transfer code').fill(code)
  await pod.getByRole('button', { name: 'Offer my pod' }).click()
  await expect(pod.getByLabel('Server feedback')).toHaveText(/The offer was sent/)
  await pod.getByRole('button', { name: 'Close Stasis pod' }).click()
  await transfer.getByRole('button', { name: 'Read the offer' }).click()
  await transfer.getByRole('button', { name: 'Accept the offer' }).click()
  await transfer.getByRole('button', { name: 'Move now and leave everything behind' }).click()
  await expect(transfer.getByLabel('Server feedback')).toHaveText('You moved. This pod is yours now.')
  await transfer.getByRole('button', { name: 'Close Stasis transfer' }).click()

  expect(guest.view().world.revision).toBe(far.revision)
  expect(guest.view().characters.get(ownId(guest))).toMatchObject({ posture: 'in-pod', place: { shipId: hostScout } })
  // Both see each other, and the mark of the old planet is only in the notebook.
  for (const player of [host, guest]) expect([...player.view().characters.keys()].sort()).toEqual([ownId(host), ownId(guest)].sort())
  await expect(page.locator(`[data-character="${ownId(host)}"]`)).toHaveCount(1)
  await expect(page.locator('[data-field-mark]')).toHaveCount(0)
  await page.keyboard.press('m')
  await expect(notebook.getByRole('list', { name: 'Notes and observations' })).toContainText('on another planet')
  await expect(notebook).toContainText('First camp')
  await page.screenshot({ path: info.outputPath('guest-notebook-1280x800.png') })
  await closeNotebook()
  await page.screenshot({ path: info.outputPath('guest-after-1280x800.png') })

  // The host makes room at the pod.
  await travel(host, inside(host, hostScout, [0, 4.6]))
  await travel(host, inside(host, hostScout, [3, 14]))
  // The next step is a command on the new ground, also after the page was loaded again.
  await page.reload()
  await page.getByRole('button', { name: 'Enter the world' }).click()
  await live(guest)
  expect(guest.view().world.revision).toBe(far.revision)
  await travel(guest, inside(guest, hostScout, [0, 4.6]))
  await travel(guest, inside(guest, hostScout, [-2, 14]))
  await agrees(guest, ownId(guest))
  const walks = guest.sent.map(decodeGameplayCommand).flatMap(({ intent }) => intent.kind === 'walk-to' && intent.frameId.startsWith('planet:') ? [intent.frameId] : [])
  expect(walks.at(-1)).toBe(far.groundFrame)
  await page.screenshot({ path: info.outputPath('guest-walks-1280x800.png') })
})
