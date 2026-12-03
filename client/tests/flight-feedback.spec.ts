import { installAtmosphereRecording, saveAtmosphereRecording } from './atmosphereEvidence.ts'
import { test, expect } from '@playwright/test'
import { NavigationRuntime } from '../src/navigationRuntime.ts'
import { ResourceSession } from '../src/resourceSession.ts'
import { SAMPLE_BODIES } from '../src/sampleUniverse.ts'
import { enterCockpit, leaveCockpit } from '../src/cockpit.ts'
import { createTopDownState, PLAYER_ID, requestInteraction } from '../src/topDownRuntime.ts'
import { point2 } from '../src/topDownFrames.ts'
import { compareImages } from '../scripts/visual-comparison.ts'
import { observeAudio } from './audioCapture.ts'
import { seed, saved, origin } from './fabricatorFixtures.ts'
import { boot } from './worldJourney.ts'

// Keep action traces and originals while avoiding concurrent WebGL filmstrip readbacks.
test.use({ trace: { mode: 'on', snapshots: false, screenshots: false, sources: true } })

function flightSave(flying = false) {
 const world = createTopDownState('interior', true)
 const place = (state: typeof world, y: number) => ({ ...state, entities: state.entities.map(entity => entity.id === PLAYER_ID
   ? { ...entity, anchor: { frame: 'ship:scout' as const, point: point2(0, y) } } : entity) })
 const closed = requestInteraction(place(world, 4.7), 'scout:entry')
 expect(closed.scoutLocation.boardingDoor).toBe('closed')
 const chair = place(closed, -3.1)
 const initial = flying ? enterCockpit({ ...chair, selectedId: 'scout:chair' }) : chair
 let raw = ''
 const session = new ResourceSession({ getItem: () => raw || null, setItem: (_, value) => { raw = value } },
   initial, undefined, undefined, () => Date.parse('2026-11-04T00:00:01Z'))
 expect(session.upgrade(10000, 12)).toBe(true)
 if (flying) {
   expect(session.transitionScout({ kind: 'begin-takeoff' }, session.snapshot.revision, session.world.cockpit)).toBe(true)
   const navigation = new NavigationRuntime(SAMPLE_BODIES, session.world.scoutLocation)
   navigation.advance(4)
   navigation.advance(2)
   expect(navigation.clock.state.mode).toBe('flying')
   navigation.scanner.select('vesper')
   session.world = leaveCockpit(session.world)
   session.checkpoint()
 }
 expect(session.error).toBe('')
 expect(raw).not.toBe('')
 return raw
}

test('FLIGHT-967 sensor fade and hull audio follow production takeoff and coast', async ({ page }, info) => {
 test.setTimeout(120_000)
 page.setDefaultTimeout(10_000)
 await seed(page, flightSave())
 await page.emulateMedia({ reducedMotion: 'no-preference' })
 await page.addInitScript(() => {
   const records: { duration: string; hitTesting: string }[] = []
   Object.defineProperty(window, 'salimonTransitions', { value: records })
   new MutationObserver(changes => {
     for (const change of changes) for (const node of change.addedNodes) {
       if (!(node instanceof HTMLElement) || !node.matches('[data-sensor-transition]')) continue
       const style = getComputedStyle(node)
       records.push({ duration: style.animationDuration, hitTesting: style.pointerEvents })
     }
   }).observe(document, { childList: true, subtree: true })
 })
 await installAtmosphereRecording(page)
 const audio = await observeAudio(page)
 const records = async () => (await audio()).filter(event => event.clip.startsWith('flight-'))
 const observed = (clip: string, operation: 'start' | 'stop') => expect.poll(async () =>
   (await records()).filter(event => event.clip.startsWith(clip) && event.op === operation).length)
 const advances = async (durationMs: number) => {
   const milliseconds = Math.ceil(durationMs)
   for (let elapsed = 0; elapsed < milliseconds; elapsed += 100) {
     await page.clock.fastForward(Math.min(100, milliseconds - elapsed))
   }
 }
 await boot(page, '', origin)
 const main = page.locator('main'), panoramic = page.getByRole('region', { name: 'Panoramic navigation' })
 const enter = page.getByRole('button', { name: 'Use cockpit', exact: true })
 const exit = panoramic.getByRole('button', { name: 'Exit cockpit' })
 const mode = (name: string) => panoramic.locator(`[data-flight-feedback="${name}"]`)
 const ship = async () => JSON.parse((await main.getAttribute('data-ship'))!)
 const clocks = async () => ({ ship: (await ship()).tick as number, world: Number(await main.getAttribute('data-tick')) })
 const transitions = () => page.evaluate(() => Reflect.get(window, 'salimonTransitions') as { duration: string; hitTesting: string }[])
 await expect(enter).toBeVisible()
 await enter.click()
 await expect(panoramic).toBeVisible()
 await expect.poll(transitions).toEqual([{ duration: '0.32s', hitTesting: 'none' }])
 const canvas = panoramic.locator('canvas')
 await expect.poll(async () => {
   await page.clock.runFor(64)
   return await canvas.count() ? canvas.getAttribute('aria-label') : null
 }).toBe('Panoramic universe')
 const renderer = await canvas.evaluate(element => {
   const gl = (element as HTMLCanvasElement).getContext('webgl2')!
   return gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info')!.UNMASKED_RENDERER_WEBGL) as string
 })
 expect(renderer).toContain('SwiftShader')
 await canvas.focus()
 const initialView = await panoramic.getAttribute('data-observation')
 await page.keyboard.down('w'); await advances(300); await page.keyboard.up('w')
 const look = await panoramic.getAttribute('data-observation')
 expect(look).not.toBe(initialView)
 const takeoff = panoramic.getByRole('button', { name: 'Take off', exact: true })
 await takeoff.click()
 await expect(mode('startup')).toContainText('Engine startup')
 await expect(takeoff).toBeDisabled()
 await observed('flight-start-', 'start').toBe(1)
 await advances(1000)
 await expect(mode('lift')).toContainText('Automatic lift')
 await observed('flight-drive-', 'start').toBe(1)
 await page.mouse.move(1, 1)
 const lift = await page.screenshot({ path: info.outputPath('lift.png'), timeout: 25_000 })
 const liftRepeat = compareImages(lift, await page.screenshot({ path: info.outputPath('lift-repeat.png'), timeout: 25_000 }))
 expect(liftRepeat.pass).toBe(true)
 const masked = await page.addStyleTag({ content: '.flight-feedback { visibility: hidden !important; }' })
 const negative = compareImages(lift, await page.screenshot({ path: info.outputPath('negative-no-flight-feedback.png'), timeout: 25_000 }))
 expect(negative.pass).toBe(false)
 await masked.evaluate(element => element.parentNode?.removeChild(element))
 await exit.click()
 await expect(main).toHaveAttribute('data-cockpit-view', 'world')
 await expect(page.locator('[data-entity][data-frame="planet:fixture"]')).toHaveCount(0)
 const beforeCabin = await clocks()
 await advances(500)
 const inCabin = await clocks()
 expect(inCabin.world - beforeCabin.world).toBeGreaterThan(20)
 expect(inCabin.ship - beforeCabin.ship).toBe(inCabin.world - beforeCabin.world)
 await enter.click()
 await expect(panoramic).toHaveAttribute('data-observation', look!)
 await expect.poll(async () => {
   await page.clock.runFor(64)
   return await canvas.count() ? canvas.getAttribute('aria-label') : null
 }).toBe('Panoramic universe')
 expect(await canvas.evaluate(element => (element as HTMLCanvasElement).getContext('webgl2')?.isContextLost())).toBe(false)
 await observed('flight-drive-', 'start').toBe(1)
 await expect.poll(transitions).toHaveLength(3)
 await advances(5000)
 await expect(mode('coast')).toContainText('Coasting')
 await observed('flight-drive-', 'stop').toBe(1)
 const throttle = panoramic.getByRole('slider', { name: 'Throttle' })
 await throttle.press('ArrowRight')
 await page.clock.runFor(64)
 await expect(mode('thrust')).toContainText('Forward thrust')
 await expect(mode('thrust').getByRole('meter', { name: 'Propulsion load' })).toHaveAttribute('value', '0.01')
 await observed('flight-drive-', 'start').toBe(2)
 await canvas.focus()
 await page.keyboard.press('Space')
 await page.clock.runFor(64)
 await expect(mode('coast')).toBeVisible()
 await observed('flight-drive-', 'stop').toBe(2)
 await saveAtmosphereRecording(page, info, 'takeoff')
 await info.attach('takeoff-observations.json', { body: JSON.stringify({ renderer, beforeCabin, inCabin,
   transitions: await transitions(), audio: await records(), liftRepeat: liftRepeat.changedPixels,
   hiddenIndicator: negative.changedPixels }), contentType: 'application/json' })
})

test('FLIGHT-967 committed touchdown plays once across the automatic cockpit exit and reload', async ({ page }, info) => {
 test.setTimeout(120_000)
 page.setDefaultTimeout(10_000)
 await seed(page, flightSave(true))
 await installAtmosphereRecording(page)
 const audio = await observeAudio(page)
 const records = async () => (await audio()).filter(event => event.clip.startsWith('flight-'))
 const observed = (clip: string, operation: 'start' | 'stop') => expect.poll(async () =>
   (await records()).filter(event => event.clip.startsWith(clip) && event.op === operation).length)
 const epoch = new Date('2026-11-04T00:00:00Z')
 await page.clock.install({ time: epoch })
 await page.clock.pauseAt(new Date(epoch.getTime() + 1000))
 await page.goto(`${origin}/?scene=expedition`)
 const main = page.locator('main'), panoramic = page.getByRole('region', { name: 'Panoramic navigation' })
 const ship = async () => JSON.parse((await main.getAttribute('data-ship'))!)
 const enter = page.getByRole('button', { name: 'Use cockpit', exact: true })
 await expect.poll(async () => { await page.clock.runFor(64); return enter.isVisible() }).toBe(true)
 expect((await ship()).mode).toBe('flying')
 await enter.press('Enter')
 await page.clock.runFor(96)
 const land = panoramic.getByRole('button', { name: 'Land', exact: true })
 await expect(land).toBeEnabled()
 await land.press('Enter')
 await expect(panoramic.locator('[data-flight-feedback="landing"]')).toContainText('Landing sequence')
 await expect(land).toBeDisabled()
 await observed('flight-landing-', 'start').toBe(1)
 const landing = JSON.parse((await main.getAttribute('data-scout-location'))!).landing
 for (let elapsed = 0; elapsed < (landing.durationTicks - 12) * 1000 / 60; elapsed += 100) {
   await page.clock.fastForward(100)
 }
 // Let the browser paint the handoff while the real frame clock advances.
 await page.clock.resume()
 await expect.poll(async () => {
   const state = await ship()
   return { mode: state.mode, tick: state.tick, feedback: await page.getByLabel('Survival condition').innerText() }
 }, { timeout: 20_000, intervals: [20, 50] }).toMatchObject({ mode: 'grounded' })
 await expect(main).toHaveAttribute('data-cockpit-view', 'world')
 await expect(page.getByLabel('Survival condition')).toContainText('Touchdown · Scout grounded.')
 await expect(main).toHaveAttribute('data-surface-bound', 'true')
 await observed('flight-landing-', 'stop').toBe(1)
 await observed('flight-touchdown-', 'start').toBe(1)
 await expect(page.locator('[data-sensor-transition]')).toHaveCount(0)
 await expect(page.locator('[data-world-shadows] [data-contact-shadow]').first()).toBeVisible()
 await expect(page.locator('[data-touchdown-dust]')).toHaveCount(0)
 await expect(page.locator('.top-down-scene')).toHaveAttribute('data-render-ready', 'true')
 await page.screenshot({ path: info.outputPath('touchdown-ground.png'), timeout: 25_000 })
 await saveAtmosphereRecording(page, info, 'landing')
 const evidence = { audio: await records(), landed: await ship() }
 await page.evaluate(() => window.dispatchEvent(new Event('pagehide')))
 const landed = await saved(page)
 await page.reload()
 await expect(main).toHaveAttribute('data-surface-bound', 'true')
 await expect(page.getByRole('status').filter({ hasText: 'Saved expedition restored' })).toBeVisible()
 const restored = await ship()
 expect(restored.mode).toBe('grounded')
 expect(restored.contact.bodyId).toBe(landed.scout.ship.contact.bodyId)
 expect(await records()).toEqual([])
 expect((await saved(page)).inventory).toEqual(landed.inventory)
 await info.attach('touchdown-observations.json', { body: JSON.stringify(evidence), contentType: 'application/json' })
})
