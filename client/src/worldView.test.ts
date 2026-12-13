import assert from 'node:assert/strict'
import test from 'node:test'
import { visibleFixture } from '../tests/world-view/fixture.ts'
import { focusView, initialView, moveView, reconcileView, telemetry } from '../tests/world-view/model.ts'

import { readForecast, selectSite, siteBody, siteDirection } from '../tests/world-view/navigation.ts'
import { surfaceRegion } from './surfaceCoordinates.ts'
import { rotateVector, length, sub } from './math.ts'
import { createFlightKernel } from './flightPhysics/kernel.ts'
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

test('planet-fixed points use the existing canonical site grid, including the authored inset', () => {
  const world = visibleFixture(300), later = visibleFixture(420)
  const body = world.contacts[0]
  for (const radial of [[0, 1, 0], [.4, -.4, .2], [1, 1, 1]] as const) {
    const selection = selectSite(body, rotateVector(radial, [0, 1, 0], body.surface!.spinRad))!
    const canonical = surfaceRegion({ bodyId: body.id, radialM: selection.radialM }, selection.reference)
    assert.equal(selection.siteId, canonical.id)
    const movedBody = siteBody(later, selection)!
    const roundTrip = selectSite(movedBody, siteDirection(movedBody, selection))!
    assert.equal(roundTrip.siteId, selection.siteId)
    assert.ok(length(sub(roundTrip.radialM, selection.radialM)) < 1e-8)
    assert.equal(siteBody(visibleFixture(299), selection), undefined)
  }
  assert.equal(selectSite(body, [0, 1, 0])!.siteId, 'site:illustrated-landing:v1')
})

test('read-only forecasts agree with the kernel and refuse incomplete or undiscovered input', () => {
  const world = visibleFixture(300)
  const before = structuredClone(world)
  const traces = readForecast(world)!
  assert.deepEqual(traces.map(item => item.id), ['scout', 'vesper', 'vesper-moon'])
  const { source, expected, horizonS } = world.forecast!
  const kernel = createFlightKernel(source, expected)
  const next = kernel.step({ frameId: expected.frameId, epochS: world.epochS,
    positionM: world.ship.positionM, velocityMps: world.ship.velocityMps, massKg: 1 }, 1)
  assert.equal(next.kind, 'advanced')
  assert.deepEqual(traces[0].positionsM[1], next.state.positionM)
  assert.ok(traces[0].positionsM.length > 2 && traces[0].positionsM.length <= horizonS + 1)
  assert.deepEqual(world, before)
  assert.equal(readForecast(visibleFixture(540)), undefined)
  assert.equal(readForecast({ ...world, contacts: world.contacts.slice(0, 1) }), undefined)
  assert.equal(readForecast({ ...world, forecast: { ...world.forecast!, source: { ...source,
    bodies: [...source.bodies, { ...source.bodies[0]!, id: 'hidden-reference' }] } } }), undefined)
  assert.equal(readForecast({ ...world, forecast: { ...world.forecast!, source: { ...source, validThroughS: world.epochS } } }), undefined)
})
