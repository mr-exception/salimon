import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { VisibleEntity, VisibleSnapshot } from '../../core/src/gameplay-network/protocol.ts'
import type { Point2 } from '../../core/src/movement/scout-geometry.ts'
import { Gait } from './online/gait.ts'
import { INTERPOLATION_TICKS, SnapshotHistory } from './online/interpolation.ts'
import { MovementPrediction, predictStep } from './online/prediction.ts'
import { atEdge, doorsInReach, frameOf, ground, GROUND, groundFrameOf, homePlanet, onlineCatalog, placeAt, readSnapshot, spotOf, station, wayOf, type OnlineView, type Place } from './online/world.ts'

const step = 2.4 / 60
type Extra = Partial<Pick<VisibleEntity, 'posture' | 'door' | 'flight' | 'locker' | 'wreck'>>
const entity = (id: string, kind: VisibleEntity['kind'], [x, y]: Point2, extra: Extra = {}, frameId = onlineCatalog.groundFrame): VisibleEntity =>
  ({ id, kind, revision: '0', position: { frameId, cells: ['0', '0', '0'], offsets: [String(x), '2741085', String(y)] }, ...extra })
const me = (point: Point2, frameId?: string, posture: VisibleEntity['posture'] = 'standing') => entity('me', 'character', point, { posture }, frameId)
const scout = (door: 'open' | 'closed' = 'open') => entity('scout', 'ship', [-30, 0], { door })
const snapshot = (tick: number, entities: readonly VisibleEntity[], acknowledged = 0, self: Partial<NonNullable<VisibleSnapshot['self']>> = {}) =>
  readSnapshot({ tick: String(tick), epochS: 0, catalogRevision: onlineCatalog.revision, entities,
    self: { characterId: 'me', lastProcessedInputSequence: String(acknowledged), ...self } })
const near = (actual: Point2 | undefined, expected: Point2, tolerance = 1e-6) => {
  assert.ok(actual && Math.hypot(actual[0] - expected[0], actual[1] - expected[1]) <= tolerance, `${actual} is not ${expected}`)
}

/** Core with the browser's own rules, behind a line with a fixed delay in ticks. */
function play(delay: number, inputs: Readonly<Record<number, Point2>>, ticks: number, start: Point2 = [0, 40]) {
  const prediction = new MovementPrediction()
  const world = [scout()]
  let place: Place = { shipId: null, point: start }
  let direction: Point2 = [0, 0], acknowledged = 0, sequence = 0
  const up: { at: number; sequence: number; direction: Point2 }[] = []
  const down: { at: number; view: OnlineView }[] = []
  const shown: Point2[] = [], core: Point2[] = []
  for (let tick = 1; tick <= ticks; tick++) {
    if (inputs[tick]) {
      prediction.sent(++sequence, inputs[tick])
      up.push({ at: tick + delay, sequence, direction: inputs[tick] })
    }
    for (const message of up.filter(({ at }) => at === tick)) ({ sequence: acknowledged, direction } = message)
    const view = () => snapshot(tick, [...world, me(place.point, place.shipId === null ? undefined : 'ship:' + place.shipId)], acknowledged)
    place = predictStep(view(), place, direction)
    core.push(spotOf(place, view().scouts)!.point)
    if (tick % 3 === 0) down.push({ at: tick + delay, view: view() })
    for (const { view } of down.filter(({ at }) => at === tick)) prediction.confirm(view)
    prediction.advance()
    prediction.settle(1 / 60)
    if (prediction.spot) shown.push(prediction.spot.point)
  }
  return { prediction, place, shown, core }
}

test('held input moves the character at once and Core confirms the same path', () => {
  const { prediction, place, shown } = play(9, { 30: [0, -1], 90: [0, 0] }, 180)
  assert.deepEqual(prediction.predicted, place)
  near(place.point, [0, 40 - 60 * step])
  // The first step shows on the very next display step, long before Core can answer.
  const first = shown.findIndex(([, y]) => y < 40)
  assert.ok(first >= 0 && shown.length - first > 180 - 32)
  // It never turns back and never moves faster than a small correction allows.
  shown.slice(1).forEach(([, y], index) => {
    assert.ok(y <= shown[index]![1] + step, 'moved back at ' + index)
    assert.ok(shown[index]![1] - y < step * 2, 'jumped at ' + index)
  })
})

test('quick turns converge on the position that Core reports', () => {
  const { prediction, place } = play(12, { 20: [1, 0], 26: [1, 1], 31: [0, 1], 33: [-1, 0], 60: [0, 0] }, 150)
  assert.deepEqual(prediction.predicted, place)
  near(prediction.spot?.point, place.point, 1e-3)
})

test('boarding through the aft door changes the frame without a jump', () => {
  const { prediction, place, shown } = play(9, { 5: [0, -1] }, 260, [-30, 14])
  assert.equal(place.shipId, 'scout')
  assert.equal(prediction.predicted?.shipId, 'scout')
  shown.slice(1).forEach((point, index) => assert.ok(Math.hypot(point[0] - shown[index]![0], point[1] - shown[index]![1]) < step * 2))
})

test('a closed door, another character and the edge of the ground stop a predicted step', () => {
  const walk = (view: OnlineView, place: Place, direction: Point2, steps = 400) => {
    for (let count = 0; count < steps; count++) place = predictStep(view, place, direction)
    return place
  }
  const outside: Point2 = [-30, 14]
  const closed = walk(snapshot(1, [scout('closed'), me(outside)]), { shipId: null, point: outside }, [0, -1])
  assert.equal(closed.shipId, null)
  near(closed.point, [-30, 5.5 + .15 + .46], 1e-5)
  const blocked = walk(snapshot(1, [entity('other', 'character', [0, 30], { posture: 'standing' }), me([0, 40])]), { shipId: null, point: [0, 40] }, [0, -1])
  near(blocked.point, [0, 30.92], 1e-5)
  // Core's own walking test ends at the same two places.
  const mount = (locker: 'planned' | 'built') => walk(snapshot(1, [entity('scout', 'ship', [-30, 0], { door: 'open', locker }),
    entity('me', 'character', [-1, -1.5], { posture: 'standing' }, 'ship:scout')]), { shipId: 'scout', point: [-1, -1.5] }, [-1, 0], 60).point
  near(mount('planned'), [-2.5 + .46, -1.5], 1e-5)
  near(mount('built'), [-2.18 + .29 + .46, -1.5], 1e-5)
  const edge = walk(snapshot(1, [me([0, 70])]), { shipId: null, point: [0, 70] }, [0, 1])
  assert.ok(edge.point[1] <= onlineCatalog.walkLimitM && edge.point[1] > 79.9)
})

test('tiredness slows prediction as it slows Core', () => {
  const place = { shipId: null, point: [0, 40] as Point2 }
  const tired = snapshot(1, [me(place.point)], 0, { vitals: { health: 200, hunger: 1, fatigue: .4 } })
  near(predictStep(tired, place, [0, -1]).point, [0, 40 - step * .85])
})

test('a seat cancels held input and a new connection forgets the old one', () => {
  const prediction = new MovementPrediction()
  prediction.confirm(snapshot(1, [scout(), me([0, 0], 'ship:scout')]))
  prediction.sent(1, [0, 1])
  for (let count = 0; count < 5; count++) prediction.advance()
  assert.equal(prediction.confirm(snapshot(4, [scout(), me([0, -3.95], 'ship:scout', 'seated')], 1)), true)
  for (let count = 0; count < 5; count++) prediction.advance()
  assert.deepEqual(prediction.predicted, { shipId: 'scout', point: [0, -3.95] })
  prediction.reset()
  assert.ok(!prediction.predicted)
  prediction.advance()
  prediction.confirm(snapshot(2, [me([5, 5])]))
  near(prediction.spot?.point, [5, 5])
})

test('prediction stops when Core stays silent', () => {
  const prediction = new MovementPrediction()
  prediction.confirm(snapshot(1, [me([0, 40])]))
  prediction.sent(1, [0, -1])
  for (let count = 0; count < 600; count++) prediction.advance()
  near(prediction.predicted?.point, [0, 40 - 60 * step], 1e-6)
})

test('a snapshot from another catalog, frame or without its own character is refused', () => {
  const base = { tick: '1', epochS: 0, catalogRevision: onlineCatalog.revision, entities: [me([0, 0])] }
  assert.throws(() => readSnapshot({ ...base, catalogRevision: 'starter-zone-s000007-v3' }), /catalog/)
  assert.throws(() => readSnapshot({ ...base, entities: [me([0, 0], 'ship:gone')] }), /frame/)
  assert.throws(() => readSnapshot({ ...base, self: { characterId: 'you', lastProcessedInputSequence: '0' } }), /own character/)
})

test('others move smoothly through uneven arrivals, and an older snapshot changes nothing', () => {
  const history = new SnapshotHistory()
  const other = (tick: number) => snapshot(tick, [me([0, 0]), entity('other', 'character', [20, 40 - tick * step], { posture: 'standing' })])
  const late = [0, 35, 10, 50, 0, 20]
  const arrivals = Array.from({ length: 60 }, (_, index) => {
    const tick = (index + 1) * 3
    return { view: other(tick), at: tick * 1000 / 60 + late[index % late.length]! }
  })
  let previous: Point2 | undefined
  let moved = 0
  for (let now = 0; now < 2900; now += 1000 / 60) {
    while (arrivals[0] && arrivals[0].at <= now) { const { view, at } = arrivals.shift()!; history.add(view, at) }
    const at = history.sample(now).get('other')
    if (previous && at && now > 600) {
      const change = previous[1] - at.point[1]
      assert.ok(change >= 0 && change < step * 2, `moved ${change} at ${now}`)
      moved += change
    }
    previous = at?.point ?? previous
  }
  assert.ok(moved > 4.5)
  const { latest } = history
  assert.equal(history.add(other(3), 3000), false)
  assert.equal(history.latest, latest)
})

test('a relocation is shown at once and never as a glide', () => {
  const history = new SnapshotHistory()
  history.add(snapshot(1, [me([0, 0])]), 0)
  history.add(snapshot(31, [me([30, 0])]), 500)
  for (let now = 500; now < 1500; now += 10) {
    const { space, point } = history.sample(now).get('me')!
    assert.equal(space, GROUND)
    assert.ok(point[0] === 0 || point[0] === 30)
  }
  assert.ok(INTERPOLATION_TICKS > 3)
  near(history.sample(1500).get('me')?.point, [30, 0])
})

test('a drawn spot leads to the Scout floor under it, and a door answers only in reach', () => {
  const { scouts } = snapshot(1, [me([0, 40]), scout('closed')])
  assert.deepEqual(placeAt({ space: GROUND, point: [-30, 2] }, scouts), { shipId: 'scout', point: [0, 2] })
  assert.deepEqual(placeAt({ space: GROUND, point: [-30, 6] }, scouts), { shipId: null, point: [-30, 6] })
  assert.deepEqual(placeAt({ space: 'scout', point: [0, 2] }, scouts), { shipId: 'scout', point: [0, 2] })
  assert.deepEqual(doorsInReach({ space: GROUND, point: [-30, 6.7] }, scouts).map(({ closed }) => closed), [true])
  assert.deepEqual(doorsInReach({ space: GROUND, point: [-30, 7] }, scouts), [])
  assert.deepEqual(doorsInReach({ space: 'scout', point: [0, 5] }, scouts), [])
})

test('the way of a walk is drawn in the axes of the picture, wherever Core planned it', () => {
  const moving = (frameId: string, ...points: Point2[]) => ({ route: 'moving', way: { frameId, points } } as const)
  const on = (view: OnlineView) => wayOf(view)
  assert.equal(on(snapshot(1, [me([0, 0])], 0, { route: 'arrived' })), undefined)
  assert.deepEqual(on(snapshot(1, [me([0, 0])], 0, moving(onlineCatalog.groundFrame, [1, 2], [3, 4]))), { space: GROUND, points: [[1, 2], [3, 4]] })
  // Another chart names the same ground.
  const other = ground.chartOf('yp:1:0')!, there = ground.pointOn(other, ground.directionOf(ground.chartOf('')!, [5, 6]))!
  near(on(snapshot(1, [me([0, 0])], 0, moving(groundFrameOf(other), there)))!.points[0], [5, 6], 1e-6)
  // Two docked Scouts share the axes of the first one, and the way leads across.
  const flight = (dockedTo: string) => ({ status: 'docked', velocity: [0, 0, 0], heading: [0, 1, 0], dockedTo } as const)
  const docked = snapshot(1, [entity('alpha', 'ship', [0, 0], { door: 'open', flight: flight('scout') }), entity('scout', 'ship', [11.3, 0], { door: 'open', flight: flight('alpha') }),
    me([.3, 4.6], 'ship:scout')], 0, moving('ship:scout', [.3, 5], [0, 8]))
  const way = on(docked)!
  assert.equal(way.space, 'alpha')
  near(way.points[0], [-.3, 6.3])
  near(way.points[1], [0, 3.3])
  assert.equal(on(snapshot(1, [me([0, 0])], 0, moving('ship:gone', [1, 2]))), undefined)
})

test('a character faces where it walks, keeps walking through a late snapshot, and faces the bow at rest', () => {
  const gait = new Gait()
  const at = (x: number, y: number) => ({ space: GROUND, point: [x, y] as const })
  assert.deepEqual(gait.follow('a', at(0, 0), 'standing', 0), { facing: 0, walking: false })
  assert.deepEqual(gait.follow('a', at(.04, 0), 'standing', 16), { facing: Math.PI / 2, walking: true })
  assert.deepEqual(gait.follow('a', at(.04, 0), 'standing', 100), { facing: Math.PI / 2, walking: true })
  assert.deepEqual(gait.follow('a', at(.041, 0), 'standing', 200), { facing: Math.PI / 2, walking: false })
  assert.deepEqual(gait.follow('a', at(.041, 0), 'seated', 216), { facing: 0, walking: false })
})

test('the ground is flat around the character wherever it is, and its axes stay while it walks', () => {
  const direction = [.6, .64, -.48] as const, start = ground.chartAt([.6, .64, -.48].map(value => value * homePlanet.radiusM) as [number, number, number])
  // Hills lift the ground there, and the view does not care.
  const placed = (entity: VisibleEntity, point: Point2): VisibleEntity => {
    const to = ground.directionOf(start, point), share = (homePlanet.radiusM + 700) / Math.hypot(...to)
    return { ...entity, position: { ...entity.position, offsets: to.map(value => String(value * share)) as unknown as VisibleEntity['position']['offsets'] } }
  }
  const [x, y] = ground.pointOn(start, direction.map(value => value * homePlanet.radiusM) as unknown as [number, number, number])!
  const look = (point: Point2, earlier?: OnlineView) => readSnapshot({ tick: '1', epochS: 0, catalogRevision: onlineCatalog.revision,
    entities: [placed(scout(), [x, y]), placed(me([0, 0]), point), entity('zone', 'ship', [-30, 0], { door: 'open' })], self: { characterId: 'me', lastProcessedInputSequence: '0' } }, earlier?.chart)
  const view = look([x, y + 14])
  assert.equal(groundFrameOf(view.chart), `${onlineCatalog.groundFrame}:${start.id}`)
  near(view.scouts.get('scout')!.at!, [x, y], 1e-6)
  assert.equal(view.scouts.has('zone'), false, 'the starting zone is far out of sight')
  assert.equal(atEdge(spotOf(view.characters.get('me')!.place, view.scouts)!, view.chart), false)

  // Straight up the screen is the way through the open door.
  let place = view.characters.get('me')!.place
  for (let count = 0; count < 300; count++) place = predictStep(view, place, [0, -1])
  assert.equal(place.shipId, 'scout')
  // The next cell of the ground begins, and nothing jumps until it is far behind.
  const next = look([x + 1500, y], view)
  assert.notEqual(look([x + 1500, y]).chart.id, view.chart.id)
  assert.equal(next.chart, view.chart)
  assert.notEqual(look([x + 3500, y], view).chart.id, view.chart.id)
})

test('two docked Scouts share one picture, and a held direction leads across without turning', () => {
  const flying = (dockedTo: string) => ({ status: 'docked', velocity: [0, 0, 0], heading: [0, 1, 0], dockedTo } as const)
  const pair = (point: Point2, ship: string, door: 'open' | 'closed' = 'open') => snapshot(1, [entity('alpha', 'ship', [0, 0], { door: 'open', flight: flying('scout') }),
    entity('scout', 'ship', [11.3, 0], { door, flight: flying('alpha') }), me(point, 'ship:' + ship)])
  // The one whose ID comes first gives both their axes.
  const { scouts } = pair([0, 4.6], 'scout')
  assert.deepEqual([...scouts.values()].map(({ id, space, turned }) => [id, space, turned]), [['alpha', 'alpha', undefined], ['scout', 'alpha', 2]])
  near(spotOf({ shipId: 'scout', point: [1, 4] }, scouts)!.point, [-1, 7.3])
  assert.deepEqual([placeAt({ space: 'alpha', point: [0, 5.6] }, scouts).shipId, placeAt({ space: 'alpha', point: [0, 5.7] }, scouts).shipId], ['alpha', 'scout'])
  let place: Place = { shipId: 'scout', point: [.2, 4.6] }
  const drawn = [spotOf(place, scouts)!.point[1]]
  for (let count = 0; count < 60; count++) {
    place = predictStep(pair(place.point, place.shipId!), place, [0, -1])
    drawn.push(spotOf(place, scouts)!.point[1])
  }
  assert.equal(place.shipId, 'alpha')
  near(place.point, [-.2, 11.3 - 4.6 - 60 * step])
  drawn.slice(1).forEach((y, index) => assert.ok(Math.abs(drawn[index]! - y - step) < 1e-9))
  // A closed door on the other side stops the walk.
  let stopped: Place = { shipId: 'alpha', point: [0, 4.6] }
  for (let count = 0; count < 60; count++) stopped = predictStep(pair(stopped.point, 'alpha', 'closed'), stopped, [0, 1])
  assert.equal(stopped.shipId, 'alpha')
  // The other door is reached through one's own.
  assert.deepEqual(doorsInReach({ space: 'alpha', point: [0, 4.8] }, pair([0, 4.8], 'alpha').scouts).map(({ id }) => id), ['alpha', 'scout'])
  assert.deepEqual(doorsInReach({ space: 'alpha', point: [0, 6.6] }, pair([0, 4.7], 'scout', 'closed').scouts).map(({ id }) => id), ['scout'])
})

test('a held direction leads from a docked Scout into a wreck and back, and out of one that drifts alone it leads nowhere', () => {
  const flight = (dockedTo?: string) => ({ status: dockedTo === undefined ? 'orbit' : 'docked', velocity: [0, 0, 0], heading: [0, 1, 0], ...(dockedTo !== undefined && { dockedTo }) } as const)
  // The one whose ID comes first gives the axes, so the wreck is on either side.
  for (const [ship, frontOfWreck] of [['scout', true], ['zeta', false]] as const) {
    const pair = ({ point, shipId }: Place) => snapshot(1, [entity(ship, 'ship', [0, 0], { door: 'open', flight: flight('wreck:1') }),
      entity('wreck:1', 'object', [11.3, 0], { wreck: true, flight: flight(ship) }), me(point, (shipId === ship ? 'ship:' : 'wreck:') + shipId)])
    const across: Point2 = [0, frontOfWreck ? 1 : -1], back: Point2 = [0, -across[1]]
    let place: Place = { shipId: ship, point: [.2, 4.6] }
    for (let count = 0; count < 60; count++) place = predictStep(pair(place), place, across)
    assert.equal(place.shipId, 'wreck:1')
    near(place.point, [-.2, 11.3 - 4.6 - 60 * step])
    const view = pair(place)
    assert.equal(frameOf(place, view), 'wreck:wreck:1')
    assert.deepEqual(doorsInReach(spotOf({ shipId: 'wreck:1', point: [0, 5] }, view.scouts)!, view.scouts).map(({ id }) => id), [ship])
    for (let count = 0; count < 60; count++) place = predictStep(pair(place), place, back)
    assert.equal(place.shipId, ship)
  }
  let left: Place = { shipId: 'wreck:1', point: [0, 4.6] }
  const alone = snapshot(1, [entity('wreck:1', 'object', [0, 0], { wreck: true, flight: flight() }), me(left.point, 'wreck:wreck:1')])
  for (let count = 0; count < 60; count++) left = predictStep(alone, left, [0, 1])
  assert.equal(left.shipId, 'wreck:1')
  assert.ok(left.point[1] < 5.65, String(left.point))
})

test('the station and the Scouts docked there share its deck, and a held direction leads through all of them', () => {
  const moored = (port: string) => ({ status: 'docked', velocity: [0, 0, 0], heading: [0, 1, 0], port } as const)
  const docked = (point: Point2, frame: string, door: 'open' | 'closed' = 'open') => snapshot(1, [entity('scout', 'ship', [0, 0], { door: 'open', flight: moored('west') }),
    entity('other', 'ship', [0, 0], { door, flight: moored('east') }), me(point, frame)])
  const { scouts } = docked([0, 4.6], 'ship:scout')
  assert.deepEqual([...scouts.values()].map(({ id, space, turned }) => [id, space, turned]), [['scout', station.id, 3], ['other', station.id, 1]])
  // From one ship straight through the hall into the ship on the other side.
  let place: Place = { shipId: 'scout', point: [0, 4.6] }
  const drawn = [spotOf(place, scouts)!], visited = new Set([place.shipId])
  for (let count = 0; count < 450; count++) {
    place = predictStep(docked(place.point, place.shipId === station.id ? 'station:' + station.id : 'ship:' + place.shipId), place, [1, 0])
    drawn.push(spotOf(place, scouts)!)
    visited.add(place.shipId)
  }
  assert.deepEqual([...visited], ['scout', station.id, 'other'])
  assert.ok(drawn.every(({ space }) => space === station.id))
  drawn.slice(1).forEach(({ point: [x] }, index) => assert.ok(Math.abs(x - drawn[index]!.point[0] - step) < 1e-9))
  // Every drawn spot names the same place again.
  for (const spot of drawn) near(spotOf(placeAt(spot, scouts), scouts)!.point, spot.point)
  assert.deepEqual(([[0, 0], [6.2, 0], [6.4, 0], [-9, 2]] as const).map(point => placeAt({ space: station.id, point }, scouts).shipId), [station.id, station.id, 'other', 'scout'])
  // A closed door and a shut opening end the walk.
  const walk = (direction: Point2, door: 'open' | 'closed') => {
    let place: Place = { shipId: station.id, point: [0, 0] }
    for (let count = 0; count < 300; count++) place = predictStep(docked(place.point, 'station:' + station.id, door), place, direction)
    return place
  }
  assert.equal(walk([1, 0], 'closed').shipId, station.id)
  near(walk([0, 1], 'open').point, [0, 6 - .46], 1e-5)
  // Both doors open from the hall.
  assert.deepEqual(doorsInReach({ space: station.id, point: [5.6, 0] }, docked([5.6, 0], 'station:' + station.id, 'closed').scouts).map(({ id, closed }) => [id, closed]), [['other', true]])
})
