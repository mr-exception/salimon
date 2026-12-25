import { expect, test, type Browser, type Page } from '@playwright/test'
import type { GameplayIntent } from '../../core/src/gameplay-network/protocol.ts'
import type { Frame } from './gameplay-transport/harness.ts'

const walkMetresPerTick = 2.4 / 60
const slow = { delayMs: 120, jitterMs: 120, reorder: 'none' }

interface Player { readonly name: string; readonly page: Page; readonly characterId: string; readonly shipId: string }

const send = (page: Page, intent: GameplayIntent) => page.evaluate(value => window.harness.send(value), intent)
const act = async ({ page }: Player, action: 'open' | 'close' | 'sit' | 'stand' | 'enter-pod', targetId: string) =>
  (await send(page, { kind: 'interact', action, targetId })).status
const journal = (page: Page): Promise<Frame[]> => page.evaluate(() => [...window.harness.journal])
/** The journal holds the whole test, so only its end is copied out of the page. */
const latest = (page: Page): Promise<Frame> => page.evaluate(() => window.harness.journal.at(-1)!)
const seen = async (page: Page, id: string) => (await latest(page)).entities[id]
const network = (page: Page, name: string, value: Partial<typeof slow>) => page.request.post('/network/' + name, { data: value })

/** Open one browser client on its own authenticated session. */
async function open(browser: Browser, name: string) {
  const page = await (await browser.newContext({ baseURL: 'https://127.0.0.1:4491', ignoreHTTPSErrors: true })).newPage()
  await network(page, name, slow)
  await page.goto('/session/' + name)
  await page.evaluate(() => window.harness.connect())
  return page
}

async function join(browser: Browser, role: string): Promise<Player> {
  // The world outlives one test, so every run uses new accounts.
  const name = role + Date.now().toString(36)
  const page = await open(browser, name)
  const { result } = await send(page, { kind: 'provision' })
  expect((await send(page, { kind: 'enter' })).status).toBe('accepted')
  await page.waitForFunction(() => window.harness.journal.at(-1)?.self)
  return { name, page, characterId: result!.runId as string, shipId: result!.shipId as string }
}

/** Wait until the snapshot acknowledges the latest input, then return that snapshot. */
async function settled(page: Page) {
  await page.waitForFunction(() => window.harness.journal.at(-1)?.acknowledged === window.harness.sent)
  return latest(page)
}

/** Walk to a spot in the player's own Scout. */
async function walkTo({ page, shipId }: Player, x: number, y: number) {
  expect((await send(page, { kind: 'walk-to', frameId: 'ship:' + shipId, x, y })).status).toBe('accepted')
  await settled(page)
  await page.waitForFunction(() => window.harness.journal.at(-1)?.self?.route === 'arrived')
}

const boarded = ({ page, characterId, shipId }: Player) => page.waitForFunction(([id, frame]) =>
  window.harness.journal.at(-1)?.entities[id]?.frameId === frame, [characterId, 'ship:' + shipId] as const)

/** Both clients must report exactly the same positions for every tick that both received. */
async function agree(first: Player, second: Player) {
  const other = new Map((await journal(second.page)).map(frame => [frame.tick, frame]))
  const shared = (await journal(first.page)).filter(({ tick, self }) => self && other.get(tick)?.self)
  expect(shared.length).toBeGreaterThan(20)
  for (const { tick, entities } of shared) {
    for (const { characterId } of [first, second]) {
      expect(other.get(tick)!.entities[characterId], `tick ${tick}`).toEqual(entities[characterId])
    }
  }
}

/** Ticks only advance and no step is faster than walking, also across the aft door. */
function continuous(frames: readonly Frame[], characterId: string) {
  let travelled = 0
  const present = frames.filter(({ entities }) => entities[characterId])
  present.slice(1).forEach(({ tick, entities }, index) => {
    const before = present[index]!
    const [x, y] = entities[characterId]!.ground
    const [fromX, fromY] = before.entities[characterId]!.ground
    const metres = Math.hypot(x - fromX, y - fromY)
    expect(tick).toBeGreaterThanOrEqual(before.tick)
    expect(metres).toBeLessThanOrEqual((tick - before.tick) * walkMetresPerTick * 1.001 + 1e-5)
    travelled += metres
  })
  return travelled
}

/** A character that nothing moves keeps one exact position while simulation continues. */
async function still(viewer: Player, characterId: string) {
  const { tick, entities } = await latest(viewer.page)
  await viewer.page.waitForFunction(after => window.harness.journal.at(-1)!.tick > after, tick + 60)
  expect(await seen(viewer.page, characterId)).toEqual(entities[characterId])
}

test.afterEach(async ({ browser }) => { for (const context of browser.contexts()) await context.close() })

test('AC-1 AC-2 AC-3 two browsers share one world over a slow connection', async ({ browser }, info) => {
  const pilot = await join(browser, 'Pilot')
  const guest = await join(browser, 'Guest')
  const chair = pilot.shipId + ':cockpit', door = pilot.shipId + ':entry'
  // Characters of an earlier test can still be in their disconnect grace.
  const ours = [pilot, guest].flatMap(({ characterId, shipId }) => [characterId, shipId])
  const world = async (page: Page) => {
    const { entities } = await latest(page)
    return ours.map(id => entities[id])
  }
  for (const { page } of [pilot, guest]) await expect.poll(() => world(page)).not.toContain(undefined)

  // Requests beyond reach, in a wrong frame or without ownership change nothing.
  const before = await world(guest.page)
  expect(await act(guest, 'close', door)).toBe('rejected')
  expect(await act(guest, 'sit', chair)).toBe('rejected')
  expect(await act(pilot, 'sit', chair)).toBe('rejected')
  expect((await send(guest.page, { kind: 'walk-to', frameId: 'planet:elsewhere', x: 0, y: 0 })).status).toBe('rejected')
  expect(await world(guest.page)).toEqual(before)

  // The pilot walks from its landing point through the aft door with the keyboard.
  await pilot.page.keyboard.down('w')
  await boarded(pilot)
  await pilot.page.waitForTimeout(400)
  await pilot.page.keyboard.up('w')
  const inside = (await settled(pilot.page)).entities[pilot.characterId]!
  await expect.poll(() => seen(guest.page, pilot.characterId)).toEqual(inside)
  await agree(pilot, guest)
  for (const { page } of [pilot, guest]) {
    expect(continuous(await journal(page), pilot.characterId)).toBeGreaterThan(8)
    expect(await page.evaluate(() => window.harness.stale)).toBe(0)
  }
  await guest.page.screenshot({ path: info.outputPath('guest-sees-boarded-pilot.png') })

  await walkTo(pilot, 0, 4.6)
  expect(await act(pilot, 'close', door)).toBe('accepted')
  await expect.poll(async () => (await seen(guest.page, pilot.shipId))?.door).toBe('closed')
  await walkTo(pilot, 0.9, -3.6)
  expect(await act(pilot, 'sit', chair)).toBe('accepted')
  await expect.poll(async () => (await seen(guest.page, pilot.characterId))?.posture).toBe('seated')
  await pilot.page.screenshot({ path: info.outputPath('pilot-seated-door-closed.png') })

  // Losing the connection frees the chair and drops the held key.
  await pilot.page.keyboard.down('s')
  await settled(pilot.page)
  await pilot.page.close()
  await expect.poll(async () => (await seen(guest.page, pilot.characterId))?.posture).toBe('standing')
  await still(guest, pilot.characterId)

  const stood = (await seen(guest.page, pilot.characterId))!
  const page = await open(browser, pilot.name)
  const { result } = await send(page, { kind: 'enter' })
  expect(result?.kind).toBe('reconnected')
  await page.waitForFunction(() => window.harness.journal.at(-1)?.self)
  expect((await latest(page)).acknowledged).toBe('0')
  expect(await seen(page, pilot.characterId)).toEqual(stood)
})

test('AC-3 late snapshots never move a client back, and reordered input cannot move a character', async ({ browser }, info) => {
  const walker = await join(browser, 'Walker')
  const watcher = await join(browser, 'Watcher')
  for (const { page, name } of [walker, watcher]) await network(page, name, { delayMs: 60, jitterMs: 400, reorder: 'down' })
  await walker.page.keyboard.down('w')
  await boarded(walker)
  await walker.page.keyboard.up('w')
  const inside = (await settled(walker.page)).entities[walker.characterId]!
  await expect.poll(() => seen(watcher.page, walker.characterId)).toEqual(inside)
  for (const { page } of [walker, watcher]) {
    expect(await page.evaluate(() => window.harness.stale)).toBeGreaterThan(10)
    expect(continuous(await journal(page), walker.characterId)).toBeGreaterThan(8)
  }
  await agree(walker, watcher)
  await watcher.page.screenshot({ path: info.outputPath('watcher-after-reorder.png') })

  // Core ends a connection whose inputs arrive out of order. Its held input ends with it.
  await network(walker.page, walker.name, slow)
  await walker.page.keyboard.down('s')
  await settled(walker.page)
  await network(walker.page, walker.name, { reorder: 'up' })
  await walker.page.keyboard.down('d')
  await walker.page.keyboard.up('d')
  await expect.poll(() => walker.page.evaluate(() => window.harness.closed)).toBe(1008)
  await expect.poll(async () => {
    const { tick } = await latest(watcher.page)
    const positions = (await journal(watcher.page)).filter(frame => frame.tick > tick - 30)
      .map(({ entities }) => entities[walker.characterId]?.offsets)
    return new Set(positions).size
  }).toBe(1)
  await still(watcher, walker.characterId)

  const stopped = (await seen(watcher.page, walker.characterId))!
  await network(walker.page, walker.name, slow)
  await walker.page.keyboard.up('s')
  await walker.page.evaluate(() => window.harness.connect())
  expect((await send(walker.page, { kind: 'enter' })).result?.kind).toBe('reconnected')
  await walker.page.waitForFunction(() => window.harness.journal.at(-1)?.self)
  expect(await seen(walker.page, walker.characterId)).toEqual(stopped)
  await walker.page.keyboard.down('w')
  await expect.poll(async () => (await seen(watcher.page, walker.characterId))!.ground[1]).toBeLessThan(stopped.ground[1] - 0.5)
  await walker.page.keyboard.up('w')
})
