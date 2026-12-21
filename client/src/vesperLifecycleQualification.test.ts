import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { add, scale, length, subtract, type Vec3 } from './flightPhysics/geometry.ts'
import { openVesperMotionSource } from './flightPhysics/vesperMotionSource.ts'
import { openVesperFlightKernel } from './flightPhysics/vesperFlightKernel.ts'
import { emptyCoreFuelQueue, generateCoreFuel, loadCoreFuel, coreFuelMass } from './coreFuelQueue.ts'
import { scoutFuelCatalog } from './scoutCountedFuel.ts'
import { WHOLE_ITEM_CATALOG } from './resourceCatalog.ts'

const world = readFileSync(new URL('../../core/src/world/publications/starting-world-v1.json', import.meta.url), 'utf8')
const motion = readFileSync(new URL('../../core/src/world/publications/starting-motion-v1.json', import.meta.url), 'utf8')
const source = await openVesperMotionSource(world, motion)
const kernel = await openVesperFlightKernel(world, motion)
const site = source.terrain.surfacePointM([0, 0])
assert.deepEqual(source.arrival.shipTangentXZMetres, [0, 0])
const radius = length(site)
const orbitRadius = radius + 100_000
const mu = source.sampleTtOffsetS(0).bodies[0].muM3PerS2
const angularRate = Math.sqrt(mu / orbitRadius ** 3)
const orbitalPeriod = 2 * Math.PI / angularRate
const duration = 600
const verticalSeconds = 40
const clearanceRadius = radius + 3_000
const massKg = 100_000
const capacityJ = 60e9
const auxiliaryW = 10_000 + 100_000 // Historical cockpit and artificial-gravity draws used as fixture loads.
const protectedJ = 5e9 // Fixture input for admission and shortage tests.
const catalog = scoutFuelCatalog(WHOLE_ITEM_CATALOG)
const fuelItems = ['biomass', 'biomass', 'mineral']
const fullQueue = fuelItems.reduce((queue, id, index) => loadCoreFuel(catalog, queue, index, id), emptyCoreFuelQueue())

function hermite(t: number, x0: number, x1: number, v0: number, v1: number, interval = duration) {
  const u = t / interval, u2 = u * u, u3 = u2 * u
  const settle = u3 * (10 + u * (-15 + 6 * u))
  return x0 + (x1 - x0) * settle +
    interval * (v0 * u * (1 - u) ** 3 * (1 + 3 * u) + v1 * u3 * (1 - u) * (3 * u - 4))
}

function position(r: number, angle: number): Vec3 {
  return [r * Math.sin(angle), r * Math.cos(angle), 0]
}

function fly(stepS: number, initialChargeJ: number, fuelAvailable: boolean) {
  let queue = fuelAvailable ? fullQueue : emptyCoreFuelQueue()
  const currentMass = () => {
    const { waitingGrams, activeInputGrams } = coreFuelMass(catalog, queue)
    return massKg + Number(waitingGrams + activeInputGrams) / 1000
  }
  let state = { frameId: kernel.frameId, epochS: 0, massKg: currentMass(),
    positionM: position(radius + 1, 0), velocityMps: [0, 0, 0] as Vec3 }
  let chargeJ = initialChargeJ, thrustJ = 0, auxiliaryJ = 0, generationJ = 0
  let peakW = 0, peakGenerationW = 0, minChargeJ = initialChargeJ, shortage = false
  let lastThrustW = 0, contact = false
  let firstShortageEpochS: number | undefined
  let positionErrorM = 0, orbitMinRadius = Infinity, orbitMaxRadius = -Infinity

  function step(thrust: Vec3, rating: number) {
    const watts = length(thrust) * state.massKg
    assert(watts <= rating, `requested ${watts} W above ${rating} W`)
    const aux = Math.min(chargeJ, auxiliaryW * stepS)
    auxiliaryJ += aux
    chargeJ -= aux
    if (watts * stepS > Math.max(0, chargeJ - protectedJ) + 1e-6) {
      shortage = true
      firstShortageEpochS ??= state.epochS
    }
    lastThrustW = shortage ? 0 : watts
    const receipt = kernel.step(state, stepS, lastThrustW > 0
      ? { direction: thrust, powerW: watts, fundedJ: watts * stepS }
      : undefined)
    if (receipt.kind === 'rejected') throw Error(receipt.reason)
    state = receipt.state
    contact = receipt.kind === 'contact'
    if (contact) {
      const elapsedS = receipt.contact!.fraction * stepS
      const refund = Math.max(0, aux - auxiliaryW * elapsedS)
      chargeJ += refund
      auxiliaryJ -= refund
    }
    chargeJ -= receipt.usedJ
    thrustJ += receipt.usedJ
    peakW = Math.max(peakW, lastThrustW)
    minChargeJ = Math.min(minChargeJ, chargeJ)
    if (queue.some(Boolean) && !contact) {
      // Settle generation on the 60 Hz ledger. The next physical step uses the retired mass.
      for (let tick = 0; tick < stepS * 60 && queue.some(Boolean); tick++) {
        const generated = generateCoreFuel(catalog, queue, 20_000_000, BigInt(Math.floor((capacityJ - chargeJ) * 60)))
        queue = generated.queue
        const joules = Number(generated.generatedJ60) / 60
        generationJ += joules
        chargeJ += joules
        peakGenerationW = Math.max(peakGenerationW, Number(generated.generatedJ60))
      }
      state = { ...state, massKg: currentMass() }
    }
  }

  // Track a prescribed test trajectory with paid point thrust and no attitude model.
  function track(target: (t: number) => Vec3, rating: number, interval = duration) {
    for (let t = 0; t < interval && !contact && !shortage; t += stepS) {
      const point = target(t)
      const delta = 0.125
      const before = target(t - delta), after = target(t + delta)
      const acceleration = scale(add(subtract(before, scale(point, 2)), after), 1 / delta ** 2)
      const velocity = scale(subtract(after, before), 1 / (2 * delta))
      const feedback = add(scale(subtract(point, state.positionM), 0.2), scale(subtract(velocity, state.velocityMps), 0.9))
      step(subtract(add(acceleration, feedback), kernel.gravity(state.positionM, state.epochS)), rating)
      positionErrorM = Math.max(positionErrorM, length(subtract(target(t + stepS), state.positionM)))
    }
  }

  track(t => position(hermite(t, radius + 1, clearanceRadius, 0, 0, verticalSeconds), 0), 100e6, verticalSeconds)
  track(t => position(hermite(t, clearanceRadius, orbitRadius, 0, 0),
    angularRate * duration * ((t / duration) ** 3 - 0.5 * (t / duration) ** 4)), 100e6)
  const capture = state
  let orbitEnergyError = 0
  if (!contact && !shortage) {
    const energy = () => length(state.velocityMps) ** 2 / 2 - mu / length(state.positionM)
    const captureEnergy = energy()
    const coastS = Math.round((orbitalPeriod - duration) / stepS) * stepS
    for (let t = 0; t < coastS && !contact; t += stepS) {
      step([0, 0, 0], 0)
      const r = length(state.positionM)
      orbitMinRadius = Math.min(orbitMinRadius, r)
      orbitMaxRadius = Math.max(orbitMaxRadius, r)
    }
    orbitEnergyError = Math.abs((energy() - captureEnergy) / captureEnergy)
    const [x, y] = state.positionM
    const [vx, vy] = state.velocityMps
    const r = Math.hypot(x, y)
    const startingAngle = Math.atan2(x, y)
    const radialSpeed = (x * vx + y * vy) / r
    const startingRate = (y * vx - x * vy) / r ** 2
    track(t => position(hermite(t, r, clearanceRadius, radialSpeed, 0),
      hermite(t, startingAngle, 0, startingRate, 0)), 50e6)
    track(t => position(hermite(t, clearanceRadius, radius - 2, 0, -1, verticalSeconds), 0), 50e6, verticalSeconds)
  }
  if (shortage) {
    const previouslyFunded = thrustJ
    while (!contact && state.epochS - firstShortageEpochS! < 600) step([0, 0, 0], 0)
    assert.equal(thrustJ, previouslyFunded)
    assert.equal(lastThrustW, 0)
  }
  assert(Math.abs(initialChargeJ + generationJ - chargeJ - thrustJ - auxiliaryJ) < 0.1)
  return { stepS, state, capture, contact, shortage, firstShortageEpochS, chargeJ, minChargeJ, thrustJ,
    auxiliaryJ, generationJ, peakW, peakGenerationW, positionErrorM, orbitMinRadius, orbitMaxRadius,
    orbitEnergyError, contactSpeedMps: length(state.velocityMps), contactSiteErrorM: length(subtract(site, state.positionM)) }
}

const expectedFuelJ = fuelItems.reduce((sum, id) => sum + catalog.get(id).yieldJoules!, 0)

test('pinned Vesper point flight ascends, coasts in orbit and returns to the published site', t => {
  const coarse = fly(0.5, 45e9, true)
  const fine = fly(0.25, 45e9, true)
  for (const result of [coarse, fine]) {
    assert(result.contact)
    assert.equal(result.shortage, false)
    assert.equal(result.state.massKg, massKg)
    assert(Math.abs(result.generationJ - expectedFuelJ) < 1e-6)
    assert.equal(result.peakGenerationW, 20_000_000)
    assert(result.minChargeJ > protectedJ)
    assert(result.orbitMinRadius > orbitRadius - 2)
    assert(result.orbitMaxRadius < orbitRadius + 10)
    assert(result.orbitEnergyError < 1e-8)
    assert(result.contactSpeedMps < 3)
    assert(result.contactSiteErrorM < 0.003)
    assert(result.positionErrorM < 2)
    t.diagnostic(JSON.stringify({
      ...result, constantAuxiliaryEnduranceS: (result.chargeJ - protectedJ) / auxiliaryW,
      worldRevision: source.worldRevision, worldDigest: source.worldDigest, motionDigest: source.motionDigest,
    }))
  }
  assert(Math.abs(coarse.thrustJ - fine.thrustJ) < 500_000)
  assert(Math.abs(coarse.contactSpeedMps - fine.contactSpeedMps) < 1)
})

test('flight funding shortage stops thrust until a separately funded attempt', t => {
  const interrupted = fly(0.25, protectedJ + 1e6, false)
  assert(interrupted.shortage && interrupted.contact)
  assert(interrupted.firstShortageEpochS !== undefined && interrupted.firstShortageEpochS < 2)
  assert(interrupted.contactSpeedMps > 3 && interrupted.contactSiteErrorM < 0.003)
  assert.equal(interrupted.generationJ, 0)
  assert(interrupted.thrustJ < 1e6)

  // A new run uses the same site, supplies an explicit larger opening budget,
  // and demonstrates that this route is feasible without fuel or a resumed burn.
  const separatelyFunded = fly(0.25, protectedJ + 2e9, false)
  assert(separatelyFunded.contact && !separatelyFunded.shortage)
  assert(separatelyFunded.contactSpeedMps < 3 && separatelyFunded.contactSiteErrorM < 0.003)
  assert(separatelyFunded.minChargeJ > protectedJ)
  t.diagnostic(JSON.stringify({ interrupted, separatelyFunded }))
})
