import assert from 'node:assert/strict'
import test from 'node:test'
import { moduleCondition } from '../../src/ship/module-progression.ts'
import { atLevel, carrying, draft, factor, gatherS, hp, modules, nextPlanet, repair, tank, total, use, zone } from './modules.mts'
import { candidate } from './simulation.mts'
import { forecastJ, robustTrip } from './study.mts'
import { openStarterWorld } from './worlds.mts'

const { core, thruster, stasisPod, container } = modules

test('every upgrade and a full repair fit one carried load', () => {
  const upgrades: readonly { definition: typeof modules[keyof typeof modules]; property: 'capacity' | 'generation' | 'durability' }[] = [
    { definition: core, property: 'capacity' }, { definition: core, property: 'generation' }, { definition: core, property: 'durability' },
    { definition: thruster, property: 'durability' }, { definition: stasisPod, property: 'durability' }, { definition: container, property: 'capacity' }]
  // atLevel pays through the module rules, which refuse a load over 12 slots or 10 kg.
  for (const { definition, property } of upgrades) {
    assert.deepEqual([1, 2, 3].map(level => factor(definition, property, level)), [1.5, 2, 3])
  }
  assert.throws(() => carrying({ mineral: 11 }))
  const worn = use(thruster, atLevel(thruster, 'durability', 0), draft.thrusterLifeJ)
  assert.equal(moduleCondition(thruster, worn).warning, 'broken')
  assert.equal(hp(repair(thruster, worn, draft.fullHp)), draft.fullHp)
  // A bigger maximum starts unfilled: an upgrade keeps the condition the module had.
  assert.equal(hp(atLevel(stasisPod, 'durability', 3)), draft.fullHp)
})

test('no single flight can wear out sound thrusters, and the warning leaves a way home', async () => {
  const home = robustTrip(await openStarterWorld(), candidate)!
  for (const level of [0, 1, 2, 3]) {
    assert(forecastJ(tank(level)) < draft.thrusterLifeJ)
    assert(nextPlanet(level).thrustJ < draft.thrusterLifeJ)
  }
  assert(draft.thrusterLifeJ * 0.25 > forecastJ(candidate))
  assert(draft.thrusterLifeJ * 0.1 > 20 * home.trip.thrustJ)
  assert.equal(Math.floor(draft.thrusterLifeJ / home.trip.thrustJ), 221)
})

test('a starting site pays for a choice of upgrades and its upkeep', () => {
  const { sites, mineral, biomass, farthestM } = zone()
  assert.equal(sites, 16)
  assert(mineral.every(count => count === 60) && biomass.every(count => count === 30))
  // Three finished properties use all the biomass and leave six mineral.
  assert.deepEqual([total('mineral') * 3, total('biomass') * 3], [54, 30])
  // Burning a whole site as fuel costs four mineral in repairs.
  const siteJ = 60e9, hpPerMineral = draft.hpPerMineral
  const lost = (life: number) => siteJ / life * draft.fullHp / hpPerMineral
  assert(Math.abs(lost(draft.thrusterLifeJ) + lost(draft.coreLifeJ) - 4) < 1e-9)
  assert((gatherS('mineral', 60, farthestM, false) + gatherS('biomass', 30, farthestM, false)) / 60 < 5)
})
