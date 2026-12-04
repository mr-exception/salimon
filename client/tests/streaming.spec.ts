import {test,expect,type Page} from '@playwright/test'
import {ResourceSession,RESOURCE_SAVE_KEY} from '../src/resourceSession.ts'
import {createTopDownState,PLAYER_ID} from '../src/topDownRuntime.ts'
import {surfaceScoutLocation} from '../src/scoutLocation.ts'
import {resolveSurface,siteEntities} from '../src/surfaceSite.ts'
import {planetDefinition} from '../src/planetDefinition.ts'
import {localToSurface,surfaceRegion} from '../src/surfaceCoordinates.ts'
import {point2} from '../src/topDownFrames.ts'
import {compareImages} from '../scripts/visual-comparison.ts'
import {boot,position,walkBatchedTicks} from './worldJourney'
import {vesperWalkingSave} from './walkingFixtures'

function fixture(x=-20) {
  // Original flat publication deliberately exercises unrestricted walking; P02's
  // separate built terrain scenario verifies slope blocking on the v2 sampler.
  const definition=planetDefinition('vesper-moon')
  const address={bodyId:definition.bodyId,radialM:[definition.radiusM+5,0,0] as const,yaw:0}
  const location=surfaceScoutLocation(address),site=resolveSurface(address),base=createTopDownState()
  const anchor={frame:'planet:fixture' as const,point:point2(x,-20)}
  const world={...base,scoutLocation:location,frames:site.frames,camera:{...base.camera,anchor},entities:[...base.entities.filter(e=>e.layer!=='terrain').map(e=>e.id===PLAYER_ID?{...e,anchor}:e),...siteEntities(site)]}
  const session=new ResourceSession({getItem:()=>null,setItem:()=>{}},world,undefined,undefined,()=>Date.parse('2026-11-04T00:00:00Z'))
  expect(session.error).toBe('')
  return JSON.stringify(session.snapshot,(_,v)=>typeof v==='bigint'?String(v):v)
}

async function loadWalkingFixture(page: Page, raw: string) {
  await page.addInitScript(({key,value})=>{if(!localStorage.getItem(key))localStorage.setItem(key,value)},{key:RESOURCE_SAVE_KEY,value:raw})
  await boot(page,'','http://127.0.0.1:4175')
}

async function saveWalkingState(page: Page) {
  await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')))
  return page.evaluate(key=>JSON.parse(localStorage.getItem(key)!),RESOURCE_SAVE_KEY)
}

const physical=(saved:Awaited<ReturnType<typeof saveWalkingState>>)=>localToSurface(saved.location.anchor.chart??surfaceRegion(saved.scout.surface),saved.location.anchor.point.offsetM.slice(0,2))

// Start each 170 m trip at the opposite end of the published Vesper safe area.
// A lateral offset keeps the route clear of the actual Scout hull.
for (const [out,back,landing,start] of [
  ['a','d',[64,0],[0,-20]], ['d','a',[-64,0],[0,-20]],
  ['w','s',[0,64],[-20,0]], ['s','w',[0,-64],[-20,0]],
] as const) {
  test(`STREAM-849 built ${out} crosses a physical region and returns to the Scout`,async({page},info)=>{
    test.setTimeout(600000)
    const errors:string[]=[]
    page.on('pageerror',e=>errors.push(e.message))
    await loadWalkingFixture(page,vesperWalkingSave(landing,start))
    const initial=await saveWalkingState(page),origin=physical(initial)
    const scout=page.locator('[data-entity="ship:scout"]'), player=page.locator('[data-entity="person:player"]')
    await expect(scout).toHaveCount(1)
    const before=await page.screenshot({path:info.outputPath('scout-near.png')})
    await walkBatchedTicks(page,out,4250)
    const far=await saveWalkingState(page),distance=Math.hypot(...physical(far).radialM.map((n,i)=>n-origin.radialM[i]!))
    expect(distance).toBeGreaterThan(169);expect(distance).toBeLessThan(171)
    expect(surfaceRegion(physical(far)).id).not.toBe(surfaceRegion(origin).id)
    await expect(scout).toHaveCount(0)
    await expect(player).toHaveCount(1)
    if(out==='a') {
      await page.clock.runFor(1600)
      const a=await page.screenshot({path:info.outputPath('region-far.png')}),b=await page.screenshot({path:info.outputPath('region-far-repeat.png')})
      expect(compareImages(a,b).pass).toBe(true);expect(compareImages(before,a).pass).toBe(false)
    }
    await walkBatchedTicks(page,back,4250)
    const returned=await saveWalkingState(page)
    expect(Math.hypot(...physical(returned).radialM.map((n,i)=>n-origin.radialM[i]!))).toBeLessThan(.001)
    await expect(scout).toHaveCount(1)
    expect(errors).toEqual([])
    await info.attach('streaming-state.json',{body:JSON.stringify({out,far:far.location,returned:returned.location,distance,viewport:info.project.use.viewport,dpr:1,input:'Playwright keyboard',position:await position(page)}),contentType:'application/json'})
  })
}

test('STREAM-849 built chart handoff preserves the physical route and Scout across reload',async({page},info)=>{
  test.setTimeout(600000)
  const errors:string[]=[]
  page.on('pageerror',e=>errors.push(e.message))
  // The Scout sits at the west edge. A 260 m walk crosses the chart threshold
  // just past the east edge, with only a short exposure before turning back.
  await loadWalkingFixture(page,vesperWalkingSave([-128,0],[1,-20]))
  const initial=await saveWalkingState(page), start=physical(initial)
  await walkBatchedTicks(page,'d',6500)
  const rebased=await saveWalkingState(page);expect(rebased.location.anchor.chart).toBeTruthy()
  await page.reload();await page.clock.runFor(200)
  const replay=await saveWalkingState(page);expect(physical(replay)).toEqual(physical(rebased))
  expect(replay.sources).toEqual(initial.sources)
  const scout=page.locator('[data-entity="ship:scout"]')
  await expect(scout).toHaveCount(0)
  await walkBatchedTicks(page,'a',6500)
  await expect(scout).toHaveCount(1)
  expect(Math.hypot(...physical(await saveWalkingState(page)).radialM.map((n,i)=>n-start.radialM[i]!))).toBeLessThan(.001)
  expect(errors).toEqual([])
  await info.attach('chart-handoff.json',{body:JSON.stringify({rebased,replay,viewport:info.project.use.viewport,dpr:1,input:'Playwright keyboard',position:await position(page)}),contentType:'application/json'})
})

test('built artwork stays bounded across repeated physical region transitions', async ({ page }, info) => {
  await page.addInitScript(({ key, value }) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, value)
  }, { key: RESOURCE_SAVE_KEY, value: fixture(-31.5) })
  await boot(page, '', 'http://127.0.0.1:4175')
  const world = page.locator('.top-down-scene')
  const art = async () => {
    await expect(world).toHaveAttribute('data-render-ready', 'true')
    return JSON.parse((await world.getAttribute('data-art-resources'))!)
  }
  const address = JSON.parse(fixture(-31.5)).scout.surface
  const chart = surfaceRegion(address)
  const physical = async () => {
    const [x, y] = await position(page)
    return localToSurface(chart, [x!, y!])
  }
  const start = await physical()
  const records = []
  const capture = (name: string) => world.screenshot({
    path: info.outputPath(name),
    style: '.survival-hud,.resource-hud,.top-down-bottom,.exploration-hud { visibility: hidden }',
  })
  const captures: Buffer[] = []
  const initial = await art()
  for (let round = 0; round < 2; round++) {
    await walkBatchedTicks(page, 'a', 48)
    const far = await physical()
    expect(surfaceRegion(far).id).not.toBe(surfaceRegion(start).id)
    const away = await art()
    expect(away.decodedBytes).toBeLessThan(128 * 1024 * 1024)
    await walkBatchedTicks(page, 'd', 48)
    for (let settle = 0; settle < 7; settle++) await page.clock.fastForward(200)
    expect(surfaceRegion(await physical()).id).toBe(surfaceRegion(start).id)
    expect(await art()).toEqual(initial)
    records.push({ round, far, away, returned: await physical() })
    captures.push(await capture(`region-return-${round}.png`))
  }
  const comparison = compareImages(captures[0]!, captures[1]!)
  await info.attach('region-diff.png', { body: comparison.diff, contentType: 'image/png' })
  expect(comparison.pass).toBe(true)
  await info.attach('region-art.json', { body: JSON.stringify({ initial, records, changedPixels: comparison.changedPixels }), contentType: 'application/json' })
})
