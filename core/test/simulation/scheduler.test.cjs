const assert = require('node:assert/strict')
const { setImmediate: yieldTurn } = require('node:timers/promises')
const { test } = require('node:test')
const { RegionScheduler } = require('../../dist/simulation/scheduler')

const limits = { catchUpSteps: 2, tickDebt: 9, queuedCommands: 4, pendingEffects: 2, snapshotEveryTicks: 1 }
const context = tick => ({ regionId: 'site', tick: tick.toString(), fence: 1 })
const defer = () => Promise.withResolvers()

test('60 Hz owner retains tick debt and bounded FIFO queues without waiting for unrelated writes', async () => {
  const write = defer()
  const snapshots = []
  const frames = []
  const region = new RegionScheduler(0n, [], {
    step(state, { tick }, commands, blocked) {
      frames.push({ tick, order: commands.map(c => c.sequence), blocked: [...blocked] })
      return {
        state: [...state, ...commands.map(c => c.command)],
        effects: commands.filter(c => c.command === 'commit').map(c => ({ entities: c.entities, payload: c.command })),
      }
    },
    reconcile(state, outcome) { return [...state, outcome] },
  }, limits, context, () => true, () => write.promise, async (_tick, state) => { snapshots.push(state) })

  assert.equal(region.admit('commit', ['ship']), '1')
  region.pulse(1n)
  assert.equal(region.admit('ship waiting', ['ship', 'cargo']), '2')
  assert.equal(region.admit('cargo waiting', ['cargo']), '3')
  assert.equal(region.admit('independent', ['station']), '4')
  region.pulse(5n)
  assert.equal(region.status().tick, '3')
  assert.equal(region.status().lagTicks, '2')
  assert.equal(region.status().pendingEffects, 1)
  assert.equal(region.status().queuedCommands, 2)
  assert.deepEqual(frames[1], { tick: '2', order: ['4'], blocked: ['ship'] })
  assert.deepEqual(frames[2].order, [])
  assert.deepEqual(snapshots, [])
  write.resolve('receipt')
  await yieldTurn()
  region.pulse(5n)
  await yieldTurn()
  assert.equal(region.status().tick, '5')
  assert.equal(region.status().lagTicks, '0')
  assert.deepEqual(frames[3].order, ['2', '3'])
  assert.deepEqual(snapshots[0], ['commit', 'independent', 'receipt', 'ship waiting', 'cargo waiting'])
  region.pulse(15n)
  assert.equal(region.status().tick, '5')
  assert.equal(region.status().lagTicks, '10')
  assert.equal(region.status().reason, 'debt')
  assert.throws(() => region.admit('refused', ['ship']), /unavailable/)
  await region.drain()
})

test('interacting physical state suspends without consuming debt and drains before exit', async () => {
  const writes = [defer(), defer()]
  const settled = []
  const region = new RegionScheduler(0n, {}, {
    step(state, { tick }, _commands, blocked) {
      if (blocked.size) return null
      return { state, effects: tick === '1' ? [
        { entities: ['a'], payload: 0 }, { entities: ['b'], payload: 1 },
      ] : [] }
    },
    reconcile(state, outcome) { settled.push(outcome); return state },
  }, limits, context, () => true, (_tick, operation) => writes[operation].promise, async () => {})
  region.pulse(1n)
  writes[1].resolve('second')
  await yieldTurn()
  region.pulse(2n)
  assert.equal(region.status().tick, '1')
  assert.equal(region.status().reason, 'pending')
  assert.deepEqual(settled, [])
  let drained = false
  const shutdown = region.drain().then(() => { drained = true })
  await yieldTurn()
  assert.equal(drained, false)
  writes[0].resolve('first')
  await shutdown
  region.pulse(2n)
  assert.deepEqual(settled, ['first', 'second'])
  assert.equal(region.status().ready, true)
})
