import { captureAtmosphereScene, installAtmosphereRecording, saveAtmosphereRecording } from './atmosphereEvidence.ts'
import {test,expect} from '@playwright/test'
test('built production bundle renders WebGL, scanner and labelled controls',async({page},testInfo)=>{
 const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));await page.goto('http://127.0.0.1:4175/?scene=radar')
 await expect(page.getByRole('img',{name:'Ship-centered three-dimensional radar',exact:true})).toBeVisible()
 await expect(page.locator('.scan-status')).toContainText('5 temporary contacts',{timeout:15000})
 await expect(page.locator('.legend')).toContainText('Scanner 29.98 Tm')
 await expect(page.locator('.stat').filter({hasText:'Speed (sample inertial frame)'})).toContainText('0 m/s')
 await testInfo.attach('metric-radar.png',{body:await page.screenshot(),contentType:'image/png'})
 await expect(page.getByLabel('Throttle',{exact:true})).toHaveValue('0');await expect(page.locator('.target-status')).toHaveText('No selected target');await expect(page.getByRole('status',{name:'Navigation warnings'})).toContainText('No navigation warnings')
 const gpu=await page.locator('canvas').evaluate(element=>{const c=element as HTMLCanvasElement;const gl=c.getContext('webgl2')!;return {width:c.width,height:c.height,version:gl.getParameter(gl.VERSION),renderer:gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info')!.UNMASKED_RENDERER_WEBGL)}})
 expect(gpu.width).toBeGreaterThan(0);expect(gpu.renderer).toContain('SwiftShader');expect(errors).toEqual([])
 await testInfo.attach('backend.json',{body:JSON.stringify({gpu,errors,viewport:page.viewportSize()},null,2),contentType:'application/json'})
})

test('built production serves a deterministic art manifest and decodable assets', async ({ page }, info) => {
 const origin = 'http://127.0.0.1:4175'
 const request = await page.request.get(origin + '/assets/art/manifest.json')
 expect(request.ok()).toBe(true)
 const manifest = await request.json()
 expect(manifest.schemaVersion).toBe(1)
 expect(manifest.atlas.pages.every(({ width, height }: { width: number; height: number }) => width <= 2048 && height <= 2048)).toBe(true)
 await page.goto(origin + '/')
 const decoded = await page.evaluate(async urls => Promise.all(urls.map(async (url: string) => {
   const image = new Image()
   image.src = '/assets/art/' + url
   await image.decode()
   return [image.naturalWidth, image.naturalHeight]
 })), ['scout.chair', 'ui.seat'].map(id => manifest.assets.find((asset: { id: string }) => asset.id === id).parts[0].url))
 expect(decoded).toEqual([[49, 49], [256, 256]])
 await info.attach('art-manifest.json', { body: JSON.stringify({ manifest, decoded }, null, 2), contentType: 'application/json' })
})

test('built audio settings persist, a real door action plays, and muted warnings stay visible', async ({ browser }, info) => {
 const { boot, scene } = await import('./worldJourney.ts')
 const { ResourceSession, RESOURCE_SAVE_KEY } = await import('../src/resourceSession.ts')
 const { createTopDownState, PLAYER_ID } = await import('../src/topDownRuntime.ts')
 const { point2 } = await import('../src/topDownFrames.ts')
 const { AUDIO_PREFERENCES_KEY } = await import('../src/audio/audioManager.ts')
 const { compareImages } = await import('../scripts/visual-comparison.ts')
 let raw = ''
 const initial = createTopDownState('interior', true)
 const world = { ...initial, entities: initial.entities.map(entity => entity.id === PLAYER_ID
   ? { ...entity, anchor: { frame: 'ship:scout' as const, point: point2(0, 4.7) } } : entity) }
 const model = new ResourceSession({ getItem: () => raw || null, setItem: (_, value) => { raw = value } },
   world, undefined, undefined, () => Date.parse('2026-11-04T00:00:01Z'))
 model.survival = { ...model.survival, health: 39 }
 model.checkpoint()
 const records = []
 let original: Buffer | undefined
 for (let repeat = 0; repeat < 2; repeat++) {
   const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, reducedMotion: 'reduce' })
   const page = await context.newPage()
   try {
     await page.addInitScript(({ key, seed }) => {
       if (!localStorage.getItem(key)) localStorage.setItem(key, seed)
       const started: { channels: number; duration: number }[] = []
       Object.defineProperty(window, 'playedCues', { value: started })
       const start = AudioBufferSourceNode.prototype.start
       AudioBufferSourceNode.prototype.start = function (...args: Parameters<typeof start>) {
         start.apply(this, args)
         if (this.buffer && !this.loop) started.push({ channels: this.buffer.numberOfChannels, duration: this.buffer.duration })
       }
     }, { key: RESOURCE_SAVE_KEY, seed: raw })
     const played = () => page.evaluate(() => Reflect.get(window, 'playedCues') as { channels: number; duration: number }[])
     await boot(page, '', 'http://127.0.0.1:4175')
     expect(await played()).toEqual([])
     const gameplayBefore = await page.evaluate(key => localStorage.getItem(key), RESOURCE_SAVE_KEY)
     await page.getByRole('button', { name: 'Help' }).click()
     await page.getByText('Audio settings', { exact: true }).click()
     const warnings = page.getByRole('slider', { name: /Warnings volume/ })
     await warnings.focus()
     await page.keyboard.press('Home')
     await page.getByRole('checkbox', { name: 'Mono positional audio' }).check()
     await expect(warnings).toHaveValue('0')
     expect(await page.evaluate(key => localStorage.getItem(key), RESOURCE_SAVE_KEY)).toBe(gameplayBefore)
     await page.mouse.move(0, 0)
     const capture = await page.screenshot({ path: info.outputPath(`audio-settings-${repeat}.png`) })
     if (original) {
       const result = compareImages(original, capture)
       await info.attach('audio-settings-diff.png', { body: result.diff, contentType: 'image/png' })
       expect(result.pass, `Audio settings repeat changed ${result.changedPixels} pixels`).toBe(true)
     } else original = capture
     await page.keyboard.press('Escape')
     await expect(page.getByRole('status').filter({ hasText: 'Low health · critical condition.' })).toBeVisible()
     await page.getByRole('button', { name: 'Close door', exact: true }).click()
     await page.clock.runFor(34)
     await expect(page.locator('[data-entity="scout:entry"]')).toHaveAttribute('data-door-state', 'closed')
     await expect.poll(played).toHaveLength(1)
     const [cue] = await played()
     expect(cue.channels).toBe(1)
     expect(cue.duration).toBeGreaterThan(.25)
     const codecs = await page.evaluate(() => {
       const audio = new Audio()
       return { mp3: audio.canPlayType('audio/mpeg'), opus: audio.canPlayType('audio/ogg; codecs=opus') }
     })
     expect(codecs.mp3).toBeTruthy()
     await page.reload()
     await expect.poll(async () => { await page.clock.runFor(50); return scene(page).getAttribute('data-render-ready') }).toBe('true')
     await expect(page.locator('[data-entity="scout:entry"]')).toHaveAttribute('data-door-state', 'closed')
     await expect(page.getByRole('status').filter({ hasText: 'Low health · critical condition.' })).toBeVisible()
     expect(await played()).toEqual([])
     const preferences = await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), AUDIO_PREFERENCES_KEY)
     expect(preferences).toMatchObject({ volumes: { warnings: 0 }, mono: true })
     records.push({ repeat, cue, codecs, preferences })
   } finally { await context.close() }
 }
 await info.attach('audio-state.json', { body: JSON.stringify({ records, viewport: [1280, 800], dpr: 1 }, null, 2), contentType: 'application/json' })
})

test('built SVG round trips through the cockpit on one 60 Hz clock and reloads the same anchor', async ({ browser }, info) => {
 test.setTimeout(120_000)
 const { boot, scene } = await import('./worldJourney.ts')
 const { ResourceSession, RESOURCE_SAVE_KEY } = await import('../src/resourceSession.ts')
 const { createTopDownState, LAYERS, PLAYER_ID } = await import('../src/topDownRuntime.ts')
 const { point2 } = await import('../src/topDownFrames.ts')
 const { compareImages } = await import('../scripts/visual-comparison.ts')
 const initial = createTopDownState('interior', true)
 const world = { ...initial, entities: initial.entities.map(entity => entity.id === PLAYER_ID
   ? { ...entity, anchor: { frame: 'ship:scout' as const, point: point2(0, -3.1) } } : entity) }
 let raw = ''
 const model = new ResourceSession({ getItem: () => raw || null, setItem: (_, value) => { raw = value } },
   world, undefined, undefined, () => Date.parse('2026-11-04T00:00:01Z'))
 model.upgrade(10000, 12)
 expect(model.error).toBe('')
 const captures = new Map<string, Buffer>()
 const records = []
 for (let repeat = 0; repeat < 2; repeat++) {
   const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, reducedMotion: 'reduce' })
   const page = await context.newPage()
   const errors: string[] = []
   page.on('pageerror', error => errors.push(error.message))
   try {
     await page.addInitScript(({ key, seed }) => {
       if (!localStorage.getItem(key)) localStorage.setItem(key, seed)
     }, { key: RESOURCE_SAVE_KEY, seed: raw })
     await boot(page, '', 'http://127.0.0.1:4175')
     const main = page.locator('main')
     const worldSvg = await scene(page).elementHandle()
     const player = page.locator('[data-entity="person:player"]')
     const ship = async () => JSON.parse((await main.getAttribute('data-ship'))!)
     const ticks = async () => ({ world: Number(await main.getAttribute('data-tick')), ship: (await ship()).tick as number })
     const measureSecond = async () => {
       const before = await ticks()
       for (let i = 0; i < 10; i++) await page.clock.fastForward(100)
       const after = await ticks()
       expect(after.world - before.world).toBeGreaterThanOrEqual(59)
       expect(after.world - before.world).toBeLessThanOrEqual(61)
       expect(after.ship - before.ship).toBe(after.world - before.world)
       return after.world - before.world
     }
     const capture = async (name: string) => {
       await page.mouse.move(0, 0)
       const png = await page.screenshot({ path: info.outputPath(`${name}-${repeat}.png`) })
       const first = captures.get(name)
       if (!first) { captures.set(name, png); return }
       const comparison = compareImages(first, png)
       await info.attach(`${name}-diff.png`, { body: comparison.diff, contentType: 'image/png' })
       expect(comparison.pass, `${name} changed ${comparison.changedPixels} pixels`).toBe(true)
     }
     expect(await scene(page).locator(':scope > [data-layer]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-layer')))).toEqual([...LAYERS])
     const worldTicks = await measureSecond()
     await capture('world')
     let gpu = ''
     const cockpitTicks = []
     const art = async () => JSON.parse((await worldSvg!.getAttribute('data-art-resources'))!)
     const worldArt = await art()
     expect(worldArt.decodedBytes).toBeGreaterThan(0)
     for (let round = 0; round < 3; round++) {
       const before = await ship()
       await page.keyboard.press('e')
       await expect(main).toHaveAttribute('data-cockpit-view', 'radar')
       await expect(page.locator('canvas')).toHaveCount(1)
       await expect.poll(art).toEqual({ count: 0, encodedBytes: 0, decodedBytes: 0 })
       await expect(player).toHaveAttribute('data-position', '0,-3.95')
       if (round === 0) {
         gpu = await page.locator('canvas').evaluate(canvas => {
           const gl = (canvas as HTMLCanvasElement).getContext('webgl2')!
           return gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info')!.UNMASKED_RENDERER_WEBGL) as string
         })
         expect(gpu).toContain('SwiftShader')
       }
       cockpitTicks.push(await measureSecond())
       if (round === 0) await capture('panoramic')
       await page.getByRole('button', { name: 'Exit cockpit', exact: true }).click()
       await expect(main).toHaveAttribute('data-cockpit-view', 'world')
       await expect(page.locator('canvas')).toHaveCount(0)
       await expect(player).toHaveAttribute('data-position', '0,-3.1')
       expect((await ship()).position).toEqual(before.position)
       expect(await worldSvg!.evaluate(svg => svg.isConnected)).toBe(true)
       await expect.poll(art).toEqual(worldArt)
     }
     await page.evaluate(() => window.dispatchEvent(new Event('pagehide')))
     const saved = await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), RESOURCE_SAVE_KEY)
     expect(saved.location.anchor.frame).toBe('ship:scout')
     await page.reload()
     await expect.poll(async () => { await page.clock.runFor(50); return scene(page).getAttribute('data-render-ready') }).toBe('true')
     await expect(player).toHaveAttribute('data-position', '0,-3.1')
     await expect(player).toHaveAttribute('data-frame', 'ship:scout')
     expect(errors).toEqual([])
     records.push({ repeat, gpu, worldTicks, cockpitTicks, worldArt, savedLocation: saved.location, errors })
   } finally { await context.close() }
 }
 await info.attach('renderer-production-state.json', { body: JSON.stringify({ records, viewport: [1280, 800], dpr: 1 }, null, 2), contentType: 'application/json' })
})

test('built artwork culls offscreen sprites, releases URLs on hide, and recovers a failed initial raster', async ({ page }, info) => {
 const { boot, scene } = await import('./worldJourney.ts')
 const { compareImages } = await import('../scripts/visual-comparison.ts')
 const origin = 'http://127.0.0.1:4175'
 const requests: string[] = []
 page.on('request', request => {
   const url = new URL(request.url())
   if (url.origin === origin && url.pathname.startsWith('/assets/')) requests.push(url.pathname)
 })
 await page.addInitScript(() => {
   const urls = new Set<string>()
   const create = URL.createObjectURL.bind(URL), revoke = URL.revokeObjectURL.bind(URL)
   URL.createObjectURL = blob => { const url = create(blob); urls.add(url); return url }
   URL.revokeObjectURL = url => { urls.delete(url); revoke(url) }
   Object.defineProperty(window, 'activeArtUrls', { get: () => urls.size })
 })
 await boot(page, '', origin)
 const world = scene(page)
 const art = async () => JSON.parse((await world.getAttribute('data-art-resources'))!)
 const urls = () => page.evaluate(() => Reflect.get(window, 'activeArtUrls') as number)
 const normal = await art()
 const player = page.locator('[data-entity="person:player"]')
 const physicalPosition = await player.getAttribute('data-position')
 await page.mouse.move(0, 0)
 const original = await page.screenshot({ path: info.outputPath('world-initial.png') })
 await page.mouse.move(140, 480)
 await page.mouse.down({ button: 'middle' })
 await page.mouse.move(1200, 480, { steps: 8 })
 await page.mouse.up({ button: 'middle' })
 await expect(world).toHaveAttribute('data-camera-panned', 'true')
 await expect(player.locator('image')).toHaveCount(0)
 await expect(player).toHaveAttribute('data-position', physicalPosition!)
 await page.keyboard.press('Space')
 await page.clock.runFor(3000)
 await expect.poll(art).toEqual(normal)
 await page.evaluate(() => {
   Object.defineProperty(document, 'hidden', { configurable: true, value: true })
   document.dispatchEvent(new Event('visibilitychange'))
 })
 await expect.poll(urls).toBe(0)
 const before = await page.locator('main').getAttribute('data-tick')
 await page.clock.runFor(1000)
 await expect(page.locator('main')).toHaveAttribute('data-tick', before!)
 await page.evaluate(() => {
   Reflect.deleteProperty(document, 'hidden')
   document.dispatchEvent(new Event('visibilitychange'))
 })
 await expect.poll(art).toEqual(normal)
 await expect.poll(urls).toBe(normal.count)
 await page.mouse.move(0, 0)
 const restored = await page.screenshot({ path: info.outputPath('world-restored.png') })
 const comparison = compareImages(original, restored)
 await info.attach('world-diff.png', { body: comparison.diff, contentType: 'image/png' })
 expect(comparison.pass, `World artwork changed ${comparison.changedPixels} pixels`).toBe(true)
 expect(requests.some(path => /\/index-[^/]+\.js$/.test(path))).toBe(true)
 expect(requests.some(path => path.includes('PanoramicNavigation-'))).toBe(false)
 await info.attach('asset-lifecycle.json', { body: JSON.stringify({ renderer: 'SVG CPU', normal, hiddenUrls: 0, requests, comparison: comparison.changedPixels }, null, 2), contentType: 'application/json' })
 await page.addInitScript(() => {
   const original = HTMLCanvasElement.prototype.toBlob
   HTMLCanvasElement.prototype.toBlob = function (callback) {
     HTMLCanvasElement.prototype.toBlob = original
     callback(null)
   }
 })
 await page.reload()
 await expect(page.getByRole('alert').filter({ hasText: 'Some world artwork could not load' })).toBeVisible()
 await page.getByRole('button', { name: 'Retry artwork' }).click()
 await expect(world).toHaveAttribute('data-render-ready', 'true')
 await expect(page.getByRole('button', { name: 'Retry artwork' })).toHaveCount(0)
 await expect(player).toHaveAttribute('data-position', physicalPosition!)
})

test('built graphics settings persist, reduce raster work and retain world controls and cues', async ({ page }, info) => {
 const { boot, position, scene, walkTicks } = await import('./worldJourney.ts')
 const { compareImages } = await import('../scripts/visual-comparison.ts')
 const { RESOURCE_SAVE_KEY } = await import('../src/resourceSession.ts')
 const { GRAPHICS_KEY } = await import('../src/rendering/graphicsPreferences.ts')
 await boot(page, '?renderDiagnostics', 'http://127.0.0.1:4175')
 const world = scene(page)
 const resources = async () => JSON.parse((await world.getAttribute('data-art-resources'))!)
 const original = await resources()
 const save = () => page.evaluate(key => localStorage.getItem(key), RESOURCE_SAVE_KEY)
 const before = await save()
 await expect(page.locator('[data-dev-render-diagnostics],[data-dev-frame-diagnostics]')).toHaveCount(0)
 await page.getByRole('button', { name: 'Help', exact: true }).click()
 await page.getByText('Graphics settings', { exact: true }).click()
 const selector = page.getByRole('combobox', { name: 'World quality' })
 await expect(selector).toHaveValue('Medium')
 await selector.focus()
 await page.keyboard.press('Home')
 await expect(selector).toHaveValue('Low')
 await expect(world).toHaveAttribute('data-world-raster-scale', '0.75')
 await expect.poll(async () => (await resources()).decodedBytes).toBeLessThan(original.decodedBytes)
 expect(await save()).toBe(before)
 await page.keyboard.press('Escape')
 const avatar = page.locator('[data-entity="person:player"] image')
 await expect(avatar).toBeVisible()
 await expect(page.getByRole('meter', { name: 'Health' })).toBeVisible()
 await page.reload()
 await expect.poll(async () => { await page.clock.runFor(50); return world.getAttribute('data-render-ready') }).toBe('true')
 await page.mouse.move(0, 0)
 const low = await page.screenshot({ path: info.outputPath('world-low.png') })
 await page.reload()
 await expect.poll(async () => { await page.clock.runFor(50); return world.getAttribute('data-render-ready') }).toBe('true')
 await expect(world).toHaveAttribute('data-world-raster-scale', '0.75')
 const repeat = await page.screenshot({ path: info.outputPath('world-low-reload.png') })
 const comparison = compareImages(low, repeat)
 await info.attach('world-low-diff.png', { body: comparison.diff, contentType: 'image/png' })
 expect(comparison.pass).toBe(true)
 await page.getByRole('button', { name: 'Help', exact: true }).click()
 await page.getByText('Graphics settings', { exact: true }).click()
 await expect(selector).toHaveValue('Low')
 await selector.selectOption('High')
 await expect(page.locator('[data-world-shadows="dynamic"]')).toHaveCount(1)
 await selector.selectOption('Custom')
 const scale = page.getByRole('slider', { name: 'World render scale' })
 await scale.focus()
 await page.keyboard.press('Home')
 await page.getByRole('combobox', { name: 'Resolution cap' }).selectOption('1.5')
 await expect(world).toHaveAttribute('data-world-raster-scale', '0.5')
 await page.keyboard.press('Escape')
 await world.focus()
 const start = await position(page)
 await walkTicks(page, 'w', 12)
 expect(await position(page)).not.toEqual(start)
 const stored = await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), GRAPHICS_KEY)
 expect(stored).toMatchObject({ preset: 'Custom', custom: { scale: 50, dprCap: 1.5 } })
 await info.attach('graphics-quality.json', { body: JSON.stringify({ backend: 'SVG CPU', original, custom: await resources(), stored, repeatChangedPixels: comparison.changedPixels }, null, 2), contentType: 'application/json' })
})

test('built cockpit honors the quality scale and keeps controls without WebGL 2', async ({ page }, info) => {
 const { boot, scene } = await import('./worldJourney.ts')
 const { ResourceSession, RESOURCE_SAVE_KEY } = await import('../src/resourceSession.ts')
 const { createTopDownState, PLAYER_ID } = await import('../src/topDownRuntime.ts')
 const { point2 } = await import('../src/topDownFrames.ts')
 const { GRAPHICS_KEY } = await import('../src/rendering/graphicsPreferences.ts')
 const initial = createTopDownState('interior', true)
 const world = { ...initial, entities: initial.entities.map(entity => entity.id === PLAYER_ID
   ? { ...entity, anchor: { frame: 'ship:scout' as const, point: point2(0, -3.1) } } : entity) }
 let raw = ''
 const model = new ResourceSession({ getItem: () => null, setItem: (_, value) => { raw = value } },
   world, undefined, undefined, () => Date.parse('2026-11-04T00:00:01Z'))
 model.upgrade(10000, 12)
 expect(model.error).toBe('')
 expect(raw).not.toBe('')
 await page.addInitScript(({ key, seed, graphicsKey }) => {
   if (!localStorage.getItem(key)) localStorage.setItem(key, seed)
   if (!localStorage.getItem(graphicsKey)) localStorage.setItem(graphicsKey, JSON.stringify({ preset: 'Low' }))
   if (!sessionStorage.getItem('deny-test-webgl2')) return
   const original = HTMLCanvasElement.prototype.getContext
   HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...args: unknown[]) {
     return args[0] === 'webgl2' ? null : Reflect.apply(original, this, args)
   } as typeof original
 }, { key: RESOURCE_SAVE_KEY, seed: raw, graphicsKey: GRAPHICS_KEY })
 await boot(page, '', 'http://127.0.0.1:4175')
 const errors: string[] = []
 page.on('pageerror', error => errors.push(error.message))
 await page.keyboard.press('e')
 const canvas = page.locator('canvas')
 await expect(canvas).toBeVisible()
 const measureResolution = () => canvas.evaluate(element => {
   const canvas = element as HTMLCanvasElement
   return { actual: canvas.width, css: canvas.getBoundingClientRect().width, dpr: devicePixelRatio }
 })
 await expect.poll(async () => {
   await page.clock.runFor(50)
   const { actual, css } = await measureResolution()
   return css > 600 && actual === Math.floor(css * .75)
 }).toBe(true)
 const resolution = await measureResolution()
 await info.attach('cockpit-render-scale.json', { body: JSON.stringify(resolution), contentType: 'application/json' })
 await page.getByRole('button', { name: 'Exit cockpit', exact: true }).click()
 await page.evaluate(() => sessionStorage.setItem('deny-test-webgl2', 'yes'))
 await page.reload()
 await expect.poll(async () => { await page.clock.runFor(50); return scene(page).getAttribute('data-render-ready') }).toBe('true')
 await page.keyboard.press('e')
 await expect(page.getByRole('alert').filter({ hasText: 'requires WebGL 2' })).toBeVisible()
 await expect(page.locator('canvas')).toHaveCount(0)
 await page.screenshot({ path: info.outputPath('unsupported-cockpit.png') })
 await page.getByRole('button', { name: 'Exit cockpit', exact: true }).click()
 await expect(scene(page)).toBeVisible()
 await expect(page.locator('[data-entity="person:player"]')).toHaveAttribute('data-position', '0,-3.1')
 expect(errors).toEqual([])
})

test('built planetary material atlas serves all reproducible family variations', async ({ page }, info) => {
 const { planetaryMaterialFamilies, TERRAIN_TILE_PIXELS, TERRAIN_VARIATIONS } = await import('../src/rendering/planetaryMaterials.ts')
 const root = 'http://127.0.0.1:4175'
 const response = await page.request.get(root + '/assets/art/manifest.json')
 expect(response.ok()).toBe(true)
 type Part = { id: string; url: string; rect: [number, number, number, number] }
 const manifest = await response.json() as {
  assets: { id: string; category: string; revision: number; parts: Part[]; provenance: { redistributable: boolean } }[]
 }
 const tiles = planetaryMaterialFamilies.flatMap(family => {
  const asset = manifest.assets.find(asset => asset.id === `terrain.${family}`)
  expect(asset).toMatchObject({ category: 'terrain', revision: 1, provenance: { redistributable: true } })
  expect(asset!.parts).toHaveLength(TERRAIN_VARIATIONS)
  for (const part of asset!.parts) {
   expect(part.url).toMatch(/^[0-9a-f]{64}\.webp$/)
   expect(part.rect.slice(2)).toEqual([TERRAIN_TILE_PIXELS, TERRAIN_TILE_PIXELS])
  }
  return asset!.parts
 })
 await page.goto(root)
 const samples = await page.evaluate(async ({ tiles, variants, size }) => {
  const atlas = new Image()
  atlas.src = `/assets/art/${tiles[0]!.url}`
  await atlas.decode()
  const swatches = document.createElement('canvas')
  swatches.width = variants * size
  swatches.height = tiles.length / variants * size
  swatches.style.cssText = 'position:fixed;inset:0;z-index:1000'
  swatches.id = 'terrain-material-swatches'
  document.body.appendChild(swatches)
  const context = swatches.getContext('2d')!
  return tiles.map(({ rect: [sx, sy, w, h] }, index) => {
   const x = index % variants * size, y = Math.floor(index / variants) * size
   context.drawImage(atlas, sx, sy, w, h, x, y, size, size)
   return [...context.getImageData(x + size / 2, y + size / 2, 1, 1).data]
  })
 }, { tiles, variants: TERRAIN_VARIATIONS, size: TERRAIN_TILE_PIXELS })
 expect(new Set(tiles.map(tile => tile.url)).size).toBe(1)
 expect(samples.every(sample => sample[3] === 255)).toBe(true)
 expect(new Set(samples.map(sample => sample.join(','))).size).toBeGreaterThanOrEqual(planetaryMaterialFamilies.length)
 await page.locator('#terrain-material-swatches').screenshot({ path: info.outputPath('built-planetary-materials.png') })
 await info.attach('atlas-samples.json', { body: JSON.stringify({ tiles, samples }), contentType: 'application/json' })
})

test('LIGHT-958 compares live world quality and retains motion, physical inputs and state', async ({ page }, info) => {
  test.setTimeout(90_000)
  await page.clock.setFixedTime(new Date('2026-11-04T00:00:01Z'))
  await page.goto('http://127.0.0.1:4175/')
  const world = page.locator('.top-down-scene')
  await expect(world).toHaveAttribute('data-render-ready', 'true')
  const captures: Buffer[] = [], results = []
  for (const [quality, lighting, shadows] of [
    ['Low', 'reduced', 'contact'], ['Medium', 'standard', 'contact'], ['High', 'full', 'dynamic'],
  ]) {
    await page.getByRole('button', { name: 'Help', exact: true }).click()
    const selector = page.getByLabel('World quality')
    if (!await selector.isVisible()) await page.getByText('Graphics settings', { exact: true }).click()
    await selector.selectOption(quality)
    await page.keyboard.press('Escape')
    await expect(world).toHaveAttribute('data-render-ready', 'true')
    await expect(page.locator('[data-scout-lighting="powered"]')).toHaveAttribute('data-world-lighting', lighting)
    await expect(page.locator('[data-world-shadows]')).toHaveAttribute('data-world-shadows', shadows)
    await expect(page.locator('[data-surface-light="stellar"]')).toHaveCount(1)
    expect(await page.locator('[data-contact-shadow]').count()).toBeGreaterThan(0)
    const casts = await page.locator('[data-cast-shadow]').count()
    expect(casts > 0).toBe(quality === 'High')
    await page.getByRole('button', { name: 'Pause [P]', exact: true }).click()
    const first = await world.screenshot({ path: info.outputPath(`${quality}-world.png`) })
    const repeat = await world.screenshot({ path: info.outputPath(`${quality}-world-repeat.png`) })
    const { compareImages } = await import('../scripts/visual-comparison.ts')
    expect(compareImages(first, repeat).pass).toBe(true)
    captures.push(first)
    await page.getByRole('button', { name: 'Resume [P]', exact: true }).click()
    const elapsed = await page.evaluate(() => new Promise<number[]>(resolve => {
      const samples: number[] = []
      let previous = 0
      const frame = (now: number) => {
        if (previous > 0) samples.push(now - previous)
        previous = now
        if (samples.length < 40) requestAnimationFrame(frame)
        else resolve(samples.slice(8).sort((a, b) => a - b))
      }
      requestAnimationFrame(frame)
    }))
    results.push({ quality, casts, p50Ms: elapsed[15], p95Ms: elapsed[30], samples: elapsed.length })
  }
  const { compareImages } = await import('../scripts/visual-comparison.ts')
  expect(compareImages(captures[0]!, captures[2]!).pass).toBe(false)
  const player = page.locator('[data-entity="person:player"]')
  const before = await player.getAttribute('data-position')
  await world.focus()
  await page.keyboard.down('w')
  try { await expect(player).not.toHaveAttribute('data-position', before!) }
  finally { await page.keyboard.up('w') }
  await info.attach('lighting-timings.json', { body: JSON.stringify({ results, backend: 'Chromium SVG CPU',
    viewport: page.viewportSize(), dpr: 1, clock: 'fixed wall clock, live RAF timing', input: 'mouse and keyboard' }),
    contentType: 'application/json' })
})
test('SCOUT-AUDIO-962 built Scout acoustics follow paid work and stop on Core power loss', async ({ page }, info) => {
 const { observeAudio } = await import('./audioCapture.ts')
 const { fixture, origin, panel, saved, seed } = await import('./fabricatorFixtures.ts')
 const { boot, scene, walkTicks } = await import('./worldJourney.ts')
 const { FABRICATOR_WATTS } = await import('../src/scoutFabricator.ts')
 await seed(page, fixture('ready', FABRICATOR_WATTS * 12))
 await installAtmosphereRecording(page)
 const audio = await observeAudio(page)
 await boot(page, '', origin)
 expect(await audio()).toEqual([])
 await scene(page).focus()
 await page.keyboard.press('Shift')
 const started = async () => (await audio()).filter(record => record.op === 'start')
 await expect.poll(async () => (await started()).map(record => record.clip)).toEqual(
  expect.arrayContaining([expect.stringMatching(/^scout-core-/), expect.stringMatching(/^scout-ventilation-/)]))
 expect((await started()).some(record => /scout-(bench|fabricator)-/.test(record.clip))).toBe(false)
 await captureAtmosphereScene(page, info, 'quiet-scout')
 await page.keyboard.press('e')
 const fabricator = panel(page)
 await expect(fabricator).toBeVisible()
 await fabricator.getByRole('button', { name: 'Start fabrication' }).click()
 await walkTicks(page, [], 4)
 await expect.poll(async () => (await started()).find(record => /^scout-fabricator-/.test(record.clip))).toBeDefined()
 const fabricating = (await started()).find(record => /^scout-fabricator-/.test(record.clip))!
 expect(fabricating).toMatchObject({ loop: true, channels: 1 })
 expect(fabricating.duration).toBeCloseTo(1, 4)
 expect(fabricating.rms).toBeCloseTo(.075, 2)
 expect(fabricating.peak).toBeLessThan(.72)
 expect(fabricating.seam).toBeLessThan(.006)
 expect(fabricating.pan).toBeLessThan(0)
 await walkTicks(page, [], 10)
 await expect(fabricator).toContainText('Paused · insufficient Core power')
 await captureAtmosphereScene(page, info, 'power-loss')
 const depleted = await saved(page)
 expect(depleted.core.reserveJ60).toBe(0)
 expect(depleted.fabricator.job.powerPaused).toBe(true)
 await expect.poll(async () => (await audio()).filter(record => record.op === 'disconnect').map(record => record.clip)).toEqual(
  expect.arrayContaining([expect.stringMatching(/^scout-core-/), expect.stringMatching(/^scout-fabricator-/)]))
 expect((await started()).filter(record => record.clip === fabricating.clip)).toHaveLength(1)
 await page.keyboard.press('Escape')
 await page.getByRole('button', { name: 'Pause [P]', exact: true }).click()
 await page.clock.runFor(500)
 await expect(page.getByRole('button', { name: 'Resume [P]', exact: true })).toBeVisible()
 expect((await saved(page)).core).toEqual(depleted.core)
 await saveAtmosphereRecording(page, info, 'scout-and-power-loss')
 await info.attach('scout-power-audio.json', { body: JSON.stringify({ records: await audio(), core: depleted.core,
  job: depleted.fabricator.job, input: 'Playwright keyboard/mouse, production preview' }), contentType: 'application/json' })
})

test('SCOUT-AUDIO-962 cockpit round trips retain one playing voice and release it on hide', async ({ page }, info) => {
 const { observeAudio } = await import('./audioCapture.ts')
 const { boot, scene } = await import('./worldJourney.ts')
 const { ResourceSession, RESOURCE_SAVE_KEY } = await import('../src/resourceSession.ts')
 const { serialize } = await import('../src/resourceSaveLocation.ts')
 const { createTopDownState, PLAYER_ID } = await import('../src/topDownRuntime.ts')
 const { point2 } = await import('../src/topDownFrames.ts')
 const initial = createTopDownState('interior', true)
 const world = { ...initial, entities: initial.entities.map(entity => entity.id === PLAYER_ID
  ? { ...entity, anchor: { frame: 'ship:scout' as const, point: point2(0, -3.1) } } : entity) }
 const session = new ResourceSession({ getItem: () => null, setItem: () => {} },
  world, undefined, undefined, () => Date.parse('2026-11-04T00:00:01Z'))
 expect(session.error).toBe('')
 const raw = serialize(session.snapshot)
 await page.addInitScript(({ key, raw }) => { if (!localStorage.getItem(key)) localStorage.setItem(key, raw) }, { key: RESOURCE_SAVE_KEY, raw })
 const audio = await observeAudio(page)
 const cockpit = async () => (await audio()).filter(event => /^scout-cockpit-/.test(event.clip)).map(event => event.op)
 await boot(page, '', 'http://127.0.0.1:4175')
 const tick = await page.locator('main').getAttribute('data-tick')
 for (let round = 0; round < 2; round++) {
  await scene(page).focus()
  await page.clock.runFor(96)
  await page.keyboard.press('e')
  await page.clock.runFor(32)
  await expect(page.locator('main')).toHaveAttribute('data-cockpit-view', 'radar')
  await expect.poll(cockpit).toEqual(['start'])
  await page.getByRole('button', { name: 'Exit cockpit', exact: true }).click()
  await page.clock.runFor(32)
  await expect(page.locator('main')).toHaveAttribute('data-cockpit-view', 'world')
 }
 expect(Number(await page.locator('main').getAttribute('data-tick'))).toBeGreaterThan(Number(tick))
 expect(await cockpit()).toEqual(['start'])
 await page.evaluate(() => window.dispatchEvent(new Event('pagehide')))
 expect(await cockpit()).toEqual(expect.arrayContaining(['start', 'stop']))
 const records = await audio()
 await page.reload()
 await expect.poll(async () => { await page.clock.runFor(50); return scene(page).getAttribute('data-render-ready') }).toBe('true')
 expect(await audio()).toEqual([])
 await expect(page.locator('[data-entity="person:player"]')).toHaveAttribute('data-position', '0,-3.1')
 await info.attach('scout-cockpit-audio.json', { body: JSON.stringify(records), contentType: 'application/json' })
})
test('FIELD-AUDIO-963 door crossing fades cabin sound and plays contact-only steps', async ({ page }, info) => {
 const { observeAudio } = await import('./audioCapture.ts')
 const { boot, position, scene, walkTicks } = await import('./worldJourney.ts')
 const { ResourceSession, RESOURCE_SAVE_KEY } = await import('../src/resourceSession.ts')
 const { serialize } = await import('../src/resourceSaveLocation.ts')
 const { createTopDownState, PLAYER_ID } = await import('../src/topDownRuntime.ts')
 const { point2 } = await import('../src/topDownFrames.ts')
 const initial = createTopDownState('interior', true)
 const world = { ...initial, entities: initial.entities.map(entity => entity.id === PLAYER_ID
  ? { ...entity, anchor: { frame: 'ship:scout' as const, point: point2(0, 4.7) } } : entity) }
 const session = new ResourceSession({ getItem: () => null, setItem: () => {} },
  world, undefined, undefined, () => Date.parse('2026-11-04T00:00:01Z'))
 expect(session.error).toBe('')
 const raw = serialize(session.snapshot)
 await page.addInitScript(({ key, raw }) => { if (!localStorage.getItem(key)) localStorage.setItem(key, raw) }, { key: RESOURCE_SAVE_KEY, raw })
 await installAtmosphereRecording(page)
 const audio = await observeAudio(page)
 await boot(page, '', 'http://127.0.0.1:4175')
 const player = page.locator('[data-entity="person:player"]')
 const clips = async () => (await audio()).filter(item => item.op === 'start')
 await page.getByRole('button', { name: 'Close door', exact: true }).click()
 await expect.poll(async () => (await clips()).filter(item => /^scout-cockpit-/.test(item.clip))).toHaveLength(1)
 await walkTicks(page, 's', 40)
 await expect(player).toHaveAttribute('data-frame', 'ship:scout')
 expect((await clips()).filter(item => /^step-/.test(item.clip))).toHaveLength(0)

 await page.getByRole('button', { name: 'Open door', exact: true }).click()
 await walkTicks(page, 's', 60)
 await expect(player).toHaveAttribute('data-frame', 'planet:fixture')
 await expect.poll(async () => (await clips()).filter(item => /^step-regolith-/.test(item.clip)).length).toBeGreaterThan(0)
 const exit = (await audio()).find(item => item.op === 'stop' && /^scout-ventilation-/.test(item.clip))
 expect(exit?.op).toBe('stop')
 if (exit?.op === 'stop') expect(exit.fade).toBeCloseTo(.45, 2)
 await captureAtmosphereScene(page, info, 'expedition')
 const outsideSteps = (await clips()).filter(item => /^step-regolith-/.test(item.clip))
 expect(outsideSteps.every(item => item.cutoff <= 1050 && item.gain < .6 && !item.loop)).toBe(true)

 await walkTicks(page, 'w', 80)
 await expect(player).toHaveAttribute('data-frame', 'ship:scout')
 await expect.poll(async () => (await clips()).filter(item => /^scout-ventilation-/.test(item.clip))).toHaveLength(2)
 const cabinStarts = (await clips()).filter(item => /^scout-ventilation-/.test(item.clip))
 expect(cabinStarts[1]?.fade).toBeCloseTo(.45, 2)
 await expect.poll(async () => (await clips()).filter(item => /^step-deck-/.test(item.clip)).length).toBeGreaterThan(0)
 expect((await clips()).filter(item => /^step-deck-/.test(item.clip)).every(item => item.cutoff > 19000)).toBe(true)

 await page.getByRole('button', { name: 'Help', exact: true }).click()
 await page.getByText('Audio settings', { exact: true }).click()
 const gain = page.getByRole('slider', { name: 'Character and tools volume' })
 await gain.focus()
 await page.keyboard.press('Home')
 await expect(gain).toHaveValue('0')
 await page.keyboard.press('Escape')
 await scene(page).focus()
 const stepCount = (await clips()).filter(item => /^step-/.test(item.clip)).length
 const before = await position(page)
 await walkTicks(page, 'w', 32)
 expect(await position(page)).not.toEqual(before)
 expect((await clips()).filter(item => /^step-/.test(item.clip))).toHaveLength(stepCount)
 await saveAtmosphereRecording(page, info, 'expedition')
 await info.attach('field-door-audio.json', { body: JSON.stringify(await audio()), contentType: 'application/json' })
})

test('FIELD-AUDIO-963 built gathering advances real mineral work with distinct contact clips', async ({ page }, info) => {
 const { observeAudio } = await import('./audioCapture.ts')
 const { boot, walkTicks } = await import('./worldJourney.ts')
 const { RESOURCE_SAVE_KEY } = await import('../src/resourceSession.ts')
 await installAtmosphereRecording(page)
 const audio = await observeAudio(page)
 await boot(page, '', 'http://127.0.0.1:4175')
 await walkTicks(page, 'w', 75)
 await walkTicks(page, 'a', 25)
 const tools = async () => (await audio()).filter(item => item.op === 'start' && /^mine-mineral-/.test(item.clip))
 expect(await tools()).toEqual([])
 await page.getByRole('button', { name: 'Equip gathering tool' }).click()
 await page.keyboard.press('e')
 await walkTicks(page, [], 30)
 await expect.poll(async () => new Set((await tools()).map(item => item.clip)).size).toBeGreaterThan(1)
 await captureAtmosphereScene(page, info, 'gathering')
 await walkTicks(page, [], 32)
 await page.keyboard.press('Escape')
 await walkTicks(page, [], 15)
 const clips = await tools()
 const state = await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), RESOURCE_SAVE_KEY)
 expect(state.inventory.quantities.mineral).toBe(1000)
 expect(state.sources['source:landing:mineral:01'].remainingGrams).toBe(59000)
 expect(clips.every(item => item.op === 'start' && !item.loop && item.cutoff <= 1050 && item.channels === 1)).toBe(true)
 await walkTicks(page, [], 30)
 expect(await tools()).toEqual(clips)
 await saveAtmosphereRecording(page, info, 'gathering')
 await info.attach('field-mining-audio.json', { body: JSON.stringify({ records: await audio(), pickedGrams: 1000,
  remainingGrams: state.sources['source:landing:mineral:01'].remainingGrams }), contentType: 'application/json' })
})

test('FIELD-AUDIO-963 canonical Moon ice uses distinct suit transmission with no exterior bed', async ({ page }, info) => {
 const { observeAudio } = await import('./audioCapture.ts')
 const { boot, position, walkTicks } = await import('./worldJourney.ts')
 const { terrainArtSave } = await import('./terrainArtFixtures.ts')
 const { seed, origin } = await import('./fabricatorFixtures.ts')
 await seed(page, terrainArtSave('vesper-moon', [0, 1, 0]))
 const audio = await observeAudio(page)
 await boot(page, '', origin)
 const before = await position(page)
 await walkTicks(page, 'a', 62)
 expect(await position(page)).not.toEqual(before)
 const starts = async () => (await audio()).filter(item => item.op === 'start')
 await expect.poll(async () => (await starts()).filter(item => /^step-ice-/.test(item.clip)).length).toBeGreaterThan(0)
 const contact = (await starts()).filter(item => /^step-/.test(item.clip))
 expect(contact.every(item => /^step-ice-/.test(item.clip) && item.cutoff <= 1050 && !item.loop)).toBe(true)
 expect((await starts()).some(item => item.loop)).toBe(false)
 await info.attach('field-cold-audio.json', { body: JSON.stringify({ before, after: await position(page), records: await audio() }),
  contentType: 'application/json' })
})

test('MUSIC-964 deliberate discovery plays a stereo cue, then pause and mute prevent stale playback', async ({ page }, info) => {
 test.setTimeout(90_000)
 const { boot, scene } = await import('./worldJourney.ts')
 const { observeAudio } = await import('./audioCapture.ts')
 const audio = await observeAudio(page)
 const music = async () => (await audio()).filter(event => event.clip.startsWith('music-'))
 await boot(page, '', 'http://127.0.0.1:4175')
 await page.keyboard.press('m')
 const notebook = page.getByRole('dialog', { name: 'Field notebook' })
 await expect(notebook.getByRole('button', { name: 'Inspect west boulder' })).toBeVisible()
 expect(await music()).toEqual([])
 await notebook.getByRole('button', { name: 'Mark current location' }).click()
 await expect(notebook.getByLabel('Known places').locator('li')).toHaveCount(1)
 expect(await music()).toEqual([])
 await notebook.getByRole('button', { name: 'Inspect west boulder' }).click()
 await expect(notebook.getByLabel('Known places')).toContainText('known physical source')
 await expect.poll(music).toMatchObject([{ op: 'start', clip: expect.stringMatching(/^music-discovery-/), channels: 2, fade: expect.closeTo(1.2, 4) }])
 await page.keyboard.press('Escape')
 await page.getByRole('button', { name: /Pause/, exact: false }).click()
 await expect.poll(async () => (await music()).find(event => event.op === 'stop')).toMatchObject({ fade: expect.closeTo(1.2, 4) })
 const started = (await music()).filter(event => event.op === 'start')
 await page.getByRole('button', { name: /Resume/, exact: false }).click()
 await page.clock.runFor(250)
 expect((await music()).filter(event => event.op === 'start')).toEqual(started)
 await page.getByRole('button', { name: 'Help', exact: true }).click()
 await page.getByText('Audio settings', { exact: true }).click()
 const volume = page.getByRole('slider', { name: /Music volume/ })
 await volume.focus()
 await page.keyboard.press('Home')
 await expect(volume).toHaveValue('0')
 await info.attach('music-web-audio.json', { body: JSON.stringify(await music(), null, 2), contentType: 'application/json' })
 await page.reload()
 await expect.poll(async () => { await page.clock.runFor(50); return scene(page).getAttribute('data-render-ready') }).toBe('true')
 await page.keyboard.press('m')
 await expect(notebook.getByLabel('Known places')).toContainText('known physical source')
 await notebook.getByRole('button', { name: 'Inspect west boulder' }).click()
 await page.clock.runFor(250)
 expect(await music()).toEqual([])
 await page.keyboard.press('Escape')
 await page.getByRole('button', { name: 'Help', exact: true }).click()
 await page.getByText('Audio settings', { exact: true }).click()
 await expect(volume).toHaveValue('0')
})

test('FEEDBACK-966 Web Audio follows rejected, reviewed, committed and completed equipment actions', async ({ page }, info) => {
 test.setTimeout(120_000)
 const { boot } = await import('./worldJourney.ts')
 const { fixture, seed, panel, saved, origin } = await import('./fabricatorFixtures.ts')
 const { observeAudio } = await import('./audioCapture.ts')
 // Start close to completion while leaving enough admitted ticks for audio unlock.
 await seed(page, fixture('powered', undefined, 1150))
 const audio = await observeAudio(page)
 const cues = async () => (await audio()).filter(event => event.op === 'start' && /^ui-/.test(event.clip)).map(event => event.clip.replace(/-[^-]+\.mp3$/, ''))
 await page.emulateMedia({ reducedMotion: 'no-preference' })
 await boot(page, '', origin)
 const dialog = panel(page)
 await page.getByRole('button', { name: 'Use Fabricator' }).click()
 await expect(dialog).toBeFocused()
 expect(await dialog.evaluate(el => getComputedStyle(el).animationDuration)).toBe('0.18s')
 const before = await saved(page)
 expect(before.fabricator.job).not.toBeNull()
 expect(await cues()).not.toContain('ui-complete')
 const amount = dialog.getByRole('textbox', { name: 'Amount in grams' })
 await amount.fill('0')
 await dialog.getByRole('button', { name: 'Review withdrawal' }).click()
 await expect(dialog.getByLabel('Container feedback')).toContainText('positive whole number')
 await expect.poll(cues).toContain('ui-reject')
 expect((await saved(page)).inventory).toEqual(before.inventory)
 await amount.fill('333')
 await dialog.getByRole('button', { name: 'Review withdrawal' }).click()
 await expect.poll(cues).toContain('ui-confirm')
 expect((await saved(page)).inventory).toEqual(before.inventory)
 await dialog.getByRole('button', { name: 'Confirm withdraw' }).click()
 await expect(dialog.getByLabel('Container feedback')).toContainText('Saved: withdrew 333 g')
 await expect.poll(cues).toContain('ui-withdraw')
 expect((await saved(page)).inventory.quantities.mineral).toBe(333)
 await page.clock.runFor(1000)
 await expect(dialog.locator('[data-fabricator-tray]')).toContainText('1 Field marker kit')
 await expect.poll(cues).toContain('ui-complete')
 expect((await cues()).filter(cue => cue === 'ui-complete')).toHaveLength(1)
 await page.keyboard.press('Escape')
 await expect(dialog).not.toBeVisible()
 await page.emulateMedia({ reducedMotion: 'reduce' })
 await page.getByRole('button', { name: 'Use Fabricator' }).click()
 await expect(dialog).toBeFocused()
 expect(await dialog.evaluate(el => getComputedStyle(el).animationDuration)).toBe('0s')
 const { compareImages } = await import('../scripts/visual-comparison.ts')
 const still = await page.screenshot({ path: info.outputPath('fabricator-reduced.png') })
 expect(compareImages(still, await page.screenshot({ path: info.outputPath('fabricator-reduced-repeat.png') })).changedPixels).toBe(0)
 await info.attach('interface-audio.json', { body: JSON.stringify(await audio()), contentType: 'application/json' })
})

test('FEEDBACK-966 actual critical damage sounds once and keeps its visual warning and focus when muted', async ({ page }, info) => {
 test.setTimeout(90_000)
 const { boot } = await import('./worldJourney.ts')
 const { ResourceSession } = await import('../src/resourceSession.ts')
 const { createTopDownState, PLAYER_ID } = await import('../src/topDownRuntime.ts')
 const { point2 } = await import('../src/topDownFrames.ts')
 const { seed, origin } = await import('./fabricatorFixtures.ts')
 const { observeAudio } = await import('./audioCapture.ts')
 let raw = ''
 const initial = createTopDownState('exterior', true)
 const world = { ...initial, entities: initial.entities.map(entity => entity.id === PLAYER_ID
   ? { ...entity, anchor: { frame: 'planet:fixture' as const, point: point2(129, 0) } } : entity) }
 const session = new ResourceSession({ getItem: () => raw || null, setItem: (_, value) => { raw = value } },
   world, undefined, undefined, () => Date.parse('2026-11-04T00:00:01Z'))
 session.survival = { ...session.survival, health: 47 }
 session.checkpoint()
 expect(session.error).toBe('')
 await seed(page, raw)
 await installAtmosphereRecording(page)
 const audio = await observeAudio(page)
 const critical = async () => (await audio()).filter(event => event.op === 'start' && event.clip.startsWith('ui-critical-'))
 await boot(page, '', origin)
 const helpButton = page.getByRole('button', { name: 'Help', exact: true })
 await helpButton.click()
 const help = page.getByRole('dialog', { name: 'Surface controls' })
 const heading = help.getByRole('heading', { name: 'Surface controls' })
 const warnings = help.getByRole('status', { name: 'Persistent warnings' })
 await expect(heading).toBeFocused()
 expect(await critical()).toHaveLength(0)
 await page.clock.runFor(750)
 await expect(warnings).toContainText('Critical condition', { ignoreCase: true })
 await expect.poll(critical).toHaveLength(1)
 await captureAtmosphereScene(page, info, 'hazard')
 await expect(heading).toBeFocused()
 await page.clock.runFor(350)
 expect(await critical()).toHaveLength(1)
 await help.getByText('Audio settings', { exact: true }).click()
 const gain = help.getByRole('slider', { name: /Warnings volume/ })
 await gain.focus()
 await page.keyboard.press('Home')
 await expect(gain).toHaveValue('0')
 await expect(gain).toBeFocused()
 await expect(warnings).toContainText('Low health')
 await page.clock.runFor(250)
 expect(await critical()).toHaveLength(1)
 await page.screenshot({ path: info.outputPath('muted-critical-warning.png') })
 await page.keyboard.press('Escape')
 await expect(helpButton).toBeFocused()
 await saveAtmosphereRecording(page, info, 'hazard-and-accessibility')
 await info.attach('critical-warning-audio.json', { body: JSON.stringify(await audio()), contentType: 'application/json' })
})
