import assert from 'node:assert/strict'
import test from 'node:test'
import { visibleFixture } from '../tests/world-view/fixture.ts'
import { focusView, initialView, moveView, reconcileView, telemetry } from '../tests/world-view/model.ts'

test('the existing scanner supplies only detectable fixture objects to the camera snapshot', () => {
  assert.deepEqual(visibleFixture(299).contacts, [])
  const snapshot = visibleFixture(300)
  assert.deepEqual(snapshot.contacts.map(contact => contact.id), ['vesper', 'vesper-moon'])
  const camera = initialView(snapshot)
  assert.equal(focusView(snapshot, camera, 'hidden-reference'), camera)
  assert.equal(reconcileView(snapshot, { ...camera, focusedId: 'hidden-reference' }).focusedId, 'scout')
})

test('camera orbit, pan, logarithmic zoom and moving focus are view-only', () => {
  const world = visibleFixture(300), later = visibleFixture(420)
  const original = structuredClone(world)
  const focused = focusView(world, initialView(world), 'vesper-moon')
  const pans = moveView(moveView(focused, 'orbit', 20, -15), 'pan', 10, 10)
  const zoom = moveView(pans, 'zoom', Math.log(2) / 0.002)
  assert.ok(Math.abs(Math.exp(zoom.logDistance - pans.logDistance) - 2) < 1e-12)
  assert.deepEqual(reconcileView(later, zoom), zoom)
  assert.equal(telemetry(world, world.contacts[1]).relativeSpeedMps, 48_000)
  assert.ok(telemetry(later, later.contacts[1]).distanceKm > telemetry(world, world.contacts[1]).distanceKm)
  assert.deepEqual(world, original)
})
