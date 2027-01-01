import assert from 'node:assert/strict'
import test from 'node:test'
import { FIRST_USE_KEY, guideOrder, nextGuideTopic, readGuideProgress } from './firstUseGuide.ts'
import { guideSignals, onlineGuide, type GuideScene, type OnlineTopic } from './online/guide.ts'
import type { AboardScout } from './online/world.ts'
import { onlineWorlds } from './online/worlds.ts'

const [home] = onlineWorlds
const fine = { health: 200, hunger: 1, fatigue: 1 }
const scout: AboardScout = { world: home, positionM: [0, 2_741_085, 0], owned: true, posture: 'standing', closed: true }
function scene({ self = {}, own = {}, ...rest }: { self?: object; own?: object } & Partial<Omit<GuideScene, 'frame'>> = {}): GuideScene {
  return { frame: { view: { self: { vitals: fine, ...self } }, own: { posture: 'standing', walking: false, ...own } } as unknown as GuideScene['frame'],
    state: { phase: 'idle', scout }, uses: [], open: undefined, help: false, ...rest }
}
const set = (signals: Record<OnlineTopic, boolean>) => guideOrder(onlineGuide).filter(id => signals[id])
const eligible = (value: GuideScene) => set(guideSignals(value).eligible), observed = (value: GuideScene) => set(guideSignals(value).observed)

test('a tip fits what the character can do where it stands', () => {
  assert.deepEqual(eligible(scene()), ['movement'])
  assert.deepEqual(eligible(scene({ self: { cargo: { slots: 1, items: { 'gathering-tool': 1 } } } })), ['movement'], 'everybody starts with a tool')
  assert.deepEqual(eligible(scene({ uses: [{ kind: 'outcrop', id: 'a', itemId: 'mineral' }], self: { vitals: { ...fine, hunger: .1 }, cargo: { slots: 2, items: { 'gathering-tool': 1 } } } })),
    ['needs', 'movement', 'gathering', 'inventory'])
  assert.deepEqual(eligible(scene({ uses: [{ kind: 'door', shipId: 's', closed: true }, { kind: 'pod' }, { kind: 'fixture', fixture: 'bench' }, { kind: 'fixture', fixture: 'storage' }] })),
    ['movement', 'door', 'pod', 'crafting', 'core'])
  const cockpit = { uses: [{ kind: 'fixture', fixture: 'cockpit' }] } as const
  assert.deepEqual(eligible(scene(cockpit)), ['movement', 'cockpit', 'flight'])
  assert.deepEqual(eligible(scene({ ...cockpit, state: { phase: 'idle', scout: { ...scout, owned: false } } })), ['movement'], 'a visitor cannot fly')
  // A low health alone has no action to teach.
  assert.deepEqual(eligible(scene({ self: { vitals: { ...fine, health: 10 } } })), ['movement'])
})

test('a topic is completed by doing it, and not by asking for it', () => {
  assert.deepEqual(observed(scene()), [])
  assert.deepEqual(observed(scene({ own: { walking: true }, self: { gathering: { targetId: 'a' } } })), ['movement', 'gathering'])
  assert.deepEqual(observed(scene({ self: { gathering: { stopped: 'full' } } })), [])
  for (const [open, topic] of [['pod', 'pod'], ['bench', 'crafting'], ['fabricator', 'crafting'], ['storage', 'core'], ['core', 'core'], ['equipment', 'inventory']] as const)
    assert.deepEqual(observed(scene({ open })), [topic])
  assert.deepEqual(observed(scene({ open: 'cockpit' })), [])
  assert.deepEqual(observed(scene({ own: { posture: 'seated' } })), ['cockpit'])
  const start = { kind: 'start-flight', program: 'takeoff', shipRevision: '1' } as const, door = { kind: 'interact', action: 'open', targetId: 's:entry' } as const
  assert.deepEqual(observed(scene({ state: { phase: 'done', intent: start, scout } })), ['flight'])
  assert.deepEqual(observed(scene({ state: { phase: 'refused', intent: start, scout } })), [])
  assert.deepEqual(observed(scene({ state: { phase: 'done', intent: door, scout } })), ['door'])
  assert.deepEqual(observed(scene({ help: true })), [])
  assert.deepEqual(observed(scene({ help: true, self: { vitals: { ...fine, fatigue: 0 } } })), ['needs'])
})

test('the online guide keeps its own progress', () => {
  assert.notEqual(onlineGuide.key, FIRST_USE_KEY)
  const progress = readGuideProgress(onlineGuide, { getItem: key => key === onlineGuide.key ? '{"movement":"complete","context":"complete","pod":"dismissed"}' : null })!
  assert.deepEqual(progress, { movement: 'complete', pod: 'dismissed' })
  assert.equal(nextGuideTopic(onlineGuide, progress, guideSignals(scene({ uses: [{ kind: 'pod' }, { kind: 'door', shipId: 's', closed: true }] })).eligible), 'door')
})
