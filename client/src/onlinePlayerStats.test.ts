import assert from 'node:assert/strict'
import test from 'node:test'
import type { StatEffect } from '../../core/src/survival/player-stats.ts'
import type { OwnState } from './online/panelServer.ts'
import { changeText, effectText, playerStats, readingText } from './online/playerStats.ts'

const suit = { id: 'gear:0:suit', definitionId: 'suit:basic', remaining: '1000/1', location: { kind: 'equipped' } } as const
const shield = { id: 'gear:0:shield', definitionId: 'module:radiation:t1', remaining: '1/3', location: { kind: 'installed', suitId: suit.id, slot: 0 } } as const
const cargo = { revision: '1', items: {}, grams: 0, slots: 0, capacityGrams: 10_000, capacitySlots: 12, gear: [suit, shield] }
const own = (more: Partial<OwnState> = {}): OwnState => ({ characterId: 'run-1', lastProcessedInputSequence: '0', cargo, vitals: { health: 200, hunger: 1, fatigue: 1 }, ...more })
const read = (self: OwnState | undefined, live = true, timed?: readonly StatEffect[]) => playerStats({ self, live, clock: { tick: 600, epochS: 10 } }, timed)
const gel: StatEffect = { id: 'x', stat: 'hunger-drain', source: { category: 'food', name: 'Test gel' }, amount: -50, unit: '%', expiresAtTick: String(600 + 150 * 60) }

test('a snapshot tells nothing active apart from nothing known', () => {
  assert.deepEqual(read(own({ cargo: { ...cargo, gear: [] } }))!.effects, [])
  assert.equal(read(own(), false)!.effects, undefined)
  const { cargo: _, ...unloaded } = own()
  assert.equal(read(unloaded)!.effects, undefined)
  assert.equal(read(unloaded)!.readings['radiation-protection'], undefined)
  assert.equal(read(undefined), undefined)
  // Readings stay as last seen, like everything else in an open panel.
  assert.equal(read(own(), false)!.readings.health!.current, 200)
})

test('conditions outside, protection and actual harm are three things', () => {
  assert.equal(read(own())!.outside, undefined)
  const climate = { temperatureC: -26, radiation: 1, toxicity: 0 }, of = (more: Partial<OwnState>) => read(own({ climate, ...more }))!.outside!.hazards.map(({ incoming, status, harming }) => [incoming, status, harming])
  // Inside a Scout the cold outside harms nobody.
  assert.deepEqual(of({}), [[5, 'Missing protection', false], [1, 'Protection sufficient', false], [0, 'No protection needed', false]])
  assert.equal(of({ exposure: { radiation: 0, poison: 0, harm: ['temperature'] } })[0]![2], true)
  const { cargo: _, ...unloaded } = own({ climate })
  assert.equal(read(unloaded)!.outside!.hazards[0]!.status, 'Protection unknown')
})

test('eating changes hunger and leaves no effect behind', () => {
  const before = read(own({ vitals: { health: 200, hunger: .3, fatigue: 1 } }))!, after = read(own({ vitals: { health: 200, hunger: .7, fatigue: 1 } }))!
  assert.deepEqual(before.effects!.map(([stat, list]) => [stat, list.map(({ source }) => source.name)]), [['movement-speed', ['Hunger']], ['radiation-protection', ['Radiation module · Tier 1']]])
  assert.deepEqual([after.readings.hunger!.current, after.effects!.map(([stat]) => stat)], [70, ['radiation-protection']])
})

test('values, changes and time left read without doubt', () => {
  assert.equal(readingText('health', { current: 150.2, max: 200 }), '151 / 200 HP')
  assert.equal(readingText('fatigue', { current: 0, max: 100 }), '0 / 100')
  assert.equal(readingText('movement-speed', { current: 2.4 * .765 }), '1.84 m/s')
  assert.equal(readingText('gathering-speed', { current: 1.125 }), '1.13×')
  assert.equal(changeText({ amount: -6, unit: 'HP/min' }), '−6 HP/min')
  assert.equal(changeText({ amount: 10, unit: 'points' }), '+10 points')
  // Made up for this test. No food does this.
  assert.equal(effectText(gel, 600), 'Hunger drain rate −50% · Test gel · 2:30 remaining')
  assert.equal(read(own(), true, [gel])!.effects!.length, 2)
  assert.equal(read(own(), true, [{ ...gel, expiresAtTick: '600' }])!.effects!.length, 1)
})
