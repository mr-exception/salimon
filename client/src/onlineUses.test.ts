import assert from 'node:assert/strict'
import test from 'node:test'
import type { VisibleEntity, VisibleSnapshot } from '../../core/src/gameplay-network/protocol.ts'
import { SCOUT_CHAIR_EXITS, type Point2 } from '../../core/src/movement/scout-geometry.ts'
import type { OnlineFrame } from './online/session.ts'
import { usesInReach } from './online/uses.ts'
import { aboardScout, partnersOf, readSnapshot, spotOf } from './online/world.ts'
import { onlineWorlds } from './online/worlds.ts'

const [home] = onlineWorlds, station = home.station!
type Extra = Partial<VisibleEntity>
const entity = (id: string, kind: VisibleEntity['kind'], [x, y]: Point2, extra: Extra = {}, frameId = home.groundFrame): VisibleEntity =>
  ({ id, kind, revision: '0', position: { frameId, cells: ['0', '0', '0'], offsets: [String(x), '2741085', String(y)] }, ...extra })
const scout = (extra: Extra = {}) => entity('scout', 'ship', [-30, 0], { door: 'closed', ...extra })
const view = (entities: readonly VisibleEntity[], self = {}) => readSnapshot({ tick: '1', epochS: 0, catalogRevision: home.revision, entities,
  self: { characterId: 'me', lastProcessedInputSequence: '0', ...self } as NonNullable<VisibleSnapshot['self']> })
const names = (seen: ReturnType<typeof view>) => {
  const { place, posture } = seen.characters.get('me')!
  const own = { id: 'me', own: true, posture, facing: 0, walking: false, spot: spotOf(place, seen)! }
  return usesInReach({ view: seen, own, characters: [own] } satisfies OnlineFrame).map(use => use.kind === 'fixture' ? use.fixture : use.kind)
}
const aboard = (point: Point2, posture: VisibleEntity['posture'] = 'standing') => entity('me', 'character', point, { posture }, 'ship:scout')
const ship = { ship: { id: 'scout' } }

test('what is in reach is offered nearest first, and only aboard a ship that Core lets the character use', () => {
  assert.deepEqual(names(view([scout(), aboard([.5, 4.6])], ship)), ['door', 'storage'])
  assert.deepEqual(names(view([scout(), aboard([.5, 4.6])])), ['door'])
  assert.deepEqual(names(view([scout(), aboard([.9, -3.6], 'seated')], ship)), ['cockpit'])
  // The locker mount has its own place and reach.
  assert.deepEqual(names(view([scout(), aboard([-1.3, -2.6])], ship)), ['locker'])
  assert.deepEqual(names(view([scout(), aboard([-.7, -2.6])], ship)), [])
  const outcrop = (id: string, x: number, remaining: number) => entity(id, 'object', [x, 40], { deposit: { itemId: 'mineral', remaining } })
  const me = entity('me', 'character', [0, 40], { posture: 'standing' }), dropped = entity('bag', 'object', [1, 40], { loot: true })
  assert.deepEqual(names(view([me, outcrop('near', 1.2, 3), outcrop('spent', .5, 0), outcrop('far', 9, 3), dropped])), ['outcrop'])
  assert.deepEqual(names(view([me, outcrop('near', 1.2, 3), dropped], { loot: [{ id: 'bag' }] })), ['loot', 'outcrop'])
  // Someone to trade with never comes before the work at hand.
  const other = entity('you', 'character', [.3, 40], { posture: 'standing' }), meeting = view([me, other, outcrop('near', 1.2, 3)], { partners: ['you'] })
  assert.deepEqual(names(meeting), ['outcrop', 'trade'])
  assert.deepEqual(partnersOf(meeting).map(({ id, direction }) => [id, direction.map(value => Math.round(value * 10) / 10)]), [['you', [.3, 0]]])
  assert.deepEqual([names(view([me, other])), partnersOf(view([me, other]))], [[], []])
})

test('a ship in flight shows its height and speed, keeps its fixtures and has no door to use', () => {
  const flight = { status: 'orbit', velocity: [3, 0, 4], heading: [1, 0, 0] } as const
  const away = scout({ flight, position: { frameId: 'planet', cells: ['0', '0', '0'], offsets: ['0', '2841085', '0'] } })
  const flying = view([away, aboard([0, 4.6])], ship)
  assert.deepEqual(names(flying), ['storage'])
  assert.deepEqual(aboardScout(flying, 'scout'), { world: home, positionM: [0, 2_841_085, 0], closed: true, owned: true, posture: 'standing',
    flight: { status: 'orbit', altitudeM: 100_000, speedMps: 5, positionM: [0, 2_841_085, 0], velocityMps: [3, 0, 4], heading: [1, 0, 0] } })
  assert.equal(aboardScout(flying, 'other')!.owned, false)
  assert.throws(() => view([{ ...away, position: { ...away.position, cells: ['0', '1', '0'] } }, aboard([0, 4.6])]), /snapshot position/)
})

test('scanner contacts keep the place and time of the pulse that found them, and a wreck lies on the ground', () => {
  const contact = { ...entity('contact:1', 'scanner-contact', [500_000, 40], { contact: { as: 'unknown' } }), revision: '300' }
  const wreck = entity('wreck:1', 'object', [8, 40], { wreck: true }), scanner = { bodies: ['star'], powered: false, chart: { bodies: '0', routes: '0' } }
  const seen = view([scout(), aboard([.9, -3.6], 'seated'), contact, wreck], { ...ship, scanner })
  const [found] = aboardScout(seen, 'scout')!.scanner!.contacts
  assert.deepEqual([found!.as, found!.positionM[0], found!.ageS], ['unknown', 500_000, (seen.tick - 300) / 60])
  assert.equal(aboardScout(seen, 'scout')!.scanner!.powered, false)
  assert.deepEqual([...seen.scouts.values()].map(({ id, wreck, at }) => [id, wreck, at![0]]), [['scout', undefined, -30], ['wreck:1', true, 8]])
})

test('a wreck has no door and no machines, only the things that lie in it', () => {
  const wreck = entity('wreck:1', 'object', [8, 40], { wreck: true })
  const inside = (id: string, kind: VisibleEntity['kind'], point: Point2, extra: Extra) => entity(id, kind, point, extra, 'wreck:wreck:1')
  const bag = inside('bag', 'object', [1.85, 4.25], { loot: true })
  const me = (point: Point2) => inside('me', 'character', point, { posture: 'standing' })
  assert.deepEqual(names(view([wreck, me([.5, 4.6]), bag])), [])
  assert.deepEqual(names(view([wreck, me([.5, 4.6]), bag], { loot: [{ id: 'bag' }] })), ['loot'])
  const berth = view([wreck, me([-1.2, .5])], ship)
  assert.deepEqual(names(berth), [])
  assert.equal(aboardScout(berth, 'wreck:1'), undefined)
  assert.deepEqual(spotOf(berth.characters.get('me')!.place, berth), { space: 'ground', point: [6.8, 40.5] })
  assert.throws(() => view([me([0, 0])]), /snapshot frame/)
})

test('a pilot who stood up reaches the chair again, on both sides of a docked pair', () => {
  const docked = (id: string, dockedTo: string) => entity(id, 'ship', [0, 0], { door: 'closed', flight: { status: 'docked', velocity: [0, 0, 0], heading: [0, 1, 0], dockedTo } })
  for (const id of ['alpha', 'scout']) {
    const seen = view([docked('alpha', 'scout'), docked('scout', 'alpha'), entity('me', 'character', SCOUT_CHAIR_EXITS[0]!, { posture: 'standing' }, 'ship:' + id)], { ship: { id } })
    assert.deepEqual(names(seen), ['cockpit'], id)
  }
})

test('someone in the hall of the station uses the door of a docked Scout and nothing else of it', () => {
  const ship = entity('scout', 'ship', [0, 0], { door: 'open', flight: { status: 'docked', velocity: [0, 0, 0], heading: [0, 1, 0], port: 'west' } })
  const hall = 'station:' + station.id
  assert.deepEqual(names(view([ship, entity('me', 'character', [-5.6, 0], { posture: 'standing' }, hall)], { ship: { id: 'scout' } })), ['door'])
  // Where a Scout has its pod, the hall has nothing.
  assert.deepEqual(names(view([ship, entity('me', 'character', [-2.2, .5], { posture: 'standing' }, hall)])), [])
  // The chair, the core and the rest of the Scout are used from inside, however it is turned.
  assert.deepEqual(names(view([ship, entity('me', 'character', SCOUT_CHAIR_EXITS[0]!, { posture: 'standing' }, 'ship:scout')], { ship: { id: 'scout' } })), ['cockpit'])
})
