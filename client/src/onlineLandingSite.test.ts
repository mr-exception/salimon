import assert from 'node:assert/strict'
import { test } from 'node:test'
import { encodeGameplayCommand, gameplayVersion } from '../../core/src/gameplay-network/protocol.ts'
import { dot, length, normal, scale, type Vec3 } from './math.ts'
import { cockpitWorld, siteMark } from './online/cockpitWorld.ts'
import { choiceAt, coordinatesOf, directionAt, fromStartM, noChoice, siteOf } from './online/landingSite.ts'
import { onlineWorlds } from './online/worlds.ts'

const [home] = onlineWorlds
test('a pointed place becomes coordinates, and the coordinates become the same place', () => {
  for (const direction of [[0, 1, 0], [0, 0, 1], [0, 0, -1], [-1, 0, 0], [.6, .64, -.48], [.001, -1, .001]] as const) {
    const choice = choiceAt(scale(direction, 5)), again = siteOf(choice) as Vec3
    assert.ok(length(again.map((value, axis) => value - normal(direction)[axis]!) as unknown as Vec3) * home.planet.radiusM < 10, choice.latitude + ', ' + choice.longitude)
    encodeGameplayCommand({ version: gameplayVersion, kind: 'command', sequence: '1', operationId: 'plan', intent: { kind: 'forecast-flight', program: 'landing', site: again } })
    // The globe marks the place where the coordinates are.
    const mark = siteMark(cockpitWorld({ world: home, positionM: [0, home.planet.radiusM, 0], scanner: { bodies: ['salimon-fiction:awakening.s000007.p00'], powered: true, chart: { bodies: '0', routes: '0' }, contacts: [] } }, 0), again)!
    assert.ok(dot(normal(mark.radialM), again) > 1 - 1e-9)
  }
  assert.deepEqual(choiceAt([0, 1, 0]), { kind: 'place', latitude: '0', longitude: '0' })
  assert.deepEqual([siteOf(noChoice), siteOf({ ...noChoice, kind: 'home' }), siteOf({ ...noChoice, kind: 'place' })], [undefined, 'home', undefined])
})

test('typed coordinates have to lie on the planet', () => {
  const read = (latitude: string, longitude: string) => coordinatesOf({ latitude, longitude })
  assert.deepEqual(read(' −12,5', '180'), { latitude: -12.5, longitude: 180 })
  for (const [latitude, longitude] of [['', ''], ['91', '0'], ['0', '-180.1'], ['1e1', '0'], ['north', '0'], ['5', '']] as const) assert.equal(read(latitude, longitude), undefined)
})

test('the panel shows the published conditions of a place before anyone flies there', () => {
  assert.deepEqual(home.climateAt([0, 1, 0]), { temperatureC: 24, radiation: 0, toxicity: 0 })
  assert.deepEqual(home.climateAt([0, 0, 1]), { temperatureC: -76, radiation: 1, toxicity: 0 })
  assert.ok(Math.abs(fromStartM(directionAt({ latitude: 0, longitude: 90 }), home.planet) - home.planet.radiusM * Math.PI / 2) < 1)
})
