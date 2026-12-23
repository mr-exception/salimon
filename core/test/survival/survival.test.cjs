const { test } = require('node:test')
const assert = require('node:assert/strict')
const { freshHazards, hazardRates, stepHazards } = require('../../dist/survival/hazards')
const { advanceSurvival, freshSurvival, METER } = require('../../dist/survival/survival')

function run(sources, ticks, hazards = freshHazards(), survival = freshSurvival()) {
  const rates = hazardRates(sources)
  survival = advanceSurvival(survival, ticks, state => {
    const step = stepHazards(hazards, rates, state)
    hazards = step.state
    return step.events.some(event => event.damage !== '0/1')
  })
  return { hazards, survival }
}

test('Core settles exact temperature damage identically across tick batches', () => {
  const heat = [{ id: 'temp', type: 'temperature', temperatureC: 44.1 }]
  const modules = [{ id: 'suit', type: 'temperature', protection: 2, remaining: '1000/1' }]
  const whole = run(heat, 60, { ...freshHazards(), modules })
  assert.equal(whole.survival.healthExact, '19999/100')
  assert.equal(whole.hazards.modules[0].remaining, '998/1')
  const first = run(heat, 17, { ...freshHazards(), modules })
  assert.deepEqual(run(heat, 43, first.hazards, first.survival), whole)
})

test('Radiation harms only after exposure fills and recovers outside the source', () => {
  const radiation = [{ id: 'radiation', type: 'radiation', intensity: 20 }]
  const filled = run(radiation, 300)
  assert.equal(filled.hazards.exposure.radiation, '100/1')
  assert.equal(filled.survival.health, 200)
  const harmed = run(radiation, 60, filled.hazards, filled.survival)
  assert.equal(harmed.survival.health, 180)
  assert.equal(run([], 60, harmed.hazards, harmed.survival).hazards.exposure.radiation, '95/1')
})

test('Starvation costs health and a terminal character stays terminal', () => {
  const starving = { ...freshSurvival(), hunger: 0 }
  assert.equal(advanceSurvival(starving, 599).health, 200)
  assert.equal(advanceSurvival(starving, 600).health, 199)
  const dead = { ...freshSurvival(), health: 0 }
  assert.deepEqual(advanceSurvival(dead, 3600), dead)
  assert.equal(advanceSurvival(freshSurvival(), 1).hunger, METER - 36)
})
