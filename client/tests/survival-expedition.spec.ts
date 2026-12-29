import { expect, test, type Locator, type Page } from '@playwright/test'
import { BENCH_ID, BENCH_WATTS, COUNTED_GEAR_INGREDIENTS, GEAR_RECIPES, validateBench } from '../src/gearBench.ts'
import { depositFromId, DEPOSIT_RULES } from '../src/planetDeposits.ts'
import { CORE_CAPACITY_J, CORE_INITIAL_RESERVE_J, CORE_MAX_WATTS, CORE_YIELD_J, validateCoreEnergy } from '../src/scoutEnergyCore.ts'
import { FABRICATOR_GRAMS, MARKER_KIT_ID, FABRICATOR_TICKS, FABRICATOR_WATTS, validateFabricator } from '../src/scoutFabricator.ts'
import { RESOURCE_SAVE_KEY, type ResourceSave } from '../src/resourceSession.ts'
import { WHOLE_CARGO_VERSION, WHOLE_ITEM_CATALOG } from '../src/resourceCatalog.ts'
import { SCOUT_RESOURCE_CONTAINER_ID } from '../src/scoutResourceContainer.ts'
import { LOCKER_CARGO_ID, LOCKER_MOUNT_ID } from '../src/scoutConstructionPlaytest.ts'
import { GEAR_DEFINITIONS, validateEquipment } from '../src/equipment.ts'
import { DRY_MASS_KG } from '../src/simulation.ts'
import { samplePlanetEnvironment } from '../src/planetEnvironment.ts'
import { localToSurface, surfaceRegion, surfaceToLocal, type SurfaceRegion } from '../src/surfaceCoordinates.ts'
import { resolveSurface } from '../src/surfaceSite.ts'
import { convertAnchor, point2, walkingFrames, type Anchor, type Point2, type WorldFrames } from '../src/topDownFrames.ts'
import { healthValue } from '../src/survival.ts'
import * as exact from '../src/exact.ts'
import { compareImages } from '../scripts/visual-comparison.ts'
import { origin, panel } from './fabricatorFixtures'
import { scene, walkBatchedTicks, walkTicks, walkTo } from './worldJourney'
import { observeAudio } from './audioCapture.ts'
import { observeCockpitTurn, retainCockpitTurn } from './cockpitTurnEvidence.ts'
import { installAtmosphereRecording, saveAtmosphereRecording } from './atmosphereEvidence.ts'

const player = (page: Page) => page.locator('[data-entity="person:player"]')
type SavedFuel = { readonly itemId: string; readonly generatedJ60: string }
type JourneySave = Omit<ResourceSave, 'coreFuel'> & { readonly coreFuel: readonly (SavedFuel | null)[] }
const read = (page: Page): Promise<JourneySave> => page.evaluate(key => {
  const raw = localStorage.getItem(key)
  if (raw === null) throw Error('Production expedition has no saved checkpoint')
  return JSON.parse(raw)
}, RESOURCE_SAVE_KEY)
const checkpoint = async (page: Page) => {
  // Use the real pause checkpoint. A synthetic pagehide would leave the
  // production audio scope suspended until the next document lifecycle event.
  const hud = page.getByLabel('Survival condition')
  await hud.getByRole('button', { name: 'Pause [P]', exact: true }).click()
  const save = await read(page)
  await hud.getByRole('button', { name: 'Resume [P]', exact: true }).click()
  return save
}
const shipPath = [[0, 4.7], [0, 2], [0, .45], [1.35, .45], [1.35, -1.65], [0, -1.65], [0, -3.1]]
const mineral = 'source:landing:mineral:01'
const biomass = 'source:landing:biology:01'
const approachPath = [[-2, 3], [-2, 7]]
const depositId = 'source:deposit:v1:vesper:263916104a5852c0:1:1:-4:0:3'
const radModule = 'module:radiation:t1'
const mineralGrams = WHOLE_ITEM_CATALOG.mineral!.gramsPerItem
const biomassGrams = WHOLE_ITEM_CATALOG.biomass!.gramsPerItem
const moduleGrams = GEAR_DEFINITIONS[radModule]!.grams
const benchTicks = GEAR_RECIPES[radModule]!.ticks
const fuelYieldJ60 = mineralGrams * CORE_YIELD_J.mineral! * 60
const fuelTicks = fuelYieldJ60 / CORE_MAX_WATTS
const storageStock = (save: JourneySave) => save.stores[SCOUT_RESOURCE_CONTAINER_ID]!.items
const generatedDeposit = () => {
  const { id, resourceId, remainingGrams } = depositFromId(depositId).initial
  expect(resourceId).toBe('mineral')
  return { id, resourceId, remainingCount: Math.floor(remainingGrams / mineralGrams) }
}

function conserve(save: JourneySave) {
  expect(save.catalogVersion).toBe(WHOLE_CARGO_VERSION)
  expect(save.itemDefinitions).toEqual(WHOLE_ITEM_CATALOG)
  expect(save.inventory.quantities).toEqual({})
  expect(save.inventory.capacityGrams).toBe(10_000)
  expect(save.inventory.capacitySlots).toBe(12)
  // This journey does not construct, repair, upgrade, or deploy the claimed kit.
  expect(save.lockerBuild).toEqual({ placed: false, completedTicks: 0 })
  expect(save.toolUpgrades).toBeUndefined()
  expect(save.bench.repairs).toBeUndefined()
  expect(save.bench.job?.repair).toBeUndefined()
  expect(save.deployedMarkers).toEqual([])
  expect(Object.keys(save.stores).sort()).toEqual([SCOUT_RESOURCE_CONTAINER_ID, LOCKER_MOUNT_ID, LOCKER_CARGO_ID].sort())
  expect(save.stores[LOCKER_MOUNT_ID]!.items).toEqual({})
  expect(save.stores[LOCKER_CARGO_ID]!.items).toEqual({})
  expect(save.stores[SCOUT_RESOURCE_CONTAINER_ID]).toMatchObject({
    id: SCOUT_RESOURCE_CONTAINER_ID, shipId: 'ship:scout', capacityGrams: 50_000, capacitySlots: 12,
  })
  const equipment = validateEquipment(save.inventory.equipment)
  expect(equipment.sharedStorage).toBe(true)
  expect(new Set(equipment.instances.map(item => item.id)).size).toBe(equipment.instances.length)
  const bench = validateBench(save.bench)
  const fab = validateFabricator(save.fabricator)
  expect(fab.otherSpentJ60).toBe(0)
  expect(COUNTED_GEAR_INGREDIENTS[radModule]).toEqual({ mineral: 1 })
  expect(Object.keys(bench.completed).every(id => id === radModule)).toBe(true)
  if (bench.job) expect(bench.job.recipeId).toBe(radModule)
  // Sparse balances omit zero entries; the maps and all authored sources are required.
  const counts = (entries: Readonly<Record<string, number>>, allowed: readonly string[]) => {
    expect(Object.getPrototypeOf(entries)).toBe(Object.prototype)
    for (const [id, count] of Object.entries(entries)) {
      expect(allowed).toContain(id)
      expect(Number.isSafeInteger(count) && count > 0, `${id}: positive whole count`).toBe(true)
    }
  }
  counts(save.inventory.items, ['mineral', 'biomass', MARKER_KIT_ID])
  expect(fab.claimed).toBe(save.inventory.items[MARKER_KIT_ID] ?? 0)
  const storedGrams = { mineral: 0, biomass: 0 }
  for (const store of Object.values(save.stores)) {
    expect(store.quantities).toEqual({})
    counts(store.items!, ['mineral', 'biomass'])
    storedGrams.mineral += (store.items!.mineral ?? 0) * mineralGrams
    storedGrams.biomass += (store.items!.biomass ?? 0) * biomassGrams
  }

  expect(Array.isArray(save.coreFuel)).toBe(true)
  expect(save.coreFuel).toHaveLength(5)
  expect(save.coreFuel.slice(1)).toEqual([null, null, null, null])
  const position1 = save.coreFuel[0]
  let activeJ60 = 0
  if (position1 !== null) {
    if (position1 === undefined) throw Error('Missing Core position 1')
    expect(position1).toEqual({ itemId: 'mineral', generatedJ60: expect.stringMatching(/^(0|[1-9]\d*)$/) })
    activeJ60 = Number(position1.generatedJ60)
    expect(activeJ60).toBeLessThan(fuelYieldJ60)
    expect(activeJ60 % CORE_MAX_WATTS).toBe(0)
  }
  counts(save.convertedGrams, ['mineral'])
  const converted = save.convertedGrams.mineral ?? 0
  expect([0, mineralGrams]).toContain(converted)
  if (position1 !== null) expect(converted).toBe(0)
  const sourceBaseline = [
    { id: mineral, resourceId: 'mineral', remainingCount: 60 },
    { id: biomass, resourceId: 'biomass', remainingCount: 30 },
  ]
  if (Object.hasOwn(save.sources, depositId)) sourceBaseline.push(generatedDeposit())
  expect(Object.keys(save.sources).sort()).toEqual(sourceBaseline.map(source => source.id).sort())
  const minedGrams = { mineral: 0, biomass: 0 }
  for (const source of sourceBaseline) {
    const actual = save.sources[source.id]!
    const count = actual.remainingCount!
    expect(actual).toEqual({ id: source.id, resourceId: source.resourceId, remainingCount: count })
    expect(Number.isSafeInteger(count) && count >= 0 && count <= source.remainingCount, source.id).toBe(true)
    const id = source.resourceId as keyof typeof minedGrams
    minedGrams[id] += (source.remainingCount - count) * WHOLE_ITEM_CATALOG[id]!.gramsPerItem
  }
  const fabricatedGrams = ((save.inventory.items[MARKER_KIT_ID] ?? 0) + (fab.tray?.count ?? 0)) * FABRICATOR_GRAMS
    + (fab.job ? fab.job.reservedGrams : 0)
  const benchCompleted = bench.completed[radModule] ?? 0
  const benchGrams = (benchCompleted + (bench.job ? 1 : 0)) * mineralGrams
  expect(minedGrams.mineral).toBe((save.inventory.items.mineral ?? 0) * mineralGrams + storedGrams.mineral
    + converted + (position1 === null ? 0 : mineralGrams) + fabricatedGrams + benchGrams)
  expect(minedGrams.biomass).toBe((save.inventory.items.biomass ?? 0) * biomassGrams + storedGrams.biomass)
  const core = validateCoreEnergy(save.core)
  expect(core.conversionBudgetJ60).toBe(0)
  expect(core.reserveJ60 + core.spentJ60).toBe(CORE_INITIAL_RESERVE_J * 60 + converted * CORE_YIELD_J.mineral! * 60 + activeJ60)
  const fabPaidTicks = fab.completed * FABRICATOR_TICKS + (fab.job ? FABRICATOR_TICKS - fab.job.remainingTicks : 0)
  const benchPaidTicks = benchCompleted * benchTicks + (bench.job ? benchTicks - bench.job.remainingTicks : 0)
  expect(core.spentJ60).toBe(fabPaidTicks * FABRICATOR_WATTS + benchPaidTicks * BENCH_WATTS)
}

async function dockedInventory(dialog: Locator, title: string) {
  const module = dialog.getByRole('region', { name: title, exact: true })
  const carried = dialog.getByRole('region', { name: 'Your Inventory', exact: true })
  await expect(module).toBeVisible()
  await expect(carried).toBeVisible()
  const left = (await module.boundingBox())!, right = (await carried.boundingBox())!
  expect(right.x - left.x - left.width).toBeGreaterThan(0)
  return { module, carried }
}

async function openConsole(page: Page, id: string, title: string) {
  await page.locator(`[data-entity="${id}"]`).click({ button: 'right' })
  await page.getByRole('menuitem', { name: `Use ${title}`, exact: true }).click()
  const dialog = panel(page, title)
  await expect.poll(async () => { await page.clock.runFor(32); return dialog.isVisible() }).toBe(true)
  await dockedInventory(dialog, title)
  return dialog
}

const openBench = (page: Page) => openConsole(page, BENCH_ID, 'Gear Crafting Bench')

async function openFabricator(page: Page) {
  await expect(page.locator('[data-prompt]')).toContainText('Fabricator')
  await page.keyboard.press('e')
  const dialog = panel(page)
  await dockedInventory(dialog, 'Fabricator')
  return dialog
}

async function surfaceAnchor(entity: Locator): Promise<Anchor> {
  const { position, frame, chart } = await entity.evaluate(node => ({
    position: node.getAttribute('data-position'), frame: node.getAttribute('data-frame'),
    chart: node.getAttribute('data-surface-chart'),
  }))
  const xy = position?.split(',').filter(value => value.trim() !== '').map(Number)
  if (frame !== 'planet:fixture' || xy?.length !== 2 || !xy.every(Number.isFinite)) {
    throw Error(`Missing live surface anchor: ${frame} ${position}`)
  }
  return { frame, point: point2(xy[0]!, xy[1]!), ...(chart ? { chart: JSON.parse(chart) as SurfaceRegion } : {}) }
}

function landedWalker(page: Page, surface: ResourceSave['scout']['surface']) {
  const landed = resolveSurface(surface).frames
  const landingChart = surfaceRegion(surface, surface.definition)
  const liveFrames = (anchor: Anchor) => anchor.chart ? walkingFrames(landed, landingChart, anchor.chart) : landed
  const inScout = (anchor: Anchor, frames: WorldFrames): Point2 => {
    const [x, y] = convertAnchor(anchor, 'ship:scout', frames).point.offsetM
    return [x, y]
  }
  return {
    async depositPosition(source: Locator) {
      const anchor = await surfaceAnchor(source)
      // Uncharted walking uses the landing chart. The live deposit either
      // already uses that chart, or must be projected from its own chart.
      const xy = anchor.point.offsetM.slice(0, 2) as [number, number]
      const chart = anchor.chart
      if (!chart) throw Error('Generated deposit has no rendered surface chart')
      const local = chart.id === landingChart.id ? xy : surfaceToLocal(localToSurface(chart, xy), landingChart)
      return inScout({ frame: anchor.frame, point: point2(...local) }, landed)
    },
    async walk(target: Point2, reach = .075) {
      for (let segment = 0; segment < 140; segment++) {
        const anchor = await surfaceAnchor(player(page))
        const [x, y] = inScout(anchor, liveFrames(anchor))
        // Waypoints originate in the landing chart. Update both point and
        // keyboard heading if the live walking chart crosses a cell boundary.
        const goal = convertAnchor({ frame: 'ship:scout', point: point2(...target) }, 'planet:fixture', landed)
        const [gx, gy] = inScout({ ...goal, chart: landingChart }, liveFrames(anchor))
        const dx = gx - x, dy = gy - y, distance = Math.hypot(dx, dy)
        if (distance < reach) return distance
        const keys = [...(Math.abs(dx) > .035 ? [dx > 0 ? 'd' : 'a'] : []), ...(Math.abs(dy) > .035 ? [dy > 0 ? 's' : 'w'] : [])]
        await walkTicks(page, keys, Math.max(1, Math.min(12, Math.floor((distance - reach) / .04))))
      }
      throw Error(`Could not reach ${target} from live anchor ${await player(page).getAttribute('data-position')}`)
    },
  }
}

test.use({ actionTimeout: 10_000, trace: { mode: 'on', snapshots: false, screenshots: false, sources: true } })

test('H10-922 fresh production expedition from main menu through terminal recovery (H01-976)', async ({ page }, info) => {
  test.setTimeout(process.env.SALIMON_SLOW_BROWSER === '1' ? 1_200_000 : 600_000)
  const epoch = new Date('2026-11-04T00:00:00Z')
  await installAtmosphereRecording(page)
  const audio = await observeAudio(page)
  const performance = await page.context().newCDPSession(page)
  await performance.send('Performance.enable')
  const measurements: Record<string, unknown> = {}
  const stages: Record<string, JourneySave> = {}
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  const record = async (stage: string, savePosition = false) => {
    const save = await (savePosition ? checkpoint(page) : read(page))
    stages[stage] = save
    conserve(save)
    return save
  }
  const capture = async (label: string) => {
    await page.evaluate(async () => {
      await document.fonts.ready
      await Promise.all([...document.querySelectorAll('svg image')].map(async element => {
        const url = element.getAttribute('href')
        if (!url) return
        const bitmap = new Image()
        bitmap.src = url
        await bitmap.decode()
      }))
    })
    const { metrics } = await performance.send('Performance.getMetrics')
    const measured = Object.fromEntries(metrics.filter(metric =>
      ['Timestamp', 'TaskDuration', 'LayoutDuration', 'ScriptDuration', 'JSHeapUsedSize', 'Nodes'].includes(metric.name))
      .map(metric => [metric.name, metric.value]))
    const artwork = await page.evaluate(() => document.querySelector('.top-down-scene')?.getAttribute('data-art-resources'))
    measurements[label] = { ...measured, artwork: artwork ? JSON.parse(artwork) : null }
    expect(measured.JSHeapUsedSize).toBeGreaterThan(0)
    const original = await page.screenshot({ animations: 'disabled', path: info.outputPath(`${label}.png`) })
    const repeat = await page.screenshot({ animations: 'disabled', path: info.outputPath(`${label}-repeat.png`) })
    expect(compareImages(original, repeat).pass, label).toBe(true)
    return original
  }
  const main = page.locator('main')
  const pano = page.getByRole('region', { name: 'Panoramic navigation' })
  const ship = async () => JSON.parse((await main.getAttribute('data-ship'))!) as ResourceSave['scout']['ship']
  const checkPayload = async (grams: number) => expect((await ship()).massKg).toBe(DRY_MASS_KG + grams / 1000)
  const openCockpit = async () => {
    await page.getByRole('button', { name: 'Use cockpit', exact: true }).click()
    await page.clock.runFor(64)
    await expect(pano).toBeVisible()
  }
  const exitCockpit = async () => {
    await page.getByRole('button', { name: 'Exit cockpit' }).click()
    await page.clock.runFor(32)
    await expect(pano).toHaveCount(0)
  }
  const advance = async (ms: number) => {
    // Stay below the production clock's 250 ms admitted-frame limit.
    for (let elapsed = 0; elapsed < ms; elapsed += 200) await page.clock.fastForward(Math.min(ms - elapsed, 200))
  }
  const selectContact = async (name: string) => {
    await page.getByRole('button', { name: /Contacts \(C\)/ }).click()
    await page.getByRole('button', { name, exact: true }).click()
    await page.keyboard.press('Escape')
  }
  const refresh = async () => {
    await page.reload()
    await expect.poll(async () => { await page.clock.runFor(32); return page.locator('.top-down-scene').getAttribute('data-render-ready') }).toBe('true')
  }
  try {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await page.clock.install({ time: epoch })
    await page.clock.pauseAt(new Date(epoch.getTime() + 1000))
    // Deliberately request legacy development switches against the shipping build.
    await page.goto(origin + '/?flightFixture&powerFixture&view=interior')
    const menu = page.getByRole('navigation', { name: 'Main menu' })
    await expect(menu.getByRole('button', { name: 'Continue', exact: true })).toBeDisabled()
    await menu.getByRole('button', { name: 'Settings', exact: true }).press('Enter')
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
    await settings.getByText('Accessibility', { exact: true }).press('Enter')
    const motion = settings.getByRole('checkbox', { name: 'Reduce motion' })
    await motion.press('Space')
    await expect(motion).toBeChecked()
    await page.keyboard.press('Escape')
    await expect(menu.getByRole('button', { name: 'Settings', exact: true })).toBeFocused()
    await expect(page.locator('.expedition-menu')).toHaveAttribute('data-interface-motion', 'off')
    await page.getByRole('img', { name: 'Salimon: Echoes of Absenat', exact: true }).evaluate(image => (image as HTMLImageElement).decode())
    await capture('main-menu')
    await menu.getByRole('button', { name: 'New journey', exact: true }).press('Enter')
    await expect.poll(async () => { await page.clock.runFor(32); return scene(page).getAttribute('data-render-ready') }).toBe('true')
    await expect(page.locator('.power-fixture')).toHaveCount(0)
    await expect(player(page)).toHaveAttribute('data-frame', 'planet:fixture')
    await expect(page.getByRole('complementary', { name: 'First-use guidance', exact: true })).toBeVisible()
    await capture('first-use')
    const start = await record('fresh', true)
    expect([mineralGrams, biomassGrams]).toEqual([1000, 500])
    expect(start.inventory.items).toEqual({})
    expect(storageStock(start)).toEqual({})
    expect(start.coreFuel).toEqual([null, null, null, null, null])
    expect(start.core.reserveJ60).toBe(CORE_INITIAL_RESERVE_J * 60)
    expect(samplePlanetEnvironment(start.scout.surface, start.scout.surface.definition).safeStartingRegion).toBe(true)
    const starter = start.inventory.equipment!.instances
    expect(starter.map(item => item.location.kind)).toEqual(['equipped', 'installed'])
    for (const point of approachPath) await walkTo(page, point, 'planet:fixture', true)
    for (const point of [[0, 7], ...shipPath]) await walkTo(page, point, 'ship:scout', true)
    await scene(page).focus()
    await page.keyboard.press('Shift')
    await expect.poll(async () => (await audio()).some(event =>
      event.op === 'start' && /^scout-ventilation-/.test(event.clip) && event.rms > 0),
    { message: 'A trusted cockpit approach starts the real Scout ventilation audio' }).toBe(true)
    await openCockpit()
    await selectContact('Vesper Moon')
    await expect(page.getByText('Planetary environment · Gear warning', { exact: true })).toBeVisible()
    await expect(pano.locator('.selected-contact')).toHaveCSS('animation-name', 'none')
    await capture('starter-scans-hazardous-moon')
    await exitCockpit()
    for (const point of [...shipPath.slice(0, -1).reverse(), [0, 7]]) await walkTo(page, point, 'ship:scout', true)
    for (const point of [...[...approachPath].reverse(), [-6, 3]]) await walkTo(page, point, 'planet:fixture', true)
    expect((await record('scanned', true)).inventory.equipment).toEqual(start.inventory.equipment)

    await scene(page).focus()
    await walkTicks(page, 'w', 75); await walkTicks(page, 'a', 25)
    await page.getByRole('button', { name: 'Equip gathering tool' }).click()
    await page.keyboard.press('e')
    await expect(page.getByLabel('Resource inventory')).toHaveAttribute('data-gathering', mineral)
    await walkTicks(page, [], 59)
    expect((await record('mineral-before-first-item')).inventory.items).toEqual({})
    await expect(page.locator('[data-source-summary]')).toContainText('60 items remaining')
    await walkTicks(page, [], 1)
    const firstMineral = await record('first-whole-mineral')
    expect(firstMineral.inventory.items).toEqual({ mineral: 1 })
    expect(firstMineral.sources[mineral]!.remainingCount).toBe(59)
    // One item for fuel and one for each of the two bench jobs and the Fabricator.
    await walkBatchedTicks(page, [], 180)
    await page.keyboard.press('Escape')
    await walkTo(page, [-5, 4.5], 'planet:fixture', true)
    await page.locator(`[data-entity="${biomass}"]`).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Gather / Mine', exact: true }).click()
    const gathering = page.getByLabel('Resource inventory')
    await expect.poll(async () => { await page.clock.runFor(16); return gathering.getAttribute('data-gathering') }).toBe(biomass)
    await walkTicks(page, [], 120)
    await page.keyboard.press('Escape')
    const authored = await record('gathered')
    expect(authored.inventory.items).toEqual({ mineral: 4, biomass: 4 })
    expect(authored.sources[mineral]!.remainingCount).toBe(56)
    expect(authored.sources[biomass]!.remainingCount).toBe(26)

    for (const point of [[-2, 4.5], [-2, 7]]) await walkTo(page, point, 'planet:fixture', true)
    // Use the cargo-bay approach from the planetary journey, outside door reach.
    for (const point of [[0, 7], [.5, 3.7]]) await walkTo(page, point, 'ship:scout', true)
    const loadedPayload = starter.reduce((grams, item) => grams + GEAR_DEFINITIONS[item.definitionId]!.grams, 0)
      + 4 * mineralGrams + 4 * biomassGrams
    await checkPayload(loadedPayload)
    await expect(page.locator('[data-prompt]')).toContainText('Scout Storage')
    await page.keyboard.press('e')
    const storage = panel(page, 'Scout Storage')
    const { module: cabinetStock, carried } = await dockedInventory(storage, 'Scout Storage')
    await expect(cabinetStock.getByText('0 / 50000 g · 0 / 12 slots')).toBeVisible()
    await carried.getByLabel('Banded mineral quantity').fill('3')
    await carried.getByRole('button', { name: 'Store 3 Banded mineral' }).click()
    await expect(storage.getByRole('button', { name: 'Confirm store' })).toBeFocused()
    expect(storageStock(await read(page))).toEqual({})
    await storage.getByRole('button', { name: 'Confirm store' }).click()
    const stowed = await record('cargo-stowed')
    expect(stowed.inventory.items).toEqual({ mineral: 1, biomass: 4 })
    expect(storageStock(stowed)).toEqual({ mineral: 3 })
    await cabinetStock.getByRole('button', { name: 'Take 1 Banded mineral' }).click()
    await storage.getByRole('button', { name: 'Confirm take' }).click()
    const retrieved = await record('cargo-retrieved')
    expect(retrieved.inventory.items).toEqual({ mineral: 2, biomass: 4 })
    expect(storageStock(retrieved)).toEqual({ mineral: 2 })
    await page.keyboard.press('Escape')

    for (const point of [[0, 3], [0, 2], [.65, 1.8]]) await walkTo(page, point, 'ship:scout', true)
    const core = await openConsole(page, 'scout:core', 'Energy Core')
    await core.getByLabel('Fuel item').selectOption('mineral')
    await core.getByRole('button', { name: 'Load position 1', exact: true }).click()
    await expect(core.getByRole('button', { name: 'Withdraw position 1', exact: true })).toBeVisible()
    const loaded = await record('fueled')
    expect(loaded.inventory.items).toEqual({ mineral: 1, biomass: 4 })
    expect(storageStock(loaded)).toEqual(storageStock(retrieved))
    expect(loaded.coreFuel[0]).toEqual({ itemId: 'mineral', generatedJ60: '0' })
    expect(loaded.core.reserveJ60).toBe(start.core.reserveJ60)
    await walkTicks(page, [], 1)
    const partial = await record('fuel-active')
    expect(partial.coreFuel[0]).toEqual({ itemId: 'mineral', generatedJ60: String(CORE_MAX_WATTS) })
    expect(partial.core.reserveJ60 - loaded.core.reserveJ60).toBe(CORE_MAX_WATTS)
    expect(partial.convertedGrams).toEqual({})
    await expect(core.getByRole('progressbar', { name: 'Position 1 conversion' })).toBeVisible()
    await expect(core.getByRole('button', { name: 'Withdraw position 1', exact: true })).toHaveCount(0)
    await checkPayload(loadedPayload)
    await page.keyboard.press('Escape')

    await walkTo(page, [.87, 1.15], 'ship:scout', true)
    const bench = await openBench(page)
    await bench.getByLabel('Equipment recipe').selectOption(radModule)
    await expect(bench.getByText('Banded mineral: 1 required, 3 available', { exact: true })).toBeVisible()
    await bench.getByRole('button', { name: 'Start gear crafting' }).click()
    await expect(bench.locator('[data-bench-status]')).toContainText('Powered')
    const benchStarted = await record('bench-reserved')
    expect(benchStarted.inventory.items).toEqual({ biomass: 4 })
    expect(storageStock(benchStarted)).toEqual({ mineral: 2 })
    expect(benchStarted.bench.job).toEqual({ id: 1, recipeId: radModule, remainingTicks: benchTicks, powerPaused: false })
    await page.keyboard.press('Escape')
    for (const point of [[0, 1.15], [0, 3.9], [-.7, 3.9]]) await walkTo(page, point, 'ship:scout', true)
    const fab = await openFabricator(page)
    await expect(fab.getByText('2 × Banded mineral across carried inventory and authorized Scout storage')).toBeVisible()
    await fab.getByRole('button', { name: 'Start fabrication' }).click()
    const concurrent = await record('both-consumers')
    expect(concurrent.bench.job).toMatchObject({ id: benchStarted.bench.job!.id, recipeId: radModule, powerPaused: false })
    expect(concurrent.fabricator.job).toEqual({ id: 1, recipeId: MARKER_KIT_ID, reservedGrams: FABRICATOR_GRAMS, remainingTicks: FABRICATOR_TICKS, powerPaused: false })
    expect(concurrent.inventory.items).toEqual(benchStarted.inventory.items)
    expect(storageStock(concurrent)).toEqual({ mineral: 1 })
    await walkTicks(page, [], 60)
    const bothPaid = await record('both-paid')
    expect(concurrent.bench.job!.remainingTicks - bothPaid.bench.job!.remainingTicks).toBe(60)
    expect(concurrent.fabricator.job!.remainingTicks - bothPaid.fabricator.job!.remainingTicks).toBe(60)
    const concurrentSpent = (BENCH_WATTS + FABRICATOR_WATTS) * 60
    expect(bothPaid.core.spentJ60 - concurrent.core.spentJ60).toBe(concurrentSpent)
    expect(bothPaid.core.reserveJ60 - concurrent.core.reserveJ60).toBe(60 * CORE_MAX_WATTS - concurrentSpent)
    await checkPayload(loadedPayload)

    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Pause [P]', exact: true }).click()
    const paused = await record('production-paused')
    expect(paused.fabricator).toEqual(bothPaid.fabricator)
    expect(paused.bench).toEqual(bothPaid.bench)
    expect(paused.coreFuel).toEqual(bothPaid.coreFuel)
    await page.clock.runFor(1000)
    expect(await read(page)).toEqual(paused)
    await page.getByRole('button', { name: 'Resume [P]', exact: true }).click()
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    const hidden = await record('production-hidden')
    expect(hidden.fabricator).toEqual(paused.fabricator)
    expect(hidden.bench).toEqual(paused.bench)
    expect(hidden.coreFuel).toEqual(paused.coreFuel)
    await page.clock.runFor(1000)
    expect(await read(page)).toEqual(hidden)
    await page.evaluate(() => {
      Reflect.deleteProperty(document, 'hidden')
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await advance(20_000)
    const ready = await record('both-outputs-ready')
    const fabJobId = concurrent.fabricator.job!.id
    const benchJobId = concurrent.bench.job!.id
    expect(ready.fabricator.tray).toEqual({ jobId: fabJobId, itemId: MARKER_KIT_ID, count: 1 })
    expect(ready.bench.tray).toEqual({ jobId: benchJobId, recipeId: radModule })
    expect(ready.inventory.items).toEqual({ biomass: 4 })
    expect(ready.inventory.equipment).toEqual(start.inventory.equipment)
    const initialWorkJ60 = FABRICATOR_TICKS * FABRICATOR_WATTS + benchTicks * BENCH_WATTS
    expect(ready.core.spentJ60).toBe(initialWorkJ60)
    const benchMaterialLoss = mineralGrams - moduleGrams
    await checkPayload(loadedPayload - benchMaterialLoss)
    await openFabricator(page)
    await expect(fab.getByRole('button', { name: 'Start fabrication' })).toHaveAttribute('aria-disabled', 'true')
    await fab.getByRole('button', { name: 'Claim output' }).click()
    const markerClaimed = await record('marker-claimed')
    expect(markerClaimed.fabricator).toMatchObject({ completed: fabJobId, claimed: fabJobId, tray: null })
    expect(markerClaimed.inventory.items).toEqual({ biomass: 4, [MARKER_KIT_ID]: 1 })
    await expect(fab.getByRole('button', { name: 'Claim output' })).toHaveCount(0)
    await page.keyboard.press('Escape')
    for (const point of [[0, 3.9], [0, 1.15], [.87, 1.15]]) await walkTo(page, point, 'ship:scout', true)
    await openBench(page)
    await expect(bench.getByRole('button', { name: 'Start gear crafting' })).toHaveAttribute('aria-disabled', 'true')
    await bench.getByRole('button', { name: 'Claim equipment' }).click()
    const claimed = await record('claimed')
    const gearId = `gear:${start.inventory.equipment!.generation}:bench-${benchJobId}`
    const claim = { jobId: benchJobId, gearId, recipeId: radModule }
    expect(claimed.bench.tray).toBeNull()
    expect(claimed.bench.claims).toEqual([claim])
    expect(claimed.inventory.equipment!.instances.find(item => item.id === claim.gearId)).toEqual({
      id: claim.gearId, definitionId: radModule, remaining: '1000/1', location: { kind: 'inventory' },
    })
    await expect(bench.getByRole('button', { name: 'Claim equipment' })).toHaveCount(0)
    await page.keyboard.press('Escape')
    for (const point of [[0, 3], [.5, 4.25]]) await walkTo(page, point, 'ship:scout', true)
    const cabinet = (await page.locator('[data-entity="scout:storage"]').boundingBox())!
    await page.mouse.click(cabinet.x + cabinet.width / 2, cabinet.y + cabinet.height / 2, { button: 'right' })
    await page.getByRole('menuitem', { name: /Manage equipment and storage/ }).click()
    const gear = panel(page, 'Equipment and storage')
    await expect.poll(async () => { await page.clock.runFor(32); return gear.isVisible() }).toBe(true)
    const newModule = gear.locator(`[data-gear-id="${claim.gearId}"]`)
    const confirmEquipment = gear.getByRole('button', { name: 'Confirm equipment change' })
    await newModule.getByRole('button', { name: 'Store module' }).click()
    await confirmEquipment.click()
    expect((await record('stored')).inventory.equipment!.instances.find(item => item.id === claim.gearId)?.location.kind).toBe('module-storage')
    await newModule.getByRole('button', { name: 'Install in slot 2' }).click()
    await confirmEquipment.click()
    expect((await record('installed')).inventory.equipment!.instances.find(item => item.id === claim.gearId)?.location)
      .toEqual({ kind: 'installed', suitId: starter[0]!.id, slot: 1 })
    await page.keyboard.press('Escape')
    const installedArt = player(page).locator(`[data-character-module="${radModule}"]`)
    await expect(installedArt).toHaveCount(1)

    // Finish the counted item on the ground. The H01 maneuver locks its
    // entry mass; an unfinished item may otherwise retire during flight.
    const beforeFinish = await record('fuel-still-in-conversion')
    expect(beforeFinish.coreFuel[0]).toMatchObject({ itemId: 'mineral' })
    const alreadyGenerated = Number(beforeFinish.coreFuel[0]!.generatedJ60)
    const remainingFuelTicks = fuelTicks - alreadyGenerated / CORE_MAX_WATTS
    expect(remainingFuelTicks).toBeGreaterThan(1)
    await walkBatchedTicks(page, [], remainingFuelTicks - 1)
    const finalActive = await record('fuel-before-retirement')
    expect(finalActive.coreFuel[0]).toEqual({ itemId: 'mineral', generatedJ60: String(fuelYieldJ60 - CORE_MAX_WATTS) })
    expect(finalActive.core.reserveJ60).toBe(CORE_INITIAL_RESERVE_J * 60 + fuelYieldJ60 - CORE_MAX_WATTS - initialWorkJ60)
    expect(finalActive.convertedGrams).toEqual({})
    await checkPayload(loadedPayload - benchMaterialLoss)
    await walkTicks(page, [], 1)
    const converted = await record('fuel-retired')
    expect(converted.coreFuel).toEqual([null, null, null, null, null])
    expect(converted.convertedGrams).toEqual({ mineral: mineralGrams })
    expect(converted.core.reserveJ60 - finalActive.core.reserveJ60).toBe(CORE_MAX_WATTS)
    expect(converted.core.reserveJ60).toBe(CORE_INITIAL_RESERVE_J * 60 + fuelYieldJ60 - initialWorkJ60)
    expect(converted.core.reserveJ60).toBeLessThan(CORE_CAPACITY_J * 60)
    const departurePayload = loadedPayload - benchMaterialLoss - mineralGrams
    await checkPayload(departurePayload)
    await walkTo(page, [0, 4.7], 'ship:scout', true)
    await page.keyboard.press('e'); await page.clock.runFor(32)
    for (const point of shipPath.slice(1)) await walkTo(page, point, 'ship:scout', true)
    await openCockpit()
    await selectContact('Vesper')
    await expect(page.getByText('Planetary environment', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Take off' }).click()
    await expect(pano).toHaveAttribute('data-mode', 'taking-off')
    await checkPayload(departurePayload)
    await expect(page.locator('#takeoff-status')).toContainText('remaining')
    await capture('automatic-launch')
    // Unattended flight still advances while the player stands in Scout.
    await exitCockpit()
    await advance(6500)
    expect((await ship()).mode).toBe('flying')
    const turnProbe = await observeCockpitTurn(page)
    try {
      await openCockpit()
      await pano.locator('canvas').focus()
      const beforeTurn = await ship()
      await page.keyboard.down('ArrowLeft')
      await advance(1167)
      await page.keyboard.up('ArrowLeft')
      expect((await ship()).yaw).toBeGreaterThan(beforeTurn.yaw)
    } finally {
      await retainCockpitTurn(turnProbe, info)
    }
    const throttle = page.getByRole('slider', { name: 'Throttle', exact: true })
    await throttle.fill('1')
    await advance(1000)
    await page.getByRole('button', { name: 'Zero throttle (Space)' }).click()
    await exitCockpit()
    await advance(27_000)
    await openCockpit()
    const warning = page.getByText('Planetary environment · Gear warning', { exact: true })
    await expect(warning).toBeVisible()
    await capture('hazardous-approach')
    const backend = await pano.locator('canvas').evaluate(node => {
      const gl = (node as HTMLCanvasElement).getContext('webgl2')!
      return gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info')!.UNMASKED_RENDERER_WEBGL) as string
    })
    const land = page.getByRole('button', { name: 'Land', exact: true })
    await expect(land).toBeEnabled()
    await land.click(); await page.clock.runFor(32)
    await expect(pano).toHaveAttribute('data-mode', 'landing')
    await expect(pano.locator('[data-travel-status]')).toContainText('Landing destination · Vesper')
    await expect(page.locator('#landing-status')).toContainText('remaining')
    await capture('automatic-descent')
    await exitCockpit()
    for (let step = 0; step < 300 && (await ship()).mode === 'landing'; step++) await page.clock.fastForward(200)
    expect((await ship()).mode).toBe('grounded')
    await expect(main).toHaveAttribute('data-surface-bound', 'true')
    const touchdown = await record('touchdown')
    const site = samplePlanetEnvironment(touchdown.scout.surface, touchdown.scout.surface.definition)
    expect(touchdown.scout.binding).not.toBe(start.scout.binding)
    expect(site.safeStartingRegion).toBe(false)
    expect(touchdown.survival.health).toBe(200)
    await checkPayload(departurePayload)
    await expect(page.getByLabel('Equipment and environmental condition')).toContainText('Local temperature: 24°C')

    for (const point of shipPath.slice(0, -1).reverse()) await walkTo(page, point, 'ship:scout', true)
    await page.keyboard.press('e'); await page.clock.runFor(32)
    await walkTicks(page, 's', 70)
    await expect(player(page)).toHaveAttribute('data-frame', 'planet:fixture')
    const exposed = await record('exposed')
    expect(exposed.hazards.exposure.poison).not.toBe('0/1')
    const exteriorPayload = mineralGrams // Only the unused mineral in Scout Storage stays aboard.
    await checkPayload(exteriorPayload)
    const source = page.locator(`[data-entity="${depositId}"]`)
    await expect(source).toBeVisible()
    const initialDeposit = generatedDeposit()
    expect(exposed.sources[depositId]).toBeUndefined()
    await expect(source).toHaveAttribute('data-remaining-count', String(initialDeposit.remainingCount))
    const walker = landedWalker(page, touchdown.scout.surface)
    const depositPosition = await walker.depositPosition(source)
    const aft: Point2 = [0, 7]
    const waypoints: Point2[] = [aft]
    if (depositPosition[1] < aft[1]) {
      // Stay outside the hull until abeam of the outcrop. Reverse these same
      // waypoints on return before crossing the narrow aft threshold.
      const side = depositPosition[0] < 0 ? -4 : 4
      waypoints.push([side, aft[1]], [side, depositPosition[1]])
    }
    measurements.outcropRoute = { depositId, depositPosition, waypoints }
    for (const waypoint of waypoints) await walker.walk(waypoint)
    expect(await walker.walk(depositPosition, DEPOSIT_RULES.reachM)).toBeLessThan(DEPOSIT_RULES.reachM)
    const gather = page.getByRole('button', { name: 'Gather', exact: true })
    await expect(gather).toBeVisible()
    await gather.click()
    await expect(gathering).toHaveAttribute('data-gathering', depositId)
    await walkTicks(page, [], 59)
    expect((await record('outcrop-before-first-item')).inventory.items).toEqual(exposed.inventory.items)
    await expect(source).toHaveAttribute('data-remaining-count', String(initialDeposit.remainingCount))
    await walkTicks(page, [], 1)
    await page.keyboard.press('Escape')
    const gathered = await record('gathered-under-exposure')
    expect(gathered.sources[depositId]).toEqual({ ...initialDeposit, remainingCount: initialDeposit.remainingCount - 1 })
    expect(gathered.inventory.items).toEqual({ ...exposed.inventory.items, mineral: 1 })
    await checkPayload(exteriorPayload)
    expect(exact.cmp(healthValue(gathered.survival), healthValue(touchdown.survival))).toBeLessThan(0)
    const wornModule = gathered.inventory.equipment!.instances.find(item => item.id === claim.gearId)!
    const elapsed = exact.ratio(BigInt(gathered.survival.activeTicks - exposed.survival.activeTicks), 60n)
    const expectedWear = exact.mul(exact.decimal(2), elapsed)
    const temperatureRate = exact.ratio(BigInt(Math.abs(site.temperatureC - 24)), 10n)
    const damage = exact.mul(exact.sub(temperatureRate, exact.decimal(2)), elapsed)
    expect(healthValue(gathered.survival)).toEqual(exact.sub(healthValue(exposed.survival), damage))
    for (const [hazard, rate] of [['radiation', site.radiationHpPerSecond - 2], ['poison', site.toxicityHpPerSecond]] as const) {
      const expected = exact.add(exact.decode(exposed.hazards.exposure[hazard]), exact.mul(exact.decimal(rate), elapsed))
      expect(exact.decode(gathered.hazards.exposure[hazard])).toEqual(expected)
    }
    expect(wornModule.remaining).toBe(exact.encode(exact.sub(
      exact.decode(exposed.inventory.equipment!.instances.find(item => item.id === claim.gearId)!.remaining), expectedWear)))
    await capture('gathering-under-exposure')

    for (const waypoint of [...waypoints].reverse()) await walker.walk(waypoint)
    for (let segment = 0; segment < 20 && await player(page).getAttribute('data-frame') === 'planet:fixture'; segment++) {
      await walkTicks(page, 'w', 12)
    }
    await expect(player(page)).toHaveAttribute('data-frame', 'ship:scout')
    await expect(page.getByLabel('Equipment and environmental condition')).toContainText('Damage: 0 HP/s')
    const inside = await record('back-in-scout')
    await checkPayload(departurePayload + mineralGrams)
    await advance(15_200)
    const recovered = await record('recovering-safely', true)
    expect(healthValue(recovered.survival)).toEqual(healthValue(inside.survival))
    expect(recovered.inventory.equipment).toEqual(inside.inventory.equipment)
    expect(exact.cmp(exact.decode(recovered.hazards.exposure.poison), exact.decode(inside.hazards.exposure.poison))).toBeLessThan(0)
    const cues = await audio()
    expect(cues.some(event => event.op === 'start' && event.rms > 0)).toBe(true)
    await info.attach('production-audio-cues.json', { body: JSON.stringify(cues), contentType: 'application/json' })
    await saveAtmosphereRecording(page, info, 'integrated-expedition')
    await page.clock.setSystemTime(new Date('2026-11-04T02:00:00Z'))
    await refresh()
    const restored = await record('offline-reload')
    expect(restored.inventory).toEqual(recovered.inventory)
    expect(restored.sources).toEqual(recovered.sources)
    expect(restored.core).toEqual({ ...recovered.core, tick: restored.core.tick })
    expect(restored.coreFuel).toEqual(recovered.coreFuel)
    expect(restored.convertedGrams).toEqual(recovered.convertedGrams)
    expect(restored.bench).toEqual(recovered.bench)
    expect(restored.fabricator).toEqual(recovered.fabricator)
    const admittedTicks = restored.survival.activeTicks - recovered.survival.activeTicks
    expect(admittedTicks).toBeGreaterThanOrEqual(0)
    expect(admittedTicks).toBeLessThanOrEqual(5)
    expect(restored.core.tick).toBeGreaterThanOrEqual(recovered.core.tick)
    expect(restored.core.tick).toBeLessThanOrEqual(recovered.scout.ship.tick + admittedTicks)
    for (const [hazard, recoveryRate] of [['radiation', 7], ['poison', 5]] as const) {
      const expected = exact.max(exact.ZERO, exact.sub(exact.decode(recovered.hazards.exposure[hazard]),
        exact.ratio(BigInt(recoveryRate * admittedTicks), 60n)))
      expect(exact.decode(restored.hazards.exposure[hazard])).toEqual(expected)
    }
    expect(restored.survival.fatigue).toBeGreaterThan(recovered.survival.fatigue)
    expect(restored.stores).toEqual(recovered.stores)
    await expect(page.locator('.expedition-ui[data-ui-scale]')).toHaveAttribute('data-interface-motion', 'off')
    expect(healthValue(restored.survival)).toEqual(healthValue(recovered.survival))
    // Separate depleted-durability boundary on the just-produced valid save.
    // This compresses hundreds of seconds of wear while retaining actual
    // sampling, destruction, salvage-free tombstones and subsequent crafting.
    const boundary = {
      ...restored, inventory: {
        ...restored.inventory, equipment: {
          ...restored.inventory.equipment!,
          instances: restored.inventory.equipment!.instances.map(item =>
            item.id === claim.gearId ? { ...item, remaining: '1/1000' } : item),
        },
      },
    }
    await page.evaluate(({ key, boundary }) => localStorage.setItem(key, JSON.stringify(boundary)), { key: RESOURCE_SAVE_KEY, boundary })
    await refresh()
    expect((await record('pre-worn-boundary')).inventory.equipment).toEqual(boundary.inventory.equipment)
    await walkTicks(page, 's', 70)
    await expect(player(page)).toHaveAttribute('data-frame', 'planet:fixture')
    await expect(page.getByLabel('Equipment destruction')).toContainText('Radiation module')
    const destroyed = await record('live-module-destruction')
    expect(destroyed.inventory.equipment!.instances.find(item => item.id === claim.gearId)).toEqual({
      ...boundary.inventory.equipment.instances.find(item => item.id === claim.gearId),
      location: { kind: 'destroyed' }, remaining: '0/1',
    })
    await expect(installedArt).toHaveCount(0)
    await capture('module-destruction')
    for (let segment = 0; segment < 20 && await player(page).getAttribute('data-frame') === 'planet:fixture'; segment++) {
      await walkTicks(page, 'w', 12)
    }
    await expect(player(page)).toHaveAttribute('data-frame', 'ship:scout')
    for (const point of [[0, 3], [.8, 1.1]]) await walkTo(page, point, 'ship:scout', true)
    const afterDestructionPayload = departurePayload + mineralGrams - moduleGrams
    await checkPayload(afterDestructionPayload)
    await openBench(page)
    await bench.getByLabel('Equipment recipe').selectOption(radModule)
    await expect(bench.getByText('Banded mineral: 1 required, 2 available', { exact: true })).toBeVisible()
    await bench.getByRole('button', { name: 'Start gear crafting' }).click()
    const replacementStarted = await record('replacement-reserved')
    const replacementJobId = benchJobId + 1
    expect(replacementStarted.bench.job).toEqual({ id: replacementJobId, recipeId: radModule, remainingTicks: benchTicks, powerPaused: false })
    expect(replacementStarted.inventory.items).toEqual({ biomass: 4, [MARKER_KIT_ID]: 1 })
    expect(storageStock(replacementStarted)).toEqual({ mineral: 1 })
    await advance(15_200)
    const replacementReady = await record('replacement-ready')
    expect(replacementReady.bench.tray).toEqual({ jobId: replacementJobId, recipeId: radModule })
    expect(replacementReady.bench.claims).toEqual([claim])
    expect(replacementReady.core.spentJ60 - replacementStarted.core.spentJ60).toBe(benchTicks * BENCH_WATTS)
    expect(replacementStarted.core.reserveJ60 - replacementReady.core.reserveJ60).toBe(benchTicks * BENCH_WATTS)
    await checkPayload(afterDestructionPayload - benchMaterialLoss)
    await bench.getByRole('button', { name: 'Claim equipment' }).click()
    const replacement = await record('replacement-claimed')
    const newId = replacement.bench.claims.at(-1)!.gearId
    expect(newId).not.toBe(claim.gearId)
    expect(replacement.bench.tray).toBeNull()
    expect(replacement.bench.claims).toEqual([claim, {
      jobId: replacementJobId, recipeId: radModule, gearId: `gear:${start.inventory.equipment!.generation}:bench-${replacementJobId}`,
    }])
    expect(replacement.inventory.equipment!.instances.find(item => item.id === newId)?.remaining).toBe('1000/1')
    expect(replacement.inventory.equipment!.instances.find(item => item.id === newId)?.location.kind).toBe('inventory')
    expect(replacement.inventory.equipment!.instances.find(item => item.id === claim.gearId)?.location.kind).toBe('destroyed')
    await page.keyboard.press('Escape')
    await refresh()
    const replacementReload = await record('replacement-reload')
    expect(replacementReload.inventory.equipment).toEqual(replacement.inventory.equipment)
    expect(replacementReload.bench).toEqual(replacement.bench)
    expect(replacementReload.sources).toEqual(replacement.sources)
    // Continue from the recovered save. Actual exposure exhausts the pilot's
    // health at this site, then the production reset keeps the resource ledger.
    for (const point of [[0, 3], [0, 4.7]]) await walkTo(page, point, 'ship:scout', true)
    await walkTicks(page, 's', 70)
    await expect(player(page)).toHaveAttribute('data-frame', 'planet:fixture')
    for (let batch = 0; batch < 6 && (await read(page)).survival.health > 0; batch++) await advance(12_000)
    const terminal = await record('terminal')
    expect(terminal.survival.health).toBe(0)
    await expect(page.getByRole('heading', { name: 'Journey ended' })).toBeVisible()
    await capture('journey-ended')
    await refresh()
    expect((await record('terminal-reload')).survival.health).toBe(0)
    const restart = page.getByRole('button', { name: /Start fresh character/ })
    await restart.click()
    await page.getByRole('button', { name: 'Keep ended run' }).press('Enter')
    expect((await read(page)).survival.health).toBe(0)
    await restart.click()
    await page.getByRole('button', { name: 'Confirm fresh character' }).press('Enter')
    const fresh = await record('explicit-reset')
    expect(fresh.survival.health).toBe(200)
    expect(fresh.sources).toEqual(terminal.sources)
    expect(fresh.stores).toEqual(terminal.stores)
    expect(fresh.inventory.items).toEqual(terminal.inventory.items)
    expect(fresh.core).toEqual(terminal.core)
    expect(fresh.coreFuel).toEqual(terminal.coreFuel)
    expect(fresh.convertedGrams).toEqual(terminal.convertedGrams)
    expect(fresh.bench).toEqual(terminal.bench)
    expect(fresh.fabricator).toEqual(terminal.fabricator)
    expect(fresh.inventory.equipment!.generation).toBe(terminal.inventory.equipment!.generation + 1)
    expect(fresh.inventory.equipment!.instances.map(item => item.location.kind)).toEqual(['equipped', 'installed'])
    expect(fresh.inventory.equipment!.instances.every(item => !terminal.inventory.equipment!.instances.some(old => old.id === item.id))).toBe(true)
    expect(errors).toEqual([])
    await info.attach('run-context.json', { body: JSON.stringify({
      backend, browser: page.context().browser()!.version(), viewport: page.viewportSize(),
      dpr: 1, epoch, site, input: 'Playwright keyboard and mouse',
      performanceUnits: { Timestamp: 'monotonic seconds', TaskDuration: 'cumulative seconds',
        LayoutDuration: 'cumulative seconds', ScriptDuration: 'cumulative seconds',
        JSHeapUsedSize: 'bytes', Nodes: 'live node count', artwork: 'production sprite counts and bytes' },
    }), contentType: 'application/json' })
  } finally {
    await info.attach('production-measurements.json', { body: JSON.stringify(measurements), contentType: 'application/json' })
    await info.attach('expedition-states.json', { body: JSON.stringify(stages), contentType: 'application/json' })
  }
})
