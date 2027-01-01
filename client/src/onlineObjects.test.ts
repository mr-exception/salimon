import assert from 'node:assert/strict'
import test from 'node:test'
import type { VisibleEntity, VisibleSnapshot } from '../../core/src/gameplay-network/protocol.ts'
import { SCOUT_ENTRY_DOOR, SCOUT_LOCKER, SCOUT_POINTS, type Point2 } from '../../core/src/movement/scout-geometry.ts'
import { actionsFor, coreFrame, objectAt, spotOfObject, targetIdOf, type SceneObject } from './online/objects.ts'
import { GROUND, readSnapshot } from './online/world.ts'
import { onlineWorlds } from './online/worlds.ts'

const [home] = onlineWorlds
type Extra = Partial<VisibleEntity>
const entity = (id: string, kind: VisibleEntity['kind'], [x, y]: Point2, extra: Extra = {}, frameId = home.groundFrame): VisibleEntity =>
  ({ id, kind, revision: '0', position: { frameId, cells: ['0', '0', '0'], offsets: [String(x), '2741085', String(y)] }, ...extra })
const scout = (extra: Extra = {}, id = 'scout', x = -30) => entity(id, 'ship', [x, 0], { door: 'closed', ...extra })
const me = (point: Point2, posture: VisibleEntity['posture'] = 'standing', frameId?: string) => entity('me', 'character', point, { posture }, frameId)
const outcrop = (id: string, at: Point2, remaining = 3, itemId = 'mineral') => entity(id, 'object', at, { deposit: { itemId, remaining } })
const view = (entities: readonly VisibleEntity[], self = {}) => readSnapshot({ tick: '1', epochS: 0, catalogRevision: home.revision, entities,
  self: { characterId: 'me', lastProcessedInputSequence: '0', ...self } as NonNullable<VisibleSnapshot['self']> })
const part = (name: string, shipId = 'scout') => ({ kind: 'part', shipId, part: name }) as SceneObject
const own = { ship: { id: 'scout' } }
const offered = (seen: ReturnType<typeof view>, object: SceneObject, ownedId = 'scout') => actionsFor(object, coreFrame(seen)!, ownedId)?.actions[0]

test('a click finds what is drawn there, the smaller thing on top first', () => {
  const at = (seen: ReturnType<typeof view>, [x, y]: Point2) => {
    const found = objectAt(seen, { space: GROUND, point: [x, y] })
    return found && targetIdOf(found)
  }
  const seen = view([me([0, 40]), scout({ locker: 'built' }), entity('you', 'character', [3, 40], { posture: 'standing' }), entity('bag', 'object', [6, 40], { loot: true }),
    outcrop('ore', [6.5, 40]), outcrop('ore-2', [7.6, 40])])
  const inside = ([x, y]: Point2): Point2 => [x - 30, y]
  for (const name of ['storage', 'fabricator', 'core', 'bench', 'cockpit'] as const) assert.equal(at(seen, spotOfObject(seen, part(name))!.point), 'scout:' + name)
  assert.equal(at(seen, inside([SCOUT_LOCKER.x, SCOUT_LOCKER.y])), 'scout:locker')
  assert.equal(at(seen, inside([SCOUT_ENTRY_DOOR.x, SCOUT_ENTRY_DOOR.y])), 'scout:entry')
  assert.deepEqual([[3, 40], [6, 40], [6.6, 40], [7.05, 40.5], [7.06, 40.5]].map(([x, y]) => at(seen, [x!, y!])), ['you', 'bag', 'ore', 'ore', 'ore-2'])
  // The own character, open ground, bare floor and the crate have no actions.
  assert.deepEqual([[0, 40], [0, 50], inside([0, 2]), inside([0, -.6])].map(([x, y]) => at(seen, [x!, y!])), [undefined, undefined, undefined, undefined])
  assert.equal(objectAt(seen, { space: 'elsewhere', point: [6, 40] }), undefined)
  // Without the module there is only a wall, and a wreck has nothing that works.
  assert.equal(at(view([me([0, 40]), scout()]), inside([SCOUT_LOCKER.x, SCOUT_LOCKER.y])), undefined)
  assert.equal(at(view([me([0, 40]), entity('wreck', 'object', [-30, 0], { wreck: true })]), inside(SCOUT_POINTS.fabricator)), undefined)
})

test('distance alone never disables an action, and what cannot be done says why', () => {
  const far = [me([0, 40]), scout(), scout({}, 'other', -50), outcrop('ore', [20, 40]), outcrop('spent', [22, 40], 0)]
  const tool = { cargo: { items: { 'gathering-tool': 1 }, massKg: 0, slots: 0 } }
  const seen = view(far, own)
  assert.deepEqual(offered(seen, part('fabricator')), { id: 'fixture', label: 'Open Fabricator', use: { kind: 'fixture', fixture: 'fabricator' }, available: true, reason: null, requiresApproach: true })
  assert.deepEqual([offered(seen, part('entry'))!.label, offered(seen, part('entry'))!.available], ['Open door', true])
  assert.match(offered(seen, part('storage', 'other'))!.reason!, /Step inside this Scout first/)
  // Its door and its pod are open to everyone.
  assert.deepEqual([offered(seen, part('entry', 'other'))!.reason, offered(seen, part('pod', 'other'))!.reason], [null, null])
  assert.equal(offered(seen, { kind: 'outcrop', id: 'ore' })!.available, true)
  assert.match(offered(seen, { kind: 'outcrop', id: 'spent' })!.reason!, /empty/)
  assert.equal(offered(seen, { kind: 'outcrop', id: 'gone' }), undefined)
  const reason = (self: object) => offered(view(far, { ...own, ...self }), { kind: 'outcrop', id: 'ore' })!.reason
  assert.match(reason({ cargo: { items: {}, massKg: 0, slots: 0 } })!, /no gathering tool/)
  assert.match(reason({ ...tool, vitals: { health: 200, hunger: 1, fatigue: 0 } })!, /exhausted/)

  const aboard = (point: Point2, posture?: VisibleEntity['posture'], self: object = own, ship: Extra = {}) => view([me(point, posture, 'ship:scout'), scout(ship)], self)
  assert.equal(offered(aboard([.5, 4.6]), part('storage'))!.requiresApproach, false)
  assert.match(offered(aboard([.5, 4.6], undefined, {}), part('storage'))!.reason!, /may not use/)
  const seated = aboard([.9, -3.6], 'seated')
  assert.match(offered(seated, part('storage'))!.reason!, /Leave the pilot chair/)
  assert.deepEqual([offered(seated, part('cockpit'))!.reason, offered(seated, part('cockpit'))!.requiresApproach], [null, false])
  const flight = { status: 'orbit', velocity: [3, 0, 4], heading: [1, 0, 0] } as const
  const flying = view([me([0, 4.6], undefined, 'ship:scout'), scout({ flight, position: { frameId: 'planet', cells: ['0', '0', '0'], offsets: ['0', '2841085', '0'] } })], own)
  assert.match(offered(flying, part('entry'))!.reason!, /stays shut in flight/)
  assert.equal(offered(flying, part('fabricator'))!.available, true)
})
