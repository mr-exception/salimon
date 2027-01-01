import assert from 'node:assert/strict'
import test from 'node:test'
import type { FieldMark } from '../../core/src/exploration/surface-field.ts'
import type { NotebookView, VisibleSnapshot } from '../../core/src/gameplay-network/protocol.ts'
import { groundOf, guidanceText, Notebook, regionName, type NotebookServer } from './online/notebook.ts'
import { readSnapshot } from './online/world.ts'
import { onlineWorlds } from './online/worlds.ts'

const [home] = onlineWorlds
const settled = () => new Promise(resolve => setImmediate(resolve))
type Section = keyof NotebookView

function server() {
  let listener = () => {}
  const held: Record<Section, { revision: string; entries: { id: string }[] }> = { marks: { revision: '0', entries: [] }, visits: { revision: '0', entries: [] }, markers: { revision: '0', entries: [] } }
  const asked: string[] = []
  let guided: string | undefined, refuse = false
  const fake = {
    live: true, self: undefined as NotebookServer['self'], world: home as NotebookServer['world'], asked, held,
    subscribe(next: () => void) { listener = next; return () => {} },
    onAsk: () => {},
    async ask(intent: Parameters<NotebookServer['ask']>[0]) {
      if (intent.kind === 'read-chart') throw Error('The notebook never reads the chart')
      asked.push(intent.kind === 'read-notebook' ? intent.section + ':' + intent.from : 'follow:' + intent.markerId)
      fake.onAsk()
      if (refuse) return { status: 'rejected' as const }
      if (intent.kind === 'follow-marker') { guided = intent.markerId ?? undefined; return { status: 'accepted' as const } }
      const { revision, entries } = held[intent.section]
      return { status: 'accepted' as const, result: { kind: 'notebook', section: intent.section, revision, from: intent.from, total: entries.length, entries: entries.slice(intent.from, intent.from + 32) } }
    },
    refuse(value: boolean) { refuse = value },
    forget() { guided = undefined },
    async publish(characterId = 'run-1') {
      const notebook = { marks: held.marks.revision, visits: held.visits.revision, markers: held.markers.revision }
      for (let turn = 0; turn < 6; turn++) {
        fake.self = { characterId, lastProcessedInputSequence: '0', notebook, ...(guided && { guidance: { markerId: guided, unavailable: true } }) }
        listener()
        await settled()
      }
    },
  }
  return fake
}
const marks = (count: number) => Array.from({ length: count }, (_, index) => ({ id: 'mark:' + index })) as unknown as FieldMark[]

test('the notebook reads only what changed, page by page', async () => {
  const core = server(), notebook = new Notebook(core, () => 0)
  core.held.marks = { revision: '2', entries: marks(70) }
  await core.publish()
  assert.deepEqual(core.asked, ['marks:0', 'marks:32', 'marks:64', 'visits:0', 'markers:0'])
  assert.deepEqual([notebook.state().marks.length, notebook.state().read], [70, true])
  core.asked.length = 0
  await core.publish()
  assert.deepEqual(core.asked, [])
  core.held.markers = { revision: '10', entries: [{ id: 'marker:1' }] }
  await core.publish()
  assert.deepEqual(core.asked, ['markers:0'])
  // Another character has another notebook.
  core.held.marks = { revision: '0', entries: [] }
  await core.publish('run-2')
  assert.deepEqual(notebook.state().marks, [])
})

test('a section that changes between two pages is read again from its start', async () => {
  const core = server(), notebook = new Notebook(core, () => 0)
  core.held.marks = { revision: '1', entries: marks(40) }
  let changed = false
  core.onAsk = () => {
    if (changed || core.asked.at(-1) !== 'marks:32') return
    changed = true
    core.held.marks = { revision: '2', entries: marks(41) }
  }
  await core.publish()
  assert.deepEqual(core.asked.slice(0, 4), ['marks:0', 'marks:32', 'marks:0', 'marks:32'])
  assert.equal(notebook.state().marks.length, 41)
})

test('guidance is asked for again after a reconnect, and a refusal rests before the next question', async () => {
  let now = 0
  const core = server(), notebook = new Notebook(core, () => now)
  await core.publish()
  core.asked.length = 0
  notebook.follow('marker:1')
  await core.publish()
  assert.deepEqual(core.asked, ['follow:marker:1'])
  core.forget()
  now += 2000
  await core.publish()
  assert.deepEqual(core.asked, ['follow:marker:1', 'follow:marker:1'])
  notebook.follow(undefined)
  await core.publish()
  assert.equal(core.asked.at(-1), 'follow:null')
  core.refuse(true)
  now += 2000
  notebook.follow('marker:other')
  await core.publish()
  assert.equal(notebook.state().followed, undefined)
  core.held.visits = { revision: '5', entries: [] }
  core.asked.length = 0
  now += 2000
  await core.publish()
  assert.deepEqual(core.asked, ['visits:0'])
})

test('the ground names what is in reach outdoors, and a spot has the identity that Core gives it', () => {
  const position = (x: number, z: number) => ({ frameId: home.groundFrame, cells: ['0', '0', '0'] as const, offsets: [String(x), '2741085', String(z)] as const })
  const outcrop = (id: string, x: number, itemId: string) => ({ id, kind: 'object' as const, revision: '0', position: position(x, 0), deposit: { itemId, remaining: 1 } })
  const snapshot = (posture: 'standing' | 'in-pod'): VisibleSnapshot => ({ tick: '1', epochS: 0, catalogRevision: home.revision, self: { characterId: 'run-1', lastProcessedInputSequence: '0' },
    entities: [{ id: 'run-1', kind: 'character', revision: '0', position: position(0, 0), posture }, outcrop('far', 13, 'mineral'), outcrop('b', 9, 'biomass'), outcrop('a', -3, 'mineral'),
      { id: 'marker:1', kind: 'object', revision: '0', position: position(1, 0), marker: true }] })
  const ground = groundOf(readSnapshot(snapshot('standing')))!
  assert.deepEqual(ground.landmarks, [{ id: 'a', label: 'Mineral outcrop' }, { id: 'b', label: 'Biomass colony' }])
  assert.equal(groundOf(readSnapshot(snapshot('in-pod'))), undefined)
  assert.equal(readSnapshot(snapshot('standing')).objects.get('marker:1')!.marker, true)
  assert.match(home.placeIdOf(ground.positionM), /^[0-9a-f]{16}$/)
  assert.notEqual(home.placeIdOf([.2, 2_741_085, 0]), home.placeIdOf(ground.positionM))
})

test('guidance and regions read in the directions of the screen', () => {
  const to = (x: number, y: number) => guidanceText('Camp', { distanceM: 12.4, direction: [x, y] })
  assert.equal(to(0, -1), 'Camp: ↑ up · 12 m')
  assert.equal(to(1, 0), 'Camp: → right · 12 m')
  assert.equal(to(-.7, .7), 'Camp: ↙ down and left · 12 m')
  assert.match(guidanceText('Camp', { distanceM: .4, direction: [1, 0] }), /at the marker/)
  assert.match(guidanceText('Camp', { unavailable: true }), /no guidance here/)
  assert.equal(regionName('site:surface:v1:planet:1:1:-1:2', 'planet'), 'Region 2 / -1')
  assert.equal(regionName('site:surface:v1:planet:2:-1:-1:2', 'planet'), 'Region 2 / -1 on side 6')
  assert.equal(regionName('site:surface:v1:planet:1:1:-1:2', 'planet2'), 'Region 2 / -1, on another planet')
})
