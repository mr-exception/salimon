import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test'
import { decodeGameplayCommand, decodeGameplayMessage, type GameplayResult } from '../../../core/src/gameplay-network/protocol.ts'
import type { Point2 } from '../../../core/src/movement/scout-geometry.ts'
import { minus } from '../../../core/src/movement/step.ts'
import { WALK_RADIUS_M } from '../../../core/src/movement/surface-physics.ts'
import { RESOURCE_SAVE_KEY } from '../../src/resourceCatalog.ts'
import { observeAudio } from '../audioCapture.ts'
import { objectAt } from '../../src/online/objects.ts'
import type { PublishedWorld } from '../../src/online/worlds.ts'
import { GROUND, readSnapshot, spotOf, type OnlineView } from '../../src/online/world.ts'

export const localSave = 'a local expedition that online play must not touch'

/** One browser with what Core really told it, next to what it draws. */
export interface Player {
  readonly name: string
  readonly page: Page
  /** The latest snapshot that arrived. */
  view(): OnlineView
  readonly sent: string[]
  /** What Core answered to requests. */
  readonly results: GameplayResult[]
  readonly sockets: { count: number }
  /** Clips that the page started so far, without their variant and file name. */
  heard(): Promise<string[]>
}

export const distance = (a: Point2, b: Point2) => Math.hypot(...minus(a, b))
export const status = ({ page }: Player) => page.locator('main').getAttribute('data-online-status')
export const live = ({ page }: Player) => expect(page.locator('main')).toHaveAttribute('data-online-status', 'live')
export const network = ({ page, name }: Player, value: object) => page.request.post('/network/' + name, { data: value })
export const server = ({ page }: Player, online: boolean) => page.request.post('/server/core', { data: { online } })
/** A world without any Scout or character of earlier tests. The landing zone has room for 16. */
export const freshWorld = async ({ request }: { request: APIRequestContext }) => {
  expect((await request.post('/server/core', { data: { fresh: true }, timeout: 60_000 })).ok()).toBe(true)
}
/** Let new characters begin on one of the approved planets. Core restarts with all of them. */
export const startIn = async ({ request }: { request: APIRequestContext }, { groundFrame }: PublishedWorld) => {
  expect((await request.post('/server/core', { data: { startIn: groundFrame.slice('planet:'.length) }, timeout: 60_000 })).ok()).toBe(true)
}
/** Move Core's clock forward, while it runs or while it is down. */
export async function time({ page }: Player, value: { advanceS: number } | { skipS: number }) {
  expect((await page.request.post('/server/core', { data: value, timeout: 60_000 })).ok()).toBe(true)
}
export const ownId = (player: Player) => player.view().self!.characterId

/** Where the page draws a character, or nothing while it does not. */
export async function drawn({ page }: Player, id: string): Promise<Point2 | undefined> {
  const position = await page.evaluate(id => document.querySelector<SVGElement>(`[data-character="${id}"]`)?.dataset.position, id)
  return position?.split(',').map(Number) as unknown as Point2 | undefined
}

/** Where Core says that a character is. */
export function canonical(player: Player, id: string): Point2 {
  const view = player.view(), spot = spotOf(view.characters.get(id)!.place, view)!
  expect(spot.space).toBe(GROUND)
  return spot.point
}

/** The picture comes to rest exactly where Core has the character. */
export const agrees = (player: Player, id: string) => expect.poll(async () => {
  const shown = await drawn(player, id)
  return shown && distance(shown, canonical(player, id))
}).toBeLessThan(.02)

export function watch(page: Page, name: string): Player {
  let view: OnlineView | undefined
  const sent: string[] = [], results: GameplayResult[] = [], sockets = { count: 0 }
  page.on('websocket', socket => {
    sockets.count++
    socket.on('framesent', ({ payload }) => sent.push(String(payload)))
    socket.on('framereceived', ({ payload }) => {
      const message = decodeGameplayMessage(String(payload))
      if (message.kind === 'receipt' && message.result) results.push(message.result)
      if (message.kind !== 'snapshot') return
      try { view = readSnapshot(message, view) } catch { /* The stale catalog test sends these on purpose. */ }
    })
  })
  return { name, page, sent, results, sockets, view: () => view!, heard: async () => [] }
}

/** Sign in like a person does and start a new character. */
export async function join(browser: Browser, role: string, viewport: { width: number; height: number }): Promise<Player> {
  const name = role.toLowerCase() + Date.now().toString(36)
  const context = await browser.newContext({ baseURL: 'https://127.0.0.1:4492', ignoreHTTPSErrors: true, viewport })
  await context.addInitScript(([key, save]) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, save)
  }, [RESOURCE_SAVE_KEY, localSave] as const)
  const page = await context.newPage(), records = await observeAudio(page)
  const player: Player = { ...watch(page, name), heard: async () =>
    (await records()).flatMap(record => record.op === 'start' ? [record.clip.replace(/(-\d)?-[\w-]{8}\.\w+$/, '')] : []) }
  const { identifier, password } = await (await page.request.post('/account/' + name)).json()
  await page.goto('/')
  await page.getByLabel('Username or email').first().fill(identifier)
  await page.getByLabel('Password', { exact: true }).first().fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.getByRole('button', { name: 'Enter the world' }).click()
  await page.getByRole('button', { name: 'Create character' }).click()
  await live(player)
  await expect(page.locator('.top-down-scene')).toHaveAttribute('data-render-ready', 'true')
  return player
}

/** Choose something in the menu of the HUD. */
export async function openFromMenu({ page }: Player, name: string) {
  await page.getByRole('button', { name: 'Menu', exact: true }).click()
  await page.getByRole('group', { name: 'Menu' }).getByRole('button', { name }).click()
}

/** Where a spot of the shared ground is on the screen, and whether no panel covers it there. */
const onScreen = ({ page }: Player, spot: Point2) => page.evaluate(([x, y]) => {
  const { x: left, y: top } = new DOMPoint(x, y).matrixTransform(document.querySelector<SVGGElement>('.top-down-scene > g')!.getScreenCTM()!)
  return { left, top, open: !!document.elementFromPoint(left, top)?.closest('.top-down-scene') }
}, spot)

/** Right-click a spot of the ground, or of the Scouts in flight. */
export async function clickGround(player: Player, spot: Point2) {
  // The page draws a snapshot a little after it arrives, and until then a click by somebody who just stood up does nothing.
  const id = ownId(player)
  if (player.view().characters.get(id)!.posture === 'standing') await expect(player.page.locator(`[data-character="${id}"]`)).toHaveAttribute('data-posture', 'standing')
  const { left, top } = await onScreen(player, spot)
  await player.page.mouse.click(left, top, { button: 'right' })
}

/** Core plans routes around Scouts and outcrops, not around people. Step past anyone in the way first. */
function aroundPeople(player: Player, from: Point2, to: Point2): Point2 {
  const length = distance(from, to), along: Point2 = [(to[0] - from[0]) / length, (to[1] - from[1]) / length]
  const view = player.view()
  for (const { id, place } of view.characters.values()) {
    const spot = id === ownId(player) ? undefined : spotOf(place, view)
    if (spot?.space !== GROUND) continue
    const [x, y] = minus(spot.point, from), ahead = x * along[0] + y * along[1], aside = x * along[1] - y * along[0]
    if (ahead <= 0 || ahead >= length || Math.abs(aside) >= 1) continue
    const side = aside < 0 ? 1.6 : -1.6
    return [spot.point[0] + side * along[1], spot.point[1] - side * along[0]]
  }
  return to
}

/** Whether a route can end here: on open ground, neither at a Scout, nor at an outcrop, nor where somebody else stands. */
export function free(player: Player, spot: Point2): boolean {
  const view = player.view(), { world, scouts, objects, characters, chart } = view
  if (world.ground.beyondWalking(chart, canonical(player, ownId(player)))(spot) > 0) return false
  for (const { id, place } of characters.values()) {
    const other = id === ownId(player) ? undefined : spotOf(place, view)
    if (other?.space === GROUND && distance(other.point, spot) < 1.2) return false
  }
  return [...scouts.values()].every(({ space, at }) => space !== GROUND || Math.abs(spot[0] - at[0]) >= 5 || Math.abs(spot[1] - at[1]) >= 9) &&
    [...objects.values()].every(({ deposit, place }) => !deposit || distance(place.point, spot) >= 2)
}

/** The nearest spot where a right-click walks. On a thing, such as the doorway of a Scout, it opens the menu of that thing.
 * One where nobody stands in the way comes first. */
function besideThings(player: Player, from: Point2, spot: Point2): Point2 {
  const view = player.view(), plain = (point: Point2) => !objectAt(view, { space: GROUND, point })
  if (plain(spot)) return spot
  const people = [...view.characters.values()].flatMap(({ id, place }) => {
    const other = id === ownId(player) ? undefined : spotOf(place, view)
    return other?.space === GROUND ? [other.point] : []
  })
  const passes = ([x, y]: Point2) => people.every(other => Math.max(Math.abs(x - other[0]), Math.abs(y - other[1])) > 2 * WALK_RADIUS_M + .04)
  let blocked: Point2 | undefined
  for (let radiusM = .2; radiusM < 3; radiusM += .2) {
    for (let turn = 0; turn < 16; turn++) {
      const beside: Point2 = [spot[0] + radiusM * Math.cos(turn * Math.PI / 8), spot[1] + radiusM * Math.sin(turn * Math.PI / 8)]
      if (![[0, 0], [.1, .1], [.1, -.1], [-.1, .1], [-.1, -.1]].every(([x, y]) => plain([beside[0] + x!, beside[1] + y!]))) continue
      if ([.25, .5, .75, 1].every(share => passes([from[0] + (beside[0] - from[0]) * share, from[1] + (beside[1] - from[1]) * share]))) return beside
      blocked ??= beside
    }
  }
  return blocked ?? spot
}

/** A click hits a spot only to the pixel. */
const reachedM = .12
/** Walk any distance over the ground with routes that fit on the screen. */
export async function travel(player: Player, goal: Point2) {
  const id = ownId(player)
  const { scouts } = player.view(), legs: string[] = []
  let last: Point2 | undefined, stuck = 0
  // In a small window the HUD leaves room for legs of 4 m only, and a landing zone is more than 100 m wide.
  for (let leg = 0; leg < 60; leg++) {
    // While the picture still follows the character, a click lands beside the spot that it was meant for.
    await agrees(player, id)
    const from = canonical(player, id)
    const left = distance(from, goal)
    if (left < reachedM) return
    // In the smallest window, 9 m to the east would click the inventory.
    const share = left < 8.5 ? 1 : 8 / left
    let to: Point2 = [from[0] + (goal[0] - from[0]) * share, from[1] + (goal[1] - from[1]) * share]
    // A leg must not end on a Scout or an outcrop.
    if (share < 1) {
      for (const { space, at } of scouts.values()) {
        if (space === GROUND && Math.abs(to[0] - at[0]) < 5 && Math.abs(to[1] - at[1]) < 9) to = [at[0] + (to[0] < at[0] ? -5.5 : 5.5), to[1]]
      }
      if (!free(player, to)) to = [[2.5, 0], [-2.5, 0], [0, 2.5], [0, -2.5]].map(([x, y]): Point2 => [to[0] + x!, to[1] + y!]).find(spot => free(player, spot)) ?? to
    }
    to = aroundPeople(player, from, to)
    // People have square outlines. Whoever stands against one steps back a little and passes it along one axis first.
    stuck = last && distance(last, from) < .02 ? stuck + 1 : 0
    const back = (axis: 0 | 1) => from[axis] + (from[axis] < goal[axis] ? -.3 : .3)
    if (stuck) to = stuck % 2 ? [goal[0], back(1)] : [back(0), goal[1]]
    last = from
    // In a small window the help at the bottom covers part of the ground.
    while (distance(from, to) > 2 && !(await onScreen(player, to)).open) to = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2]
    to = besideThings(player, from, to)
    const round = (spot: Point2) => spot.map(value => value.toFixed(2)).join()
    const people = [...player.view().characters.values()].filter(other => other.id !== id).map(({ place }) => spotOf(place, player.view())).map(spot => spot && round(spot.point)).join(' ')
    legs.push(`from ${round(from)} to ${round(to)}, others at ${people}`)
    const before = player.sent.length
    await clickGround(player, to)
    // Somebody in the way ends a route early. The next leg starts from there.
    await expect.poll(() => {
      const away = distance(canonical(player, id), to), self = player.view().self!
      const walk = player.sent.slice(before).map(decodeGameplayCommand).filter(({ intent }) => intent.kind === 'walk-to').at(-1)
      if (away < reachedM) return 'arrived'
      return walk && Number(self.lastProcessedInputSequence) >= Number(walk.sequence) && self.route === 'failed' ? 'stopped'
        : `${away} m left, ${self.route}, asked for ${JSON.stringify(walk)}`
    }, { intervals: [50] }).toMatch(/^(arrived|stopped)$/)
  }
  throw Error(`${player.name} did not reach ${goal}: ${legs.join('; ')}`)
}

/** How many of these items Core lets a character carry now. */
export const carried = (player: Player, itemId: string) => player.view().self!.cargo!.items[itemId] ?? 0

/** Work the nearest outcrop until the character carries enough. */
export async function gather(player: Player, itemId: string, name: string, count: number) {
  const { page } = player
  const start = canonical(player, ownId(player))
  const [at] = [...player.view().objects.values()].filter(({ deposit }) => deposit?.itemId === itemId && deposit.remaining > count)
    .map(({ place: { point } }) => point).sort((a, b) => distance(a, start) - distance(b, start))
  await travel(player, [at![0], at![1] + 1.4])
  await expect(page.getByLabel('Nearby interaction').getByRole('listitem').first()).toContainText('Gather ' + name)
  await page.keyboard.press('e')
  await expect(page.getByRole('progressbar', { name: 'Next item' })).toBeVisible()
  await expect.poll(() => carried(player, itemId)).toBeGreaterThanOrEqual(count)
  await page.screenshot({ path: test.info().outputPath(itemId + '-1280x800.png') })
  await page.getByRole('button', { name: 'Stop gathering' }).click()
  await expect(page.getByRole('progressbar', { name: 'Next item' })).toBeHidden()
  await expect(page.locator(`[data-item="${itemId}"]`)).toContainText(`× ${carried(player, itemId)}`)
}
