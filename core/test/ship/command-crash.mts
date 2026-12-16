import assert from 'node:assert/strict'
import { localClient } from '../flight-program/offline-fixture.mts'
import { claim, open } from './command-fixture.mts'

const client = localClient()
const { clock, boundary } = open(client.db(process.argv[2]), 'home', { ms: 0 })
const tick = await clock.recover()
assert.equal(tick.kind, 'active')
const owner = boundary()
assert.equal(await owner.admit('owner-session', claim, tick), 'queued')
assert.equal((await owner.commitNext(tick))?.sequence, 1)
// Exit after the durable commit, before the caller receives a result.
process.exit(71)
