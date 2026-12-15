import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ResourceSession } from './resourceSession.ts'
import { stepCountedFuel } from './scoutCountedFuel.ts'
import { createTopDownState, PLAYER_ID, stepTopDown } from './topDownRuntime.ts'
import { point2 } from './topDownFrames.ts'

test('fresh counted Core holds full input mass until one durable retirement and resumes exact progress after a failed write', () => {
  let raw: string | null = null, fail = false
  const storage = { getItem: () => raw, setItem: (_key: string, bytes: string) => {
    if (fail) throw Error('quota')
    raw = bytes
  } }
  const base = createTopDownState('exterior', true)
  const world = { ...base, entities: base.entities.map(entity => entity.id === PLAYER_ID
    ? { ...entity, anchor: { frame: 'ship:scout' as const, point: point2(.8, 1.8) } } : entity) }
  const open = () => new ResourceSession(storage, world, undefined, undefined, () => 0)
  const session = new ResourceSession(storage, world, undefined, undefined, () => 0, {
    expectedSave: null, wholeCargo: true, countedMachines: true,
  })
  assert.equal(session.error, '')
  assert.equal(session.snapshot.coreFuel?.length, 5)
  assert.ok(session.transfer({ revision: session.snapshot.revision, from: { kind: 'source', id: 'source:landing:mineral:01' },
    to: { kind: 'player' }, resourceId: 'mineral', grams: 1000 }))
  const mass = session.payload().shipGrams, initial = session.snapshot.core.reserveJ60, revision = session.snapshot.revision
  assert.ok(session.changeCoreFuel({ kind: 'load', slot: 0, itemId: 'mineral', revision }))
  assert.equal(session.changeCoreFuel({ kind: 'take', slot: 0, revision }), false)
  assert.equal(session.payload().shipGrams, mass)
  session.advance(stepTopDown(session.world, [0, 0]))
  assert.equal(session.snapshot.core.reserveJ60 - initial, 10_000)
  assert.equal(session.snapshot.coreFuel![0]!.generatedJ60, 10_000n)
  assert.equal(session.snapshot.convertedGrams.mineral, undefined)
  assert.equal(session.changeCoreFuel({ kind: 'take', slot: 0, revision: session.snapshot.revision }), false)
  const full = stepCountedFuel({ ...session.snapshot.core, reserveJ60: session.snapshot.core.capacityJ * 60 },
    session.snapshot.coreFuel!, session.itemCatalog)
  assert.deepEqual(full.queue, session.snapshot.coreFuel)
  assert.equal(full.result.generatedJ, 0)
  const before = raw
  fail = true
  session.advance(stepTopDown(session.world, [0, 0]))
  assert.equal(raw, before)
  assert.equal(session.snapshot.coreFuel![0]!.generatedJ60, 10_000n)

  fail = false
  const resumed = open()
  assert.equal(resumed.error, '')
  assert.equal(resumed.payload().shipGrams, mass)
  // The final tick is real. A valid synthetic near-completion save avoids 3000 setup ticks.
  const seed = JSON.parse(raw!)
  seed.coreFuel[0].generatedJ60 = '29990000'
  seed.core.reserveJ60 = initial + 29990000
  raw = JSON.stringify(seed)
  const finish = open()
  assert.equal(finish.error, '')
  assert.equal(finish.payload().shipGrams, mass)
  finish.advance(stepTopDown(finish.world, [0, 0]))
  assert.equal(finish.snapshot.coreFuel![0], null)
  assert.equal(finish.snapshot.convertedGrams.mineral, 1000)
  assert.equal(finish.snapshot.core.reserveJ60 - initial, 30_000_000)
  assert.equal(finish.payload().shipGrams, mass - 1000)
  const reopened = open()
  reopened.advance(stepTopDown(reopened.world, [0, 0]))
  assert.equal(reopened.snapshot.convertedGrams.mineral, 1000)
  assert.equal(reopened.snapshot.core.reserveJ60 - initial, 30_000_000)
})
