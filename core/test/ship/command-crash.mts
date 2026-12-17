import assert from 'node:assert/strict'
import { localClient } from '../flight-program/offline-fixture.mts'
import { claim, open, openFundedFabricator, start } from './command-fixture.mts'

const client = localClient()
const db = client.db(process.argv[2])
if (process.argv[3] === 'funded-fabricator') {
  const time = { ms: 0, connected: true }
  const { clock, commands, settlement } = openFundedFabricator(db, time)
  const anchor = await clock.recover()
  assert.equal(anchor.kind, 'active')
  await settlement.resume(anchor)
  assert.equal(await commands.admit('owner-session', start, anchor), 'queued')
  assert.equal((await commands.commitNext(anchor))?.revision, 2)
  time.connected = false
  time.ms = 17
  const tick = await clock.pulse()
  assert.equal(tick.kind, 'active')
  assert.equal((await settlement.settle(tick, 2)).fundedQ, 5000)
  // Parent kills the authority after the durable publication.
  process.send!('funded')
  await new Promise(() => { setInterval(() => {}, 1000) })
}
const { clock, boundary } = open(db, 'home', { ms: 0 })
const tick = await clock.recover()
assert.equal(tick.kind, 'active')
const owner = boundary()
assert.equal(await owner.admit('owner-session', claim, tick), 'queued')
assert.equal((await owner.commitNext(tick))?.sequence, 1)
// Exit after the durable commit, before the caller receives a result.
process.exit(71)
