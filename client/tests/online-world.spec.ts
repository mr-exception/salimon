import { expect, test, type Browser, type Page } from '@playwright/test'
import { decodeGameplayCommand, decodeGameplayMessage } from '../../core/src/gameplay-network/protocol.ts'
import { SCOUT_POINTS, type Point2 } from '../../core/src/movement/scout-geometry.ts'
import { WALK_RADIUS_M } from '../../core/src/movement/surface-physics.ts'
import { minus } from '../../core/src/movement/step.ts'
import { RESOURCE_SAVE_KEY } from '../src/resourceCatalog.ts'
import { GROUND, readSnapshot, spotOf, type OnlineView } from '../src/online/world.ts'

const slow = { delayMs: 120, jitterMs: 120, reorder: 'none' }
const localSave = 'a local expedition that online play must not touch'

/** One browser with what Core really told it, next to what it draws. */
interface Player {
  readonly name: string
  readonly page: Page
  /** The latest snapshot that arrived. */
  view(): OnlineView
  readonly sent: string[]
  readonly sockets: { count: number }
}

const distance = (a: Point2, b: Point2) => Math.hypot(...minus(a, b))
const status = ({ page }: Player) => page.locator('main').getAttribute('data-online-status')
const live = ({ page }: Player) => expect(page.locator('main')).toHaveAttribute('data-online-status', 'live')
const network = ({ page, name }: Player, value: object) => page.request.post('/network/' + name, { data: value })
const server = ({ page }: Player, online: boolean) => page.request.post('/server/core', { data: { online } })
const ownId = (player: Player) => player.view().self!.characterId

/** Where the page draws a character, or nothing while it does not. */
async function drawn({ page }: Player, id: string): Promise<Point2 | undefined> {
  const position = await page.evaluate(id => document.querySelector<SVGElement>(`[data-character="${id}"]`)?.dataset.position, id)
  return position?.split(',').map(Number) as unknown as Point2 | undefined
}

/** Where Core says that a character is. */
function canonical(player: Player, id: string): Point2 {
  const { characters, scouts } = player.view()
  const spot = spotOf(characters.get(id)!.place, scouts)!
  expect(spot.space).toBe(GROUND)
  return spot.point
}

/** The picture comes to rest exactly where Core has the character. */
const agrees = (player: Player, id: string) => expect.poll(async () => {
  const shown = await drawn(player, id)
  return shown && distance(shown, canonical(player, id))
}).toBeLessThan(.02)

function watch(page: Page, name: string): Player {
  let view: OnlineView | undefined
  const sent: string[] = [], sockets = { count: 0 }
  page.on('websocket', socket => {
    sockets.count++
    socket.on('framesent', ({ payload }) => sent.push(String(payload)))
    socket.on('framereceived', ({ payload }) => {
      const message = decodeGameplayMessage(String(payload))
      if (message.kind !== 'snapshot') return
      try { view = readSnapshot(message) } catch { /* The stale catalog test sends these on purpose. */ }
    })
  })
  return { name, page, sent, sockets, view: () => view! }
}

/** Sign in like a person does and start a new character. */
async function join(browser: Browser, role: string, viewport: { width: number; height: number }): Promise<Player> {
  // The world outlives one test, so every run uses new accounts.
  const name = role.toLowerCase() + Date.now().toString(36)
  const context = await browser.newContext({ baseURL: 'https://127.0.0.1:4492', ignoreHTTPSErrors: true, viewport })
  await context.addInitScript(([key, save]) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, save)
  }, [RESOURCE_SAVE_KEY, localSave] as const)
  const player = watch(await context.newPage(), name)
  const { page } = player
  const { identifier, password } = await (await page.request.post('/account/' + name)).json()
  await page.goto('/online')
  await page.getByLabel('Username or email').first().fill(identifier)
  await page.getByLabel('Password', { exact: true }).first().fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.getByRole('button', { name: 'Enter the world' }).click()
  await page.getByRole('button', { name: 'Create character' }).click()
  await live(player)
  await expect(page.locator('.top-down-scene')).toHaveAttribute('data-render-ready', 'true')
  return player
}

/** Right-click a spot of the shared ground. */
async function clickGround({ page }: Player, [x, y]: Point2) {
  const [left, top] = await page.evaluate(([x, y]) => {
    const { x: left, y: top } = new DOMPoint(x, y).matrixTransform(document.querySelector<SVGGElement>('.top-down-scene > g')!.getScreenCTM()!)
    return [left, top] as const
  }, [x, y] as const)
  await page.mouse.click(left, top, { button: 'right' })
}

/** Walk any distance over the ground with routes that fit on the screen. */
async function travel(player: Player, goal: Point2) {
  const id = ownId(player)
  const { scouts } = player.view()
  for (let leg = 0; leg < 25; leg++) {
    const from = canonical(player, id)
    const left = distance(from, goal)
    if (left < .1) return
    const share = Math.min(1, 9 / left)
    let to: Point2 = [from[0] + (goal[0] - from[0]) * share, from[1] + (goal[1] - from[1]) * share]
    // A leg must not end on a Scout.
    if (share < 1) for (const { at } of scouts.values()) {
      if (at && Math.abs(to[0] - at[0]) < 5 && Math.abs(to[1] - at[1]) < 9) to = [at[0] + (to[0] < at[0] ? -5.5 : 5.5), to[1]]
    }
    await clickGround(player, to)
    await expect.poll(() => distance(canonical(player, id), to), { intervals: [50] }).toBeLessThan(.1)
  }
  throw Error('Destination was not reached')
}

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
    // A walk covers 2.4 m/s. Corrections may add a little, but nothing jumps, also through the aft door.
    expect(distance(at, before.at)).toBeLessThan((ms - before.ms) / 1000 * 2.4 * 1.5 + .06)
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
    expect([...kinds].filter(kind => !['enter', 'provision', 'move', 'walk-to', 'interact'].includes(kind))).toEqual([])
  }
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
    expect(new URL(page.url()).pathname).toBe('/online')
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
    await other.page.goto('/online')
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

  await test.step('signed out in another tab', async () => {
    const other = await page.context().newPage()
    await other.goto('/online')
    await other.getByRole('button', { name: 'Sign out', exact: true }).click()
    await expect(other.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
    await expect(notice).toContainText('Signed out')
    await frozen()
    expect(await status(player)).toBe('ended')
    await notice.getByRole('button', { name: 'Account' }).click()
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
  })
  expect(await page.evaluate(key => localStorage.getItem(key), RESOURCE_SAVE_KEY)).toBe(localSave)
})
