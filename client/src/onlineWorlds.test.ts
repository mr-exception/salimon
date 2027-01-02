import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import test, { type TestContext } from 'node:test'
import { decodeGameplayMessage, encodeGameplayMessage, gameplayVersion, type GameplayMessage, type VisibleEntity, type VisibleSnapshot } from '../../core/src/gameplay-network/protocol.ts'
import type { Point2 } from '../../core/src/movement/scout-geometry.ts'
import { openVesperMotionSource } from '../../core/src/world/vesper-motion-source.ts'
import { length, scale, sub, type Vec3 } from './math.ts'
import { bodyName, measuredObject, NavigationChart } from './online/chart.ts'
import { coastingPath, cockpitWorld, planetPath, PLANET_ID, STAR_ID } from './online/cockpitWorld.ts'
import { OnlineConnection } from './online/connection.ts'
import { groundStones, stoneCells } from './online/groundArt.ts'
import { Notebook, type NotebookServer } from './online/notebook.ts'
import { predictStep } from './online/prediction.ts'
import { OnlineSession } from './online/session.ts'
import { aboardScout, GROUND, groundFrameOf, readSnapshot, type Place } from './online/world.ts'
import { describeWorld, onlineWorlds, worldOf, type PublishedWorld } from './online/worlds.ts'
import { visibleObject } from './worldView/model.ts'

const [home, far] = onlineWorlds as unknown as readonly [PublishedWorld, PublishedWorld]
const publications = new URL('../../core/src/world/', import.meta.url)
const text = (file: string) => readFileSync(new URL(file, publications), 'utf8')
const sha256 = (content: string) => createHash('sha256').update(content).digest('hex'), digest = (content: string) => sha256(content.trimEnd())

const entity = (world: PublishedWorld, id: string, kind: VisibleEntity['kind'], [x, y]: Point2, extra: Partial<VisibleEntity> = {}, frameId = world.groundFrame): VisibleEntity =>
  ({ id, kind, revision: '0', position: { frameId, cells: ['0', '0', '0'], offsets: [String(x), frameId.startsWith('ship:') ? '0' : String(world.planet.radiusM), String(y)] }, ...extra })
const snapshot = (world: PublishedWorld, tick: number, entities: readonly VisibleEntity[], self: Partial<NonNullable<VisibleSnapshot['self']>> = {}): VisibleSnapshot =>
  ({ tick: String(tick), epochS: tick / 60, catalogRevision: world.revision, entities, self: { characterId: 'me', lastProcessedInputSequence: '0', ...self } })
const me = (world: PublishedWorld, point: Point2, extra: Partial<VisibleEntity> = {}, frameId?: string) => entity(world, 'me', 'character', point, { posture: 'standing', ...extra }, frameId)

/** The documents that Core's registry names for each planet, in its order. */
function approved() {
  const source = text('catalog.ts'), file = /file: '([^']+)'/g, names = [...source.slice(source.indexOf('const publishedWorlds')).matchAll(file)].map(([, name]) => name!)
  return onlineWorlds.map(({ station }) => names.splice(0, station ? 4 : 3))
}

test('this build holds exactly the planets that Core approved, with the same documents', () => {
  const source = text('catalog.ts'), files = approved()
  assert.equal(files.flat().length, [...source.slice(source.indexOf('const publishedWorlds')).matchAll(/file: '/g)].length)
  files.forEach((names, index) => {
    const [world] = names.map(name => JSON.parse(text('publications/' + name)) as { revision: string; planet: { id: string } })
    assert.deepEqual([onlineWorlds[index]!.revision, onlineWorlds[index]!.bodyId], [world!.revision, world!.planet.id])
    // The digest of a world or its motion does not count the last newline.
    names.forEach((name, place) => {
      const content = text('publications/' + name)
      assert.ok(source.includes(sha256(place < 2 ? content.trimEnd() : content)), name)
    })
  })
  assert.equal(worldOf(far.revision), far)
  assert.equal(worldOf('starter-zone-s000007-v5'), undefined)
})

test('a planet that Core describes is drawn and walked like one of this build', () => {
  const [files] = approved().slice(1), [world, motion, environment] = files!.map(name => JSON.parse(text('publications/' + name))) as [any, any, any]
  const definition = { revision: 'starter-mw-0123456789abcdef-world-v1', bodyId: world.planet.id, starId: world.star.id, regionId: world.starter.regionId, recipe: world.recipe_sha256, radiusM: world.physical.radius_meters,
    landingCapM: world.terrain.landing_cap_radius_meters, ridgeFrequency: world.terrain.ridge_frequency, ridgePhase: Math.floor(world.terrain.seed / 2 ** 32) / 2 ** 32, environment,
    motion: { starMassKg: motion.star_mass_kg, planetMassKg: motion.planet_mass_kg, starRadiusM: motion.star_radius_meters, orbitM: motion.semi_major_axis_meters, periodS: motion.period_seconds, axes: motion.axes } }
  const sent = (change: object = {}) => decodeGameplayMessage(encodeGameplayMessage({ version: gameplayVersion, kind: 'world', definition: { ...definition, ...change } } as GameplayMessage))
  assert.equal(worldOf(definition.revision), undefined)
  const message = sent()
  assert.ok(message.kind === 'world')
  describeWorld(message.definition)
  const described = worldOf(definition.revision)!, same = onlineWorlds[1]!, place: Vec3 = [1000, same.planet.radiusM, 2000]
  assert.deepEqual([described.planet, described.orbit, described.ridges, described.walkLimitM, described.groundFrame, described.starRadiusM], [same.planet, same.orbit, same.ridges, same.walkLimitM, same.groundFrame, same.starRadiusM])
  assert.deepEqual([described.climateAt(place), described.placeIdOf(place)], [same.climateAt(place), same.placeIdOf(place)])
  // Core's word never replaces a planet of this build, and anything incomplete is refused.
  describeWorld({ ...message.definition, revision: same.revision, radiusM: 1 })
  assert.equal(worldOf(same.revision), same)
  for (const change of [{ radiusM: 0 }, { ridgePhase: 1 }, { extra: 1 }, { revision: '' }, { environment: { ...environment, bodyId: 'other' } }, { motion: { ...definition.motion, axes: [[1, 0, 0]] } }]) assert.throws(() => sent(change), /Invalid|Unsupported/, JSON.stringify(change))
})

test('every planet, its ridges and its star stand where Core has them', async () => {
  for (const [index, [worldFile, motionFile]] of approved().entries()) {
    const world = onlineWorlds[index]!, documents = [worldFile!, motionFile!].map(name => text('publications/' + name)) as [string, string]
    const core = await openVesperMotionSource(...documents, { worldDigest: digest(documents[0]), motionDigest: digest(documents[1]) })
    const { reference_unix_seconds: referenceS } = JSON.parse(documents[1]) as { reference_unix_seconds: number }
    const epochS = 1_234_567, seconds = referenceS + epochS + 69.184
    const sample = core.sample({ day: Math.floor(seconds / 86_400), nanos: Math.round(seconds % 86_400 * 1e9), scale: 'tt' })
    const { radiusM } = world.planet, scanner = { bodies: [world.bodyId, world.starId], powered: true, chart: { bodies: '0', routes: '0' }, contacts: [] }
    const shown = cockpitWorld({ world, positionM: [0, radiusM, 0], scanner }, epochS), planet = visibleObject(shown, PLANET_ID)!, star = visibleObject(shown, STAR_ID)!
    assert.deepEqual([planet.radiusM, star.radiusM], [sample.bodies[0]!.radiusM, sample.bodies[1]!.radiusM])
    assert.ok(length(sub(star.positionM, sample.bodies[1]!.centerM)) < 1000, world.revision)
    assert.ok(length(sub(star.velocityMps, scale(sample.originVelocityMps, -1))) < .01)
    assert.equal(planet.ridges!.phase, Number(core.terrain.seed >> 32n) / 2 ** 32)
    assert.ok(length(planetPath(world, shown).positionsM.at(-1)!) < 1000)
  }
})

test('a view of another planet uses its size, its ground and its limits', () => {
  assert.notEqual(far.planet.radiusM, home.planet.radiusM)
  const scout = entity(far, 'scout', 'ship', [-30, 0], { door: 'open' }), view = readSnapshot(snapshot(far, 1, [me(far, [0, 40]), scout]))
  assert.equal(view.world, far)
  assert.deepEqual(view.characters.get('me')!.place, { shipId: null, point: [0, 40] })
  assert.equal(groundFrameOf(far, view.chart), far.groundFrame)
  let place: Place = { shipId: null, point: [0, far.walkLimitM - .1] }
  for (let count = 0; count < 30; count++) place = predictStep(view, place, [0, 1])
  assert.ok(place.point[1] <= far.walkLimitM && place.point[1] > far.walkLimitM - .05)

  const up: Vec3 = [0, far.planet.radiusM + 100_000, 0], flying = readSnapshot(snapshot(far, 2, [me(far, [0, 1], {}, 'ship:scout'),
    { ...scout, flight: { status: 'orbit', velocity: [3000, 0, 0], heading: [1, 0, 0] }, position: { frameId: 'planet', cells: ['0', '0', '0'], offsets: up.map(String) as [string, string, string] } }]))
  const aboard = aboardScout(flying, 'scout')!
  assert.deepEqual([aboard.world, Math.round(aboard.flight!.altitudeM)], [far, 100_000])
  // The same flight bends differently around a planet with another mass.
  const end = ({ planet }: PublishedWorld) => coastingPath({ positionM: up, velocityMps: [3000, 0, 0] }, planet).positionsM[10]!
  assert.ok(length(sub(end(far), end(home))) > 1000)
  const cells = stoneCells([0, 0], 20, 20), stones = (world: PublishedWorld) => groundStones(world, world.ground.chartOf('')!, cells).map(({ x }) => x)
  assert.notDeepEqual(stones(far), stones(home))
})

test('nothing of another planet is accepted or drawn', () => {
  const read = (...entities: VisibleEntity[]) => () => readSnapshot(snapshot(far, 1, entities))
  assert.throws(read(me(far, [0, 40], {}, home.groundFrame)), /Unsupported snapshot frame/)
  assert.throws(read(me(far, [0, 40]), entity(far, 'scout', 'ship', [0, 0], {}, home.groundFrame)), /Unsupported ship frame/)
  assert.throws(read(me(far, [0, 0], {}, 'station:' + home.station!.id)), /Unsupported snapshot frame/)
  assert.throws(read(me(far, [0, 40]), entity(far, 'contact:1', 'scanner-contact', [0, 0], { contact: { as: 'station' } })), /Unsupported station/)
  assert.throws(() => readSnapshot({ ...snapshot(far, 1, [me(far, [0, 40])]), catalogRevision: 'starter-zone-s000007-v5' }), /Unsupported world catalog/)
  const body = { id: home.bodyId, observed: { source: 'own-scanner', catalogRevision: home.revision, frameId: home.groundFrame, positionM: [0, 0, 0] as Vec3, firstTick: '1', lastTick: '1' } as const }
  assert.equal(measuredObject(body, home)!.id, PLANET_ID)
  assert.equal(measuredObject(body, far), undefined)
  assert.deepEqual([bodyName(home.bodyId, home), bodyName(home.bodyId, far)], ['Planet', 'Body s000007 p00'])
})

async function connect(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const sent: string[] = [], socket = { send: (data: string) => { sent.push(data) }, close() {}, onopen: null, onmessage: null as WebSocket['onmessage'], onclose: null, onerror: null }
  const connection = new OnlineConnection({ origin: 'https://core.example.invalid', session: async () => 'eligible', open: () => socket as never })
  let relocated = 0
  const online = new OnlineSession(connection, () => { relocated++ })
  const settled = async () => { for (let turn = 0; turn < 20; turn++) await Promise.resolve() }
  const say = (message: object) => socket.onmessage!.call(socket as unknown as WebSocket, { data: encodeGameplayMessage({ version: gameplayVersion, ...message } as GameplayMessage) } as MessageEvent)
  const show = (value: VisibleSnapshot) => say({ kind: 'snapshot', ...value })
  t.after(() => connection.close())
  connection.connect()
  await settled()
  say({ kind: 'connected', connectionId: 'c1' })
  say({ kind: 'receipt', sequence: '1', status: 'accepted', result: { kind: 'reconnected', shipId: 'own', podId: 'pod-1' } })
  await settled()
  return { connection, online, sent, show, relocated: () => relocated }
}

test('a move to another planet continues nothing of the old one, and late reports of it change nothing', async t => {
  const { connection, online, sent, show, relocated } = await connect(t)
  const own = entity(home, 'own', 'ship', [-30, 0], { door: 'open' })
  show(snapshot(home, 100, [me(home, [0, 40]), own], { podId: 'pod-1' }))
  online.walkTo({ space: GROUND, point: [5, 60] })
  assert.ok(online.walk && online.frame(performance.now(), [0, 0]))
  const host = entity(far, 'host', 'ship', [20, 0], { door: 'open' }), moved = (tick: number) => snapshot(far, tick, [me(far, [-.9, 2], { posture: 'in-pod' }, 'ship:host'), host], { podId: 'pod-2' })
  show(moved(160))
  assert.deepEqual([connection.world, connection.live, online.walk, relocated()], [far, true, undefined, 1])
  const { own: drawn, view } = online.frame(performance.now(), [0, 0])!
  assert.deepEqual([view.world, drawn.posture, drawn.spot], [far, 'in-pod', { space: GROUND, point: [19.1, 2] }])
  // The own Scout stays on the old planet, and the one around the pod belongs to someone else.
  assert.deepEqual([connection.ownedShipId, connection.scout!.owned, connection.binding!.podId], ['own', false, 'pod-2'])
  show(snapshot(home, 130, [me(home, [0, 41]), own]))
  assert.equal(connection.world, far)
  show(moved(163))
  assert.equal(connection.view!.tick, 163)
  // Commands name the ground of the new planet.
  online.walkTo({ space: GROUND, point: [0, 40] })
  assert.deepEqual((JSON.parse(sent.at(-1)!) as { intent: unknown }).intent, { kind: 'walk-to', frameId: far.groundFrame, x: 0, y: 40 })
})

test('the notebook and the chart are read again on another planet, also when its revisions are lower', async () => {
  let listener = () => {}
  const asked: string[] = []
  const core = { live: true, world: home as PublishedWorld | undefined, self: undefined as NotebookServer['self'], revision: 9,
    subscribe(next: () => void) { const earlier = listener; listener = () => { earlier(); next() }; return () => {} },
    async ask(intent: Parameters<NotebookServer['ask']>[0]) {
      if (intent.kind === 'follow-marker') return { status: 'accepted' as const }
      asked.push(intent.section)
      return { status: 'accepted' as const, result: { kind: intent.kind === 'read-chart' ? 'chart' : 'notebook', section: intent.section, revision: String(core.revision), from: 0, total: 1, entries: [{ id: intent.section + core.revision }] } }
    },
    async publish() {
      const revision = String(core.revision)
      for (let turn = 0; turn < 8; turn++) {
        core.self = { characterId: 'run-1', lastProcessedInputSequence: '0', notebook: { marks: revision, visits: revision, markers: revision }, scanner: { bodies: [], powered: true, chart: { bodies: revision, routes: revision } } }
        listener()
        await new Promise(resolve => setImmediate(resolve))
      }
    },
  }
  const notebook = new Notebook(core, () => 0), chart = new NavigationChart(core, () => 0)
  chart.subscribe(() => {})
  await core.publish()
  notebook.follow('markers9')
  assert.equal(asked.length, 5)
  Object.assign(core, { world: far, revision: 2 })
  await core.publish()
  assert.equal(asked.length, 10)
  assert.deepEqual([notebook.state().markers[0]!.id, notebook.state().followed, chart.state().bodies[0]!.id], ['markers2', undefined, 'bodies2'])
})
