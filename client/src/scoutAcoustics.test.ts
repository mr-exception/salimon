import assert from 'node:assert/strict'
import test from 'node:test'
import { scoutAcoustics } from './audio/scoutAcoustics.ts'
import { createTopDownState, PLAYER_ID, type TopDownState } from './topDownRuntime.ts'
import { point2, type Anchor } from './topDownFrames.ts'
import { ResourceSession } from './resourceSession.ts'
import { FABRICATOR_RECIPE_ID } from './scoutFabricator.ts'

function place(world: TopDownState, anchor: Anchor) {
  return { ...world, entities: world.entities.map(entity => entity.id === PLAYER_ID ? { ...entity, anchor } : entity) }
}

test('real Scout partitions filter sources and outside HUD never adds airborne machinery', () => {
  const world = createTopDownState('interior', true)
  const session = new ResourceSession({ getItem: () => null, setItem: () => {} }, world)
  const passage = { frame: 'ship:scout', point: point2(0, 4.7) } as const
  const centered = scoutAcoustics(place(world, passage), session)
  assert.equal(centered.loops.scoutCockpit?.obstruction, 0)
  const recessed = scoutAcoustics(place(world, { ...passage, point: point2(2.2, 4.7) }), session)
  assert.ok(recessed.loops.scoutCockpit)
  assert.equal(recessed.loops.scoutCockpit.obstruction, .92)
  assert.equal(recessed.loops.scoutBench, undefined)
  const outside = scoutAcoustics(createTopDownState('exterior', true), session)
  assert.deepEqual(outside.loops, {})
  assert.equal(outside.doorPosition, undefined)
  const blackedOut = scoutAcoustics({ ...world, cockpit: { ...world.cockpit, powered: false } }, session)
  assert.ok(blackedOut.loops.scoutCore)
  assert.equal(blackedOut.loops.scoutCockpit, undefined)
  assert.equal(blackedOut.loops.scoutVentilation, undefined)
})

test('only paid Fabricator work contributes to the shared Core sound sources', () => {
  const world = createTopDownState('interior', true)
  let raw: string | null = null
  const session = new ResourceSession({ getItem: () => raw, setItem: (_, value) => { raw = value } }, world)
  session.advance({ ...session.world, tick: 1 }, { watts: session.snapshot.core.reserveJ60 })
  assert.ok(scoutAcoustics(session.world, session).loops.scoutCore)
  assert.equal(session.transfer({ revision: session.snapshot.revision,
    from: { kind: 'source', id: 'source:landing:mineral:01' }, to: { kind: 'player' }, resourceId: 'mineral', grams: 2000 }), true)
  assert.equal(session.depositFabricatorInput('mineral', 2000, session.snapshot.revision), true)
  assert.equal(session.startFabricator(FABRICATOR_RECIPE_ID, session.snapshot.revision), true)
  session.advance({ ...session.world, tick: 2 })
  assert.equal(session.snapshot.fabricator.job?.powerPaused, true)
  const unpowered = scoutAcoustics(session.world, session)
  assert.equal(unpowered.loops.scoutFabricator, undefined)
  assert.equal(unpowered.loops.scoutCore, undefined)
  assert.ok(unpowered.loops.scoutVentilation)
})
