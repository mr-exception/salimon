import assert from 'node:assert/strict'
import test from 'node:test'
import type { ObservedRoute } from '../../core/src/exploration/chart.ts'
import type { ChartBody } from '../../core/src/gameplay-network/protocol.ts'
import { bodyName, chartWorld, knowledge, NavigationChart, routeEnds, routeLine } from './online/chart.ts'
import { cockpitWorld, PLANET_ID, STAR_ID } from './online/cockpitWorld.ts'
import type { NotebookServer } from './online/notebook.ts'
import { onlineWorlds } from './online/worlds.ts'

const [home] = onlineWorlds
const settled = () => new Promise(resolve => setImmediate(resolve))
const planet = 'salimon-fiction:awakening.s000007.p00', star = 'salimon-fiction:awakening.s000007.star'
const measured = (change: object = {}) => ({ source: 'own-scanner', catalogRevision: home.revision, frameId: home.groundFrame, positionM: [1e11, 0, 0], firstTick: '300', lastTick: '300', ...change }) as ChartBody['observed']

function server() {
  let listener = () => {}
  const held = { bodies: { revision: '300', entries: [] as unknown[] }, routes: { revision: '0', entries: [] as unknown[] } }
  const fake = {
    live: true, self: undefined as NotebookServer['self'], world: home as NotebookServer['world'], held, asked: [] as string[], beforeAnswer: () => {},
    subscribe(next: () => void) { listener = next; return () => {} },
    async ask(intent: Parameters<NotebookServer['ask']>[0]) {
      if (intent.kind !== 'read-chart') throw Error('Only the chart is read')
      const { section, from } = intent
      fake.asked.push(section + ':' + from)
      fake.beforeAnswer()
      const { revision, entries } = held[section]
      return { status: 'accepted' as const, result: { kind: 'chart', section, revision, from, total: entries.length, entries: entries.slice(from, from + 32) } }
    },
    async publish(characterId = 'run-1', seated = true) {
      for (let turn = 0; turn < 6; turn++) {
        fake.self = { characterId, lastProcessedInputSequence: '0', ...(seated && { scanner: { bodies: [], powered: true, chart: { bodies: held.bodies.revision, routes: held.routes.revision } } }) }
        listener()
        await settled()
      }
    },
  }
  return fake
}

test('the chart is read page by page, only from the pilot seat and only while someone looks', async () => {
  const core = server(), chart = new NavigationChart(core, () => 0)
  core.held.routes = { revision: '40', entries: Array.from({ length: 40 }, (_, index) => ({ id: 'route:' + index })) }
  await core.publish()
  assert.deepEqual(core.asked, [])
  const leave = chart.subscribe(() => {})
  await core.publish('run-1', false)
  await core.publish()
  assert.deepEqual(core.asked, ['bodies:0', 'routes:0', 'routes:32'])
  assert.deepEqual([chart.state().routes.length, chart.state().read], [40, true])
  // Only the section with a newer revision is read again.
  core.held.bodies = { revision: '600', entries: [{ id: planet, observed: null }] }
  core.asked.length = 0
  await core.publish()
  assert.deepEqual(core.asked, ['bodies:0'])
  leave()
  core.held.bodies.revision = '900'
  await core.publish()
  assert.deepEqual(core.asked, ['bodies:0'])
  // Another character never sees this chart, also not for a moment.
  await core.publish('run-2')
  assert.deepEqual([chart.state().bodies, chart.state().routes, chart.state().read], [[], [], false])
})

test('pages of different revisions are never mixed', async () => {
  const core = server(), chart = new NavigationChart(core, () => 0)
  const list = (count: number, name: string) => Array.from({ length: count }, (_, index) => ({ id: name + index }))
  core.held.routes = { revision: '40', entries: list(40, 'old') }
  core.beforeAnswer = () => { if (core.asked.at(-1) === 'routes:32') core.held.routes = { revision: '41', entries: list(41, 'new') } }
  chart.subscribe(() => {})
  await core.publish()
  assert.equal(chart.state().routes.length, 41)
  assert.ok(chart.state().routes.every(({ id }) => id.startsWith('new')))
})

test('the chart draws a body where it was measured, and none that has no place in this world', () => {
  const live = cockpitWorld({ world: home, positionM: [0, 3e6, 0], scanner: { bodies: [planet, star], powered: true, chart: { bodies: '300', routes: '0' }, contacts: [{ id: 'contact:a01', as: 'ship', positionM: [9, 3e6, 0], ageS: 1 }] } }, 0)
  const { ship, contacts } = chartWorld(live, [{ id: star, observed: measured() }, { id: planet, observed: null }], home)
  assert.equal(ship, live.ship)
  assert.deepEqual(contacts.map(({ id, positionM }) => [id, positionM]), [[STAR_ID, [1e11, 0, 0]]])
  assert.deepEqual(chartWorld(live, [{ id: planet, observed: measured({ positionM: [0, 0, 0] }) }], home).contacts.map(({ id }) => id), [PLANET_ID])
  for (const change of [{ frameId: 'planet:elsewhere' }, { catalogRevision: 'another' }]) assert.deepEqual(chartWorld(live, [{ id: star, observed: measured(change) }], home).contacts, [])
  assert.deepEqual(chartWorld(live, [{ id: 'other.p07', observed: measured() }], home).contacts, [])
  assert.equal(bodyName('other.p07', home), 'Body other p07')
})

test('words tell fresh, old and missing measurements apart, and a route is only a line', () => {
  assert.deepEqual([knowledge({ id: star, observed: measured() }, '300', true), knowledge({ id: star, observed: measured() }, '300', false), knowledge({ id: star, observed: measured() }, '600', true), knowledge({ id: star, observed: null }, '600', true)],
    ['Measured by the latest pulse', 'Old measurement', 'Old measurement', 'Known, place not measured'])
  const route: ObservedRoute = { id: 'route:1', name: 'Home', note: '', frameId: home.groundFrame, catalogRevision: 'v', recordedAtTick: '9', origin: { positionM: [1, 0, 0], observedAtTick: '9' }, destination: { bodyId: star, positionM: [2, 0, 0], observedAtTick: '3' } }
  assert.equal(routeEnds(route, home), 'Your Scout to Star')
  assert.deepEqual(routeLine(route, home)?.positionsM, [[1, 0, 0], [2, 0, 0]])
  assert.equal(routeLine({ ...route, frameId: 'ship:x' }, home), undefined)
})
