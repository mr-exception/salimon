import {writeFileSync} from 'node:fs'
import {test,expect} from '@playwright/test'
import { PNG } from 'pngjs'
import {RESOURCE_SAVE_KEY} from '../src/resourceSession.ts'
import {compareImages} from '../scripts/visual-comparison.ts'
import {boot,walkTicks,position} from './worldJourney'
import {ART_FIXTURES,terrainArtSave} from './terrainArtFixtures'
import type { GearInstance } from '../src/equipment.ts'
import { localToSurface, surfaceRegion, type SurfaceRegion } from '../src/surfaceCoordinates.ts'
import { TERRAIN_CHUNK_CELLS, TERRAIN_CHUNK_LIMIT, TERRAIN_PATCH_CELLS } from '../src/terrainChunks.ts'
import { samplePlanetEnvironment } from '../src/planetEnvironment.ts'

test('ART-961 starting Vesper reference captures and preserves a worked deposit', async ({ page }, info) => {
  test.setTimeout(180_000)
  await boot(page, '', 'http://127.0.0.1:4175')
  const player = page.locator('[data-entity="person:player"]')
  const source = page.locator('[data-entity="source:landing:mineral:01"]')
  const condition = page.getByLabel('Equipment and environmental condition')
  await expect(condition).toContainText('Local temperature: 24°C · Damage: 0 HP/s')
  await expect(source).toHaveAttribute('data-remaining-grams', '60000')
  await expect(page.locator('[data-entity="ship:scout"]')).toBeVisible()
  const original = await page.screenshot({ path: info.outputPath('starting-vesper.png') })
  const repeat = await page.screenshot({ path: info.outputPath('starting-vesper-repeat.png') })
  expect(compareImages(original, repeat).pass).toBe(true)

  const before = await position(page)
  await walkTicks(page, 'w', 75)
  await walkTicks(page, 'a', 25)
  expect(await position(page)).not.toEqual(before)
  await page.getByRole('button', { name: 'Equip gathering tool' }).click()
  await page.keyboard.press('e')
  await walkTicks(page, [], 30)
  await page.keyboard.press('Escape')
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')))
  const read = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)!), RESOURCE_SAVE_KEY)
  const partial = await read()
  expect(partial.miningWork['source:landing:mineral:01']).toBe(480)
  expect(partial.inventory.quantities.mineral).toBeUndefined()
  await page.reload()
  await expect.poll(async () => {
    await page.clock.runFor(50)
    return page.locator('.top-down-scene').getAttribute('data-render-ready')
  }).toBe('true')
  await expect(player).toHaveAttribute('data-frame', 'planet:fixture')
  await page.getByRole('button', { name: 'Equip gathering tool' }).click()
  await page.keyboard.press('e')
  await walkTicks(page, [], 30)
  await page.keyboard.press('Escape')
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')))
  const worked = await read()
  expect(worked.inventory.quantities.mineral).toBe(1000)
  await expect(source).toHaveAttribute('data-remaining-grams', '59000')
  await expect(source).toHaveAttribute('data-surface-stage', 'worked')
  await page.screenshot({ path: info.outputPath('starting-vesper-worked.png') })
  await info.attach('gathering.json', { body: JSON.stringify({
    before, after: await position(page), partial: partial.miningWork['source:landing:mineral:01'],
    source: worked.sources['source:landing:mineral:01'], carriedGrams: worked.inventory.quantities.mineral,
  }), contentType: 'application/json' })
})

for(const fixture of ART_FIXTURES)test(`ART-850 ${fixture.name} production illustration, repeat and reload`,async({page},info)=>{
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message))
  const raw=terrainArtSave(fixture.bodyId,fixture.direction,fixture.offset)
  await page.addInitScript(({key,raw})=>{if(!localStorage.getItem(key))localStorage.setItem(key,raw)},{key:RESOURCE_SAVE_KEY,raw})
  await boot(page,'','http://127.0.0.1:4175')
  await expect(page.locator('[data-art-samples]')).toHaveAttribute('data-art-samples','1681')
  await expect(page.locator('[data-source-kind="biological"]')).toHaveCount(0)
  const { chart, point } = JSON.parse(raw).location.anchor
  const environment = samplePlanetEnvironment(localToSurface(chart, point.offsetM.slice(0, 2)), chart.definition)
  const condition = page.getByLabel('Equipment and environmental condition')
  await expect(condition).toContainText(`Local temperature: ${environment.temperatureC}°C`)
  if (fixture.name === 'barren') {
    expect(environment.radiationHpPerSecond).toBeGreaterThan(0)
    await expect(condition).toContainText('Radiation · Missing protection')
  }
  if (fixture.name === 'ice') {
    expect(environment.temperatureC).toBeLessThan(0)
    await expect(condition).toContainText('Temperature · Insufficient protection')
  }
  const ground=page.locator('[data-generated-ground]'),url=await ground.locator('image').getAttribute('href')
  expect(url!.length).toBeGreaterThan(1000)
  const original=await page.screenshot({path:info.outputPath('original.png')})
  const repeat=await page.screenshot({path:info.outputPath('repeat.png')})
  const comparison=compareImages(original,repeat)
  expect(comparison.pass).toBe(true)
  // Actual wrong-material mutation must fail the same pixel comparison policy.
  await ground.evaluate(el=>el.setAttribute('style','filter:brightness(.5)'))
  const missing=await page.screenshot({path:info.outputPath('negative-wrong-material.png')})
  const negative=compareImages(original,missing)
  expect(negative.pass).toBe(false)
  writeFileSync(info.outputPath('negative-diff.png'),negative.diff)
  await ground.evaluate(el=>el.removeAttribute('style'))
  await info.attach('pixels.json',{body:JSON.stringify({repeat:{...comparison,diff:undefined},negative:{...negative,diff:undefined},references:'new review candidates; no approved references replaced'}),contentType:'application/json'})
  const before=await position(page)
  await walkTicks(page,'a',60)
  expect(await page.locator('[data-entity="person:player"]').count()).toBe(1)
  await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')))
  const moved=await position(page)
  await page.reload();await page.clock.runFor(200)
  expect(await position(page)).toEqual(moved)
  await page.screenshot({path:info.outputPath('reload.png')})
  if(fixture.name==='barren') {
    expect(moved[0]).toBeLessThan(before[0]-1)
    for(const viewport of [{width:1920,height:600},{width:600,height:1200}]) {
      await page.setViewportSize(viewport);await page.clock.runFor(100)
      await page.screenshot({path:info.outputPath(`aspect-${viewport.width}.png`)})
      await expect(ground).toHaveAttribute('data-art-samples','1681')
    }
  }
  const stats=JSON.parse((await ground.getAttribute('data-stream'))!)
  expect(stats.frameGenerated).toBeLessThanOrEqual(2048)
  expect(stats.regions).toBeLessThanOrEqual(32)
  expect(errors).toEqual([])
  await info.attach('state.json',{body:JSON.stringify({fixture,environment,stats,before,moved,viewport:info.project.use.viewport,dpr:1,clock:'2026-11-04T00:00:00Z',backend:'Chromium SVG/Canvas CPU',input:'Playwright keyboard'}),contentType:'application/json'})
})

// Separate valid saves let each trip cross a physical region with the live
// hazard rules and a functioning loadout. No route may use the terminal state.
for (const [out, back] of [['a', 'd'], ['d', 'a'], ['w', 's'], ['s', 'w']] as const) {
  test(`ART-850 generated direction ${out} crosses a region and restores the same albedo`, async ({ page }, info) => {
    const seed = JSON.parse(terrainArtSave('caligo', [1, 0, 0], [-188.5, -316.5]))
    const suit = seed.inventory.equipment.instances.find((gear: GearInstance) => gear.location.kind === 'equipped')!
    seed.inventory.equipment.instances = [
      suit,
      ...([0, 1] as const).map(slot => ({
        id: `gear:0:streaming-radiation-${slot}`, definitionId: 'module:radiation:t3', remaining: '1000/1',
        location: { kind: 'installed', suitId: suit.id, slot },
      })),
    ]
    await page.addInitScript(({ key, raw }) => localStorage.setItem(key, raw),
      { key: RESOURCE_SAVE_KEY, raw: JSON.stringify(seed) })
    await boot(page, '', 'http://127.0.0.1:4175')
    const ground = page.locator('[data-generated-ground]')
    const albedo = () => ground.locator('image').getAttribute('href')
    const publishedRegion = async () => {
      const [x, y] = await position(page)
      const chart = JSON.parse((await ground.getAttribute('data-ground-chart'))!) as SurfaceRegion
      return surfaceRegion(localToSurface(chart, [x!, y!]), chart.definition).id
    }
    const move = async (key: string) => {
      const tick = async () => Number(await page.locator('main').getAttribute('data-tick'))
      const target = await tick() + 1000
      await page.keyboard.down(key)
      for (let batch = 0; batch < 170 && target - await tick() > 16; batch++) await page.clock.fastForward(200)
      await page.keyboard.up(key)
      const remainder = target - await tick()
      expect(remainder).toBeLessThanOrEqual(16)
      if (remainder > 0) await walkTicks(page, key, remainder)
      expect(await tick()).toBe(target)
    }

    const decorations = () => page.locator('[data-decorative-stone]').evaluateAll(items =>
      items.map(item => item.getAttribute('data-decorative-stone')).sort())
    const initialDecorations = await decorations()
    const before = await position(page), homeRegion = await publishedRegion(), first = await albedo()
    await move(out)
    const far = await position(page), farRegion = await publishedRegion()
    expect(Math.hypot(far[0]! - before[0]!, far[1]! - before[1]!)).toBeCloseTo(40, 2)
    expect(farRegion).not.toBe(homeRegion)
    expect(await albedo()).not.toBe(first)
    const stats = JSON.parse((await ground.getAttribute('data-terrain-chunks'))!)
    expect(stats.retained).toBe(TERRAIN_CHUNK_LIMIT)
    await page.screenshot({ path: info.outputPath(`border-${out}.png`) })

    await move(back)
    const returned = await position(page)
    expect(Math.hypot(returned[0]! - before[0]!, returned[1]! - before[1]!)).toBeLessThan(.001)
    expect(await publishedRegion()).toBe(homeRegion)
    await walkTicks(page, [], 12)
    expect(await albedo()).toBe(first)
    expect(await decorations()).toEqual(initialDecorations)
    await expect(page.getByRole('button', { name: /Start fresh character/ })).toHaveCount(0)
    await info.attach('border-state.json', { body: JSON.stringify({ out, before, far, returned, homeRegion,
      farRegion, stats, input: 'Playwright keyboard', viewport: page.viewportSize(), dpr: 1 }),
      contentType: 'application/json' })
  })
}

test('TERRAIN-955 built albedo overlaps exactly across chunk pans and stays bounded at zoom extremes', async ({ page }, info) => {
  const key = RESOURCE_SAVE_KEY
  const raw = terrainArtSave('caligo', [1, 0, 0], [3.5, 3.5])
  await page.addInitScript(({ key, raw }) => localStorage.setItem(key, raw), { key, raw })
  // Fix the save clock while retaining real RAF and composition timings.
  await page.clock.setFixedTime(new Date('2026-11-04T00:00:00Z'))
  await page.goto('http://127.0.0.1:4175/?scene=expedition')
  const ground = page.locator('[data-generated-ground]')
  const scene = page.locator('.top-down-scene')
  await expect(scene).toHaveAttribute('data-render-ready', 'true')
  await expect(ground).toHaveAttribute('data-art-samples', '1681')
  const state = () => page.evaluate(key => {
    const { sites, sources, journal, location, scout } = JSON.parse(localStorage.getItem(key)!)
    return { sites, sources, journal, location, surface: scout.surface }
  }, key)
  const before = await state()
  const stats = async () => {
    const chunks = JSON.parse((await ground.getAttribute('data-terrain-chunks'))!)
    const stream = JSON.parse((await ground.getAttribute('data-stream'))!)
    expect(chunks.visible).toBe(25)
    expect(chunks.retained).toBe(TERRAIN_CHUNK_LIMIT)
    expect(chunks.generated + chunks.reused).toBe(TERRAIN_CHUNK_LIMIT)
    expect(chunks.composeMs).toBeGreaterThan(0)
    expect(stream.frameGenerated).toBeLessThanOrEqual(2048)
    expect(stream.regions).toBeLessThanOrEqual(32)
    return { chunks, stream, zoom: Number(await scene.getAttribute('data-camera-scale')) }
  }
  const pixels = async () => {
    const origin = (await ground.locator('[data-ground-position]').first().getAttribute('data-ground-position'))!.split(',').map(Number)
    const url = (await ground.locator('image').getAttribute('href'))!
    return { origin, image: PNG.sync.read(Buffer.from(url.split(',')[1]!, 'base64')) }
  }
  const initial = await stats()
  const first = await pixels()
  await page.screenshot({ path: info.outputPath('chunk-home.png') })
  await page.mouse.move(640, 450)
  await page.mouse.down({ button: 'middle' })
  await page.mouse.move(298, 450)
  await page.mouse.up({ button: 'middle' })
  await expect(scene).toHaveAttribute('data-camera-panned', 'true')
  await expect.poll(async () => (await stats()).chunks.reused).toBeGreaterThan(0)
  const pan = await stats()
  const second = await pixels()
  expect(pan.chunks.reused).toBeGreaterThan(0)
  expect(pan.chunks.generated).toBeLessThan(initial.chunks.generated)
  expect(second.origin[1]).toBe(first.origin[1])
  const { width, height } = first.image
  const shift = (second.origin[0]! - first.origin[0]!) * width
    / (TERRAIN_PATCH_CELLS * initial.chunks.stepMetres)
  expect(shift).toBeGreaterThan(0)
  expect(shift).toBeLessThan(width)
  expect(Number.isInteger(shift)).toBe(true)
  let overlapPixels = 0
  let changedRows = 0
  let missingAlpha = 0
  let seamChannelDelta = 0
  const tilePixels = width / TERRAIN_PATCH_CELLS * TERRAIN_CHUNK_CELLS
  for (let y = 0; y < height; y++) {
    const offset = y * width * 4
    const firstRow = first.image.data.subarray(offset + shift * 4, offset + width * 4)
    const secondRow = second.image.data.subarray(offset, offset + (width - shift) * 4)
    if (!firstRow.equals(secondRow)) changedRows++
    overlapPixels += width - shift
    for (let x = tilePixels; x < width; x += tilePixels) {
      const left = offset + (x - 1) * 4
      const right = left + 4
      if (first.image.data[left + 3] !== 255 || first.image.data[right + 3] !== 255) missingAlpha++
      for (let channel = 0; channel < 3; channel++) {
        seamChannelDelta = Math.max(seamChannelDelta, Math.abs(first.image.data[left + channel]! - first.image.data[right + channel]!))
      }
    }
  }
  expect(changedRows).toBe(0)
  expect(missingAlpha).toBe(0)
  expect(seamChannelDelta).toBeLessThanOrEqual(12)
  await page.screenshot({ path: info.outputPath('chunk-panned.png') })

  const zoomRecords = []
  for (const [direction, zoom] of [[1, 14], [-1, 64]]) {
    for (let i = 0; i < 4; i++) {
      await page.mouse.wheel(0, direction! * 1000)
    }
    await expect(scene).toHaveAttribute('data-camera-scale', String(zoom))
    zoomRecords.push(await stats())
    await page.screenshot({ path: info.outputPath(`chunk-zoom-${zoom}.png`) })
  }
  expect(zoomRecords[0]!.chunks.stepMetres).toBeGreaterThan(zoomRecords[1]!.chunks.stepMetres)
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')))
  expect(await state()).toEqual(before)
  await info.attach('chunk-benchmark.json', { body: JSON.stringify({ initial, pan, zoomRecords, shift,
    overlapPixels, seamChannelDelta, viewport: page.viewportSize(), dpr: 1, input: 'Playwright middle drag and wheel',
    clock: '2026-11-04T00:00:00Z', seed: 'canonical Caligo fixture', physicalStateUnchanged: true }), contentType: 'application/json' })
})

test('TERRAIN-957 crosses a physical cell edge and reloads the same visible scatter', async ({ page }, info) => {
  const raw = terrainArtSave('caligo', [1, 0, 0], [-223.5, -316.5])
  await page.addInitScript(({ key, raw }) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, raw)
  }, { key: RESOURCE_SAVE_KEY, raw })
  await boot(page, '', 'http://127.0.0.1:4175')
  const ground = page.locator('[data-generated-ground]')
  const region = async () => {
    const [x, y] = await position(page)
    const chart = JSON.parse((await ground.getAttribute('data-ground-chart'))!) as SurfaceRegion
    return surfaceRegion(localToSurface(chart, [x!, y!]), chart.definition).id
  }
  const decoration = () => page.locator('[data-decorative-stone]').evaluateAll(items =>
    items.map(item => item.getAttribute('data-decorative-stone')).sort())
  const start = await region()
  await walkTicks(page, 'a', 36)
  expect(await region()).not.toBe(start)
  // Settle the actual follow camera before the fixed-clock repeat and reload.
  await page.clock.runFor(2000)
  const end = await region(), positionBefore = await position(page), scatter = await decoration()
  const first = await page.screenshot({ path: info.outputPath('edge-crossed.png') })
  const repeat = await page.screenshot({ path: info.outputPath('edge-crossed-repeat.png') })
  expect(compareImages(first, repeat).pass).toBe(true)
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')))
  await page.reload()
  await expect.poll(async () => {
    await page.clock.runFor(50)
    return page.locator('.top-down-scene').getAttribute('data-render-ready')
  }).toBe('true')
  expect(await position(page)).toEqual(positionBefore)
  expect(await region()).toBe(end)
  expect(await decoration()).toEqual(scatter)
  await page.screenshot({ path: info.outputPath('edge-reload.png') })
})
