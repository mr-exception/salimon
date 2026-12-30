import { expect, test } from '@playwright/test'
import { decodeGameplayCommand } from '../../core/src/gameplay-network/protocol.ts'
import { SCOUT_POINTS, type Point2 } from '../../core/src/movement/scout-geometry.ts'
import { samplePhysicalSurface, WALK_RADIUS_M } from '../../core/src/movement/surface-physics.ts'
import { scoutSolids } from '../../core/src/movement/step.ts'
import { RESOURCE_SAVE_KEY } from '../src/resourceCatalog.ts'
import { agrees, canonical, clickGround, distance, drawn, freshWorld, join, live, localSave, network, ownId, server, status, travel, watch, type Player } from './online-world/players.ts'

const slow = { delayMs: 120, jitterMs: 120, reorder: 'none' }

/** Record where the own character is drawn in every display frame while something happens. */
async function traced({ page }: Player, during: () => Promise<unknown>) {
  await page.evaluate(() => {
    const trace: { ms: number; at: number[] }[] = []
    Object.assign(window, { trace, tracing: true, pressedMs: undefined })
    window.addEventListener('keydown', () => { Object.assign(window, { pressedMs: performance.now() }) }, { once: true })
    const frame = (ms: number) => {
      const position = document.querySelector<SVGElement>('[data-own]')?.dataset.position
      if (position) trace.push({ ms, at: position.split(',').map(Number) })
      if ((window as unknown as { tracing: boolean }).tracing) requestAnimationFrame(frame)
    }
    requestAnimationFrame(frame)
  })
  await during()
  return page.evaluate(() => {
    const state = window as unknown as { tracing: boolean; pressedMs: number; trace: { ms: number; at: [number, number] }[] }
    state.tracing = false
    return { trace: state.trace, pressedMs: state.pressedMs }
  })
}

const held = async ({ page }: Player, key: string, ms: number) => {
  await page.keyboard.down(key)
  await page.waitForTimeout(ms)
  await page.keyboard.up(key)
}

test.beforeEach(freshWorld)
test.afterEach(async ({ browser }) => { for (const context of browser.contexts()) await context.close() })

test('AC-1 AC-3 two built clients walk one world, meet at a door and collide', async ({ browser }, info) => {
  const [pilot, guest] = await Promise.all([
    join(browser, 'Pilot', { width: 1920, height: 1080 }), join(browser, 'Guest', { width: 900, height: 600 })])
  const pilotId = ownId(pilot), guestId = ownId(guest)
  const start = canonical(pilot, pilotId)
  // A new character stands 14 m behind its own Scout.
  const scout: Point2 = [start[0], start[1] - 14]
  const entry: Point2 = [scout[0], scout[1] + SCOUT_POINTS.entry[1]]
  const shipId = [...pilot.view().scouts.values()].find(({ at }) => at && distance(at, scout) < .01)!.id
  await travel(guest, [start[0], start[1] - 2])
  await agrees(guest, guestId)
  await agrees(guest, pilotId)
  await agrees(pilot, guestId)

  // The own character answers at once on a slow, uneven line, and Core's answers never pull it back.
  await Promise.all([network(pilot, slow), network(guest, slow)])
  await travel(guest, [start[0] + 3, start[1] - 4])
  const { trace, pressedMs } = await traced(pilot, async () => {
    await pilot.page.keyboard.down('w')
    await expect.poll(() => pilot.view().characters.get(pilotId)!.place.shipId, { intervals: [50] }).toBe(shipId)
    await pilot.page.waitForTimeout(300)
    await pilot.page.keyboard.up('w')
    await agrees(pilot, pilotId)
  })
  // An answer takes at least 240 ms here.
  const soon = trace.filter(({ ms }) => ms < pressedMs + 2 * slow.delayMs).at(-1)!
  expect(start[1] - soon.at[1], 'metres walked before Core could answer').toBeGreaterThan(.25)
  trace.slice(1).forEach(({ ms, at }, index) => {
    const before = trace[index]!
    // A walk covers 2.4 m/s. Two more steps of 4 cm can fall into one frame, and corrections add a little. Nothing jumps, also through the aft door.
    expect(distance(at, before.at)).toBeLessThan((ms - before.ms) / 1000 * 2.4 * 1.5 + .08)
    expect(at[1] - before.at[1], 'never pulled back by more than a small correction').toBeLessThan(.06)
  })
  await agrees(guest, pilotId)
  await guest.page.screenshot({ path: info.outputPath('guest-sees-boarded-pilot-900x600.png') })

  // A closed door stops both the prediction and Core at the same spot.
  await clickGround(pilot, [scout[0], entry[1] - 1])
  await expect.poll(() => distance(canonical(pilot, pilotId), [scout[0], entry[1] - 1])).toBeLessThan(.05)
  await pilot.page.keyboard.press('e')
  await expect(guest.page.locator(`[data-scout="${shipId}"] [data-door-state]`)).toHaveAttribute('data-door-state', 'closed')
  await travel(guest, [scout[0], entry[1] + 2])
  await held(guest, 'w', 1500)
  await agrees(guest, guestId)
  const stopped = canonical(guest, guestId)
  expect(stopped[1]).toBeGreaterThan(entry[1] + WALK_RADIUS_M)
  expect(stopped[1]).toBeLessThan(entry[1] + WALK_RADIUS_M + .3)
  await pilot.page.screenshot({ path: info.outputPath('pilot-behind-closed-door-1920x1080.png') })

  // With the door open, the pilot walks into the guest, and both pages show them touching.
  await held(guest, 's', 700)
  await agrees(guest, guestId)
  await pilot.page.getByRole('button', { name: 'Open door' }).click()
  await expect(guest.page.locator(`[data-scout="${shipId}"] [data-door-state]`)).toHaveAttribute('data-door-state', 'open')
  await held(pilot, 's', 2500)
  for (const player of [pilot, guest]) for (const id of [pilotId, guestId]) await agrees(player, id)
  const gap = distance(canonical(guest, pilotId), canonical(guest, guestId))
  expect(gap).toBeGreaterThanOrEqual(2 * WALK_RADIUS_M - 1e-6)
  expect(gap).toBeLessThan(2 * WALK_RADIUS_M + .1)
  expect(pilot.view().characters.get(pilotId)!.place.shipId).toBe(null)
  expect(distance(canonical(pilot, pilotId), canonical(guest, pilotId))).toBeLessThan(1e-9)

  // Neither page used the local expedition in its own browser.
  for (const { page, sent } of [pilot, guest]) {
    expect(await page.evaluate(key => localStorage.getItem(key), RESOURCE_SAVE_KEY)).toBe(localSave)
    const kinds = new Set(sent.map(text => decodeGameplayCommand(text).intent.kind))
    expect([...kinds].filter(kind => !['enter', 'provision', 'move', 'walk-to', 'approach', 'interact', 'read-notebook'].includes(kind))).toEqual([])
  }
})

test('a chosen spot shows the way there, and one inside something solid leads beside it', async ({ browser }, info) => {
  const player = await join(browser, 'Walker', { width: 1600, height: 1000 }), guest = await join(browser, 'Onlooker', { width: 900, height: 600 })
  const { page } = player, id = ownId(player)
  const start = canonical(player, id), scout: Point2 = [start[0], start[1] - 14]
  const cue = page.locator('[data-layer="walk"]'), end = cue.locator('[data-destination]'), wish = cue.locator('[data-requested]'), line = cue.locator('[data-way]')
  const translated = async (locator: typeof end) => (await locator.getAttribute('transform'))!.match(/translate\((\S+) (\S+)\)/)!.slice(1).map(Number) as unknown as Point2
  const solids = scoutSolids({ shipId: 'own', at: scout, closed: false })
  const outsideSolids = ([x, y]: Point2) => !samplePhysicalSurface({ x, y, radiusM: WALK_RADIUS_M }, solids).collision
  /** The corners of the drawn line, from its end to the character. */
  const corners = async () => (await line.locator('path').first().getAttribute('d'))!.slice(1).split('L').map(point => point.split(' ').map(Number) as unknown as Point2)

  await test.step('free ground is taken exactly', async () => {
    const goal: Point2 = [start[0] + 6, start[1] - 7]
    await clickGround(player, goal)
    await expect(line).toHaveAttribute('data-way', '1')
    await expect(wish).toHaveCount(0)
    expect(distance(await translated(end), goal)).toBeLessThan(.05)
    await expect(cue).toHaveCount(0)
    expect(distance(canonical(player, id), goal)).toBeLessThan(.05)
  })

  await test.step('the crate in the cabin leads beside it, through the aft door', async () => {
    const crate: Point2 = [scout[0], scout[1] - .6]
    await clickGround(player, crate)
    await expect(end).toBeVisible()
    await expect(wish).toBeVisible()
    expect(distance(await translated(wish), crate)).toBeLessThan(.05)
    const goal = await translated(end), planned = await corners()
    expect(outsideSolids(goal)).toBe(true)
    expect(distance(goal, crate)).toBeLessThan(1.5)
    expect(planned.length).toBeGreaterThan(2)
    // The line never runs through anything solid.
    planned.slice(1).forEach((to, index) => {
      const [x, y] = planned[index]!
      expect(samplePhysicalSurface({ x, y, radiusM: WALK_RADIUS_M, motion: [to[0] - x, to[1] - y] }, solids).moveFraction).toBeGreaterThan(.99)
    })
    await page.screenshot({ path: info.outputPath('way-to-the-crate-1600x1000.png') })
    expect(player.view().self!.way!.points.length).toBeGreaterThan(0)
    // Nobody else learns where the character is going.
    await expect(guest.page.locator('[data-layer="walk"]')).toHaveCount(0)
    expect(guest.view().self!.way).toBeUndefined()
    let turns = Number(await line.getAttribute('data-way')), left = Infinity
    while (await line.count()) {
      const now = Number(await line.getAttribute('data-way', { timeout: 500 }).catch(() => turns)), own = await drawn(player, id)
      expect(now).toBeLessThanOrEqual(turns)
      turns = now
      expect(outsideSolids(own!)).toBe(true)
      left = Math.min(left, distance(own!, goal))
      await page.waitForTimeout(100)
    }
    expect(left).toBeLessThan(.6)
    await expect(cue).toHaveCount(0)
    await agrees(player, id)
    expect(distance(canonical(player, id), goal)).toBeLessThan(.05)
  })

  await test.step('the way around the hull follows the wheel, and a new spot, a key and Escape each end it', async () => {
    await clickGround(player, [scout[0] + 4.5, scout[1] + 1])
    await expect.poll(async () => Number(await line.getAttribute('data-way'))).toBeGreaterThan(1)
    const goal = await translated(end)
    await page.mouse.wheel(0, 200)
    expect(distance(await translated(end), goal)).toBeLessThan(1e-6)
    await page.screenshot({ path: info.outputPath('way-around-the-hull-1600x1000.png') })
    const next: Point2 = [scout[0], scout[1] + 8]
    await clickGround(player, next)
    await expect.poll(async () => distance(await translated(end), next)).toBeLessThan(.06)
    await page.keyboard.press('Escape')
    await expect(cue).toHaveCount(0)
    await clickGround(player, next)
    await expect(end).toBeVisible()
    await held(player, 's', 200)
    await expect(cue).toHaveCount(0)
    await agrees(player, id)
  })

  await test.step('a lost connection leaves no way behind', async () => {
    await clickGround(player, [scout[0] + 3, scout[1] + 14])
    await expect(end).toBeVisible()
    await server(player, false)
    await expect(cue).toHaveCount(0)
    await server(player, true)
    await live(player)
    await expect(cue).toHaveCount(0)
  })
})

test('a right-click on a thing offers its actions, walks there first and does the chosen one once', async ({ browser }, info) => {
  const player = await join(browser, 'Worker', { width: 1600, height: 1000 }), { page } = player, id = ownId(player)
  const start = canonical(player, id), scout: Point2 = [start[0], start[1] - 14]
  const inside = ([x, y]: Point2): Point2 => [scout[0] + x, scout[1] + y]
  const menu = page.getByRole('menu'), cue = page.locator('[data-layer="walk"]'), nearby = page.getByLabel('Nearby interaction')
  const panel = (name: string) => page.getByRole('dialog', { name, exact: true })
  const asked = (kind: string) => player.sent.map(text => decodeGameplayCommand(text).intent).filter(intent => intent.kind === kind)
  const place = () => canonical(player, id)
  const actionsOf = (name: string) => page.getByRole('menu', { name: 'Actions for ' + name })

  await test.step('the menu alone moves nobody, and closes with Escape or a click elsewhere', async () => {
    await clickGround(player, inside(SCOUT_POINTS.fabricator))
    await expect(actionsOf('Fabricator')).toBeVisible()
    const row = menu.getByRole('menuitem')
    await expect(row).toContainText('Approach, then open fabricator')
    await expect(row).toBeFocused()
    await page.screenshot({ path: info.outputPath('fabricator-menu-1600x1000.png') })
    await page.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)
    await clickGround(player, inside(SCOUT_POINTS.fabricator))
    await page.mouse.click(5, 500)
    await expect(menu).toHaveCount(0)
    expect([asked('approach'), asked('walk-to')]).toEqual([[], []])
    expect(distance(place(), start)).toBeLessThan(1e-9)
  })

  await test.step('from afar the character walks there and the panel opens once', async () => {
    await clickGround(player, inside(SCOUT_POINTS.fabricator))
    await page.keyboard.press('Enter')
    await expect(nearby).toContainText('Walking to: Fabricator')
    await expect(cue.locator('[data-destination]')).toBeVisible()
    await page.screenshot({ path: info.outputPath('approaching-the-fabricator-1600x1000.png') })
    await expect(panel('Fabricator')).toBeVisible()
    expect(asked('approach')).toHaveLength(1)
    expect(distance(place(), inside(SCOUT_POINTS.fabricator))).toBeLessThanOrEqual(1.9)
    await expect(cue).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(panel('Fabricator')).toHaveCount(0)
    await page.waitForTimeout(500)
    await expect(panel('Fabricator')).toHaveCount(0)
  })

  await test.step('in reach it opens without a step', async () => {
    const before = place()
    await clickGround(player, inside(SCOUT_POINTS.fabricator))
    await expect(menu).not.toContainText('Approach')
    await menu.getByRole('menuitem').click()
    await expect(panel('Fabricator')).toBeVisible()
    expect([asked('approach').length, distance(place(), before)]).toEqual([1, 0])
    await page.keyboard.press('Escape')
  })

  await test.step('a key, a click on the ground, Escape and a lost connection each end it for good', async () => {
    const storage = inside(SCOUT_POINTS.storage), bay = inside([0, 11])
    for (const end of [() => held(player, 's', 200), () => clickGround(player, bay), () => page.keyboard.press('Escape'), async () => {
      await server(player, false)
      await expect(cue).toHaveCount(0)
      await server(player, true)
      await live(player)
    }]) {
      await travel(player, bay)
      await clickGround(player, storage)
      await menu.getByRole('menuitem').click()
      await expect(nearby).toContainText('Walking to: Scout Storage')
      const { length } = asked('approach')
      await end()
      await expect(nearby).not.toContainText('Walking to')
      await page.waitForTimeout(2500)
      await expect(panel('Scout Storage')).toHaveCount(0)
      expect(asked('approach')).toHaveLength(length)
    }
  })

  await test.step('the door is worked from its own side, once', async () => {
    const door = page.locator(`[data-scout] [data-door-state]`).first(), count = asked('interact').length
    await clickGround(player, inside(SCOUT_POINTS.entry))
    await menu.getByRole('menuitem', { name: /Close door/ }).click()
    await expect.poll(() => asked('interact').length).toBe(count + 1)
    await expect(door).toHaveAttribute('data-door-state', 'closed')
    expect(place()[1]).toBeGreaterThan(inside(SCOUT_POINTS.entry)[1])
    // Behind the closed door nothing can be reached, and the page says so.
    await clickGround(player, inside(SCOUT_POINTS.storage))
    await menu.getByRole('menuitem').click()
    await expect(nearby).toContainText('You cannot get there: Scout Storage')
    await page.screenshot({ path: info.outputPath('storage-behind-the-door-1600x1000.png') })
  })

  await test.step('an outcrop is gathered, or says what is missing', async () => {
    const near = [...player.view().objects.values()].filter(({ deposit }) => deposit?.remaining).map(({ place: { point } }) => point)
      .sort((a, b) => distance(a, place()) - distance(b, place()))[0]!
    await travel(player, [near[0], near[1] + 4])
    await clickGround(player, near)
    const row = menu.getByRole('menuitem', { name: /Gather/ }), started = () => asked('interact').filter(intent => 'action' in intent && intent.action === 'gather')
    await expect(row).toHaveAttribute('aria-disabled', 'false')
    await row.click()
    await expect(page.getByRole('progressbar', { name: 'Next item' })).toBeVisible()
    // The tool is taken in hand first, as with E.
    expect(started()).toHaveLength(1)
    await page.screenshot({ path: info.outputPath('gathering-1600x1000.png') })
  })
})

test('AC-3 edits to browser storage change nothing in the world', async ({ browser }) => {
  const player = await join(browser, 'Editor', { width: 1280, height: 720 })
  const { page } = player
  const id = ownId(player), before = canonical(player, id), self = player.view().self
  await page.evaluate(() => {
    for (const key of Object.keys(localStorage)) localStorage.setItem(key, '{"position":[0,0],"inventory":{"mineral":999}}')
    localStorage.setItem('salimon:online', '{"characterId":"someone-else"}')
    sessionStorage.setItem('salimon:online', '{"position":[0,0]}')
  })
  await page.reload()
  await page.getByRole('button', { name: 'Enter the world' }).click()
  await live(player)
  expect(ownId(player)).toBe(id)
  expect(distance(canonical(player, id), before)).toBeLessThan(1e-9)
  expect(player.view().self!.cargo).toEqual(self!.cargo)
  await agrees(player, id)
})

test('AC-2 an outage, a replaced session, a stale catalog and a sign-out block play without a local fallback', async ({ browser }, info) => {
  const player = await join(browser, 'Return', { width: 1366, height: 768 })
  const { page } = player
  const id = ownId(player)
  const notice = page.locator('.online-notice')
  const frozen = async () => {
    const before = await drawn(player, id), { length } = player.sent
    await held(player, 's', 400)
    await page.keyboard.press('e')
    expect(await drawn(player, id)).toEqual(before)
    expect(player.sent.slice(length).map(text => decodeGameplayCommand(text).intent.kind).filter(kind => kind !== 'enter')).toEqual([])
  }

  await test.step('backend outage while walking', async () => {
    await page.keyboard.down('w')
    await page.waitForTimeout(500)
    await server(player, false)
    await expect(notice).toContainText('Connection lost')
    await page.screenshot({ path: info.outputPath('connection-lost-1366x768.png') })
    await page.keyboard.up('w')
    await frozen()
    await notice.getByRole('button', { name: 'Try now' }).click()
    await expect(notice).toContainText('Connection lost')
    expect(new URL(page.url()).pathname).toBe('/')
    await page.keyboard.down('w')
    await server(player, true)
    await live(player)
    // A key that was pressed during the outage does nothing until it is pressed again.
    const back = canonical(player, id)
    await page.waitForTimeout(500)
    expect(distance(canonical(player, id), back)).toBeLessThan(1e-9)
    await agrees(player, id)
    await page.keyboard.up('w')
    await held(player, 's', 400)
    await agrees(player, id)
    expect(canonical(player, id)[1]).toBeGreaterThan(back[1] + .5)
  })

  await test.step('session replaced from another tab', async () => {
    const other = watch(await page.context().newPage(), player.name)
    await other.page.goto('/')
    await other.page.getByRole('button', { name: 'Enter the world' }).click()
    await live(other)
    await expect(notice).toContainText('Playing somewhere else')
    await frozen()
    const { count } = player.sockets
    await page.waitForTimeout(1500)
    expect(player.sockets.count, 'two tabs must not keep taking the character from each other').toBe(count)
    await page.bringToFront()
    await notice.getByRole('button', { name: 'Play here' }).click()
    await live(player)
    await expect(other.page.locator('.online-notice')).toContainText('Playing somewhere else')
    await agrees(player, id)
    await other.page.close()
  })

  await test.step('stale catalog', async () => {
    await network(player, { catalogRevision: 'starter-zone-s000007-v3' })
    await expect(notice).toContainText('A new version is needed')
    await frozen()
    const { count } = player.sockets
    await page.waitForTimeout(1500)
    expect(player.sockets.count).toBe(count)
    await network(player, { catalogRevision: null })
    await notice.getByRole('button', { name: 'Reload' }).click()
    await page.getByRole('button', { name: 'Enter the world' }).click()
    await live(player)
  })

  await test.step('a Core with another protocol version', async () => {
    await network(player, { subprotocol: 'salimon.gameplay.v1' })
    await server(player, false)
    await expect(notice).toContainText('Connection lost')
    await server(player, true)
    await expect(notice).toContainText('A new version is needed')
    await frozen()
    await network(player, { subprotocol: null })
    await notice.getByRole('button', { name: 'Reload' }).click()
    await page.getByRole('button', { name: 'Enter the world' }).click()
    await live(player)
  })

  await test.step('signed out in another tab', async () => {
    const other = await page.context().newPage()
    await other.goto('/')
    await other.getByRole('button', { name: 'Sign out', exact: true }).click()
    await expect(other.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
    await expect(notice).toContainText('Signed out')
    await frozen()
    expect(await status(player)).toBe('ended')
    await notice.getByRole('button', { name: 'Main menu' }).click()
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
  })
  expect(await page.evaluate(key => localStorage.getItem(key), RESOURCE_SAVE_KEY)).toBe(localSave)
})
