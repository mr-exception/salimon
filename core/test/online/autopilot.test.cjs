const assert = require('node:assert/strict')
const { test } = require('node:test')
const { AUTOPILOT, autopilotOf, autopilotView, dueProgram, editQueue, finish, programFrom, programView } = require('../../dist/online/autopilot')

const coast = { kind: 'coast', ticksLeft: 600 }, run = { id: 'now', asked: coast, startTick: '5', usedQ: 90 }
const entry = (id, startTick) => ({ id, runId: 'pilot', program: coast, ...(startTick && { startTick }) })
const ship = (...entries) => entries.reduce((ship, entry) => editQueue(ship, { kind: 'add', entry }), { shipId: 'scout', flight: {} })

test('the next program is due at its tick, when the ship is free and nothing holds the queue', () => {
  const waiting = ship(entry('one', '100'), entry('two')), due = (ship, tick) => dueProgram({ scout: ship }, String(tick))?.programId
  assert.deepEqual([due(waiting, 99), due(waiting, 100), due(ship(entry('two')), 1), due(ship(), 1)], [undefined, 'one', 'two', undefined])
  assert.equal(due({ ...waiting, flight: { program: coast } }, 100), undefined)
  // A ship on the ground cannot start it, and settling that holds the queue.
  assert.equal(due({ ...waiting, flight: undefined }, 100), 'one')
  const held = editQueue(waiting, { kind: 'hold', why: 'no-way-back' })
  assert.deepEqual([due(held, 100), due(editQueue(held, { kind: 'resume' }), 100)], [undefined, 'one'])
  assert.deepEqual([waiting, held].map(ship => dueProgram({ scout: editQueue(ship, { kind: 'resume' }) }, '100').revision), [3, 4])
})

test('an interrupted program holds what follows, a finished one does not, and an empty queue is never held', () => {
  const waiting = ship(entry('one')), left = { ...coast, ticksLeft: 20 }
  assert.equal(finish(waiting, left, run, 'done', '9').autopilot.held, undefined)
  const cut = finish(waiting, left, run, 'unfunded', '9')
  assert.equal(cut.autopilot.held, 'unfunded')
  assert.deepEqual(cut.autopilot.outcomes, [{ id: 'now', program: left, why: 'unfunded', startTick: '5', endTick: '9', usedQ: 90 }])
  assert.deepEqual(finish(waiting, left, run, 'done', '9').autopilot.outcomes[0].program, coast)
  assert.equal(finish(ship(), left, run, 'cancelled', '9').autopilot.held, undefined)
  for (const edit of [{ kind: 'drop' }, { kind: 'drop', id: 'one' }]) assert.deepEqual([editQueue(cut, edit).autopilot.entries, editQueue(cut, edit).autopilot.held], [[], undefined])
  assert.equal(editQueue(cut, { kind: 'drop', id: 'other' }).autopilot.held, 'unfunded')
  let busy = ship()
  for (let i = 0; i < 20; i++) busy = finish(busy, coast, { ...run, id: String(i) }, 'done', '9')
  assert.deepEqual([busy.autopilot.outcomes.length, busy.autopilot.outcomes.at(-1).id], [AUTOPILOT.outcomes, '19'])
  assert.equal(autopilotOf({}).revision, 0)
})

test('an owner sees their programs as they sent them, with targets by the names of their scanner', () => {
  const names = { contact: 'ship' }, back = { ship: 'contact' }
  for (const program of [{ kind: 'orient', frame: { kind: 'orbit' }, direction: [1, 0, 0] }, { kind: 'velocity', frame: { kind: 'target', targetId: 'contact' }, velocityMps: [0, 1, 0] },
    { kind: 'burn', mode: 'ahead', percent: 5, ticks: 60 }, { kind: 'coast', ticks: 60 }, { kind: 'capture' }]) {
    const started = programFrom(program, name => names[name])
    if (program.frame?.targetId) assert.equal(started.frame.targetId, 'ship')
    assert.deepEqual(programView({ ...started, ticks: 5, plane: [0, 0, 1], stopping: 'done' }, subject => back[subject]), program)
  }
  const program = { kind: 'orient', frame: { kind: 'target', targetId: 'ship' }, direction: [1, 0, 0] }
  const view = autopilotView(editQueue({ ...ship({ ...entry('one', '100'), program }), flight: { program, run } }, { kind: 'hold', why: { inTheWay: 'ship' } }), subject => back[subject])
  assert.ok(!JSON.stringify(view).includes('"ship"'))
  assert.deepEqual([view.held, view.active.usedJ, view.queue[0].startTick], [{ reason: 'in-the-way', contactId: 'contact' }, 2, '100'])
})
