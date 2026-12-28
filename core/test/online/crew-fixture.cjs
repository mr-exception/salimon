const assert = require('node:assert/strict')
const { act, newCharacter, prepare } = require('./cargo-fixture.cjs')
const { editEntries, online, rewriteCheckpoint } = require('./fixture.cjs')

const entity = (client, id) => client.last().entities.find(entry => entry.id === id)
const status = ({ client, shipId }) => entity(client, shipId)?.flight?.status
const flying = client => client.last().entities.filter(({ contact }) => contact?.as === 'ship' && contact.velocity)
const revision = ({ client }) => client.last().self.ship.revision
/** Send a flight request against the ship that the pilot sees, and wait until its outcome shows. */
async function fly(person, request) {
  const answer = await person.client.ask({ ...request, shipRevision: revision(person) })
  if (answer.status === 'accepted') await person.client.see(({ self }) => self.ship.revision === answer.result.shipRevision)
  return answer
}
const start = (person, program, targetId) => fly(person, { kind: 'start-flight', program, ...(targetId && { targetId }) })
const cancel = person => fly(person, { kind: 'cancel-flight' })
const plan = (person, program, targetId) => person.client.ask({ kind: 'forecast-flight', program, ...(targetId && { targetId }) })
/** Metres between two ships that someone sees. */
const gap = ({ client }, one, other) => Math.hypot(...entity(client, one.shipId).position.offsets.map((value, axis) => value - entity(client, other.shipId).position.offsets[axis]))
/** What one ship's scanner calls another one. Those in orbit are all within its range, and only distance tells them apart. */
function contactOf(person, other) {
  const position = entity(other.client, other.shipId).position.offsets.map(Number)
  return flying(person.client).map(({ id, position: { offsets } }) => ({ id, away: Math.hypot(...offsets.map((value, axis) => value - position[axis])) }))
    .sort((a, b) => a.away - b.away)[0].id
}

const frameOf = ({ client, runId }) => entity(client, runId).position.frameId
/** Walk to a spot in a ship or in the station and stand there. */
async function walkTo(person, frameId, [x, y]) {
  const { client, runId } = person
  assert.equal((await client.ask({ kind: 'walk-to', frameId, x, y })).status, 'accepted')
  await client.see(() => {
    const { offsets } = entity(client, runId).position
    return frameOf(person) === frameId && Math.abs(Number(offsets[0]) - x) < .05 && Math.abs(Number(offsets[2]) - y) < .05
  })
}

/** Pilots in the chairs of their own closed Scouts. */
async function crew(t, names, options) {
  const world = await online(t, options)
  let core = await world.start()
  const people = await Promise.all(names.map(async name => newCharacter(core, await world.account(name))))
  for (const person of people) await prepare(world, person, { kind: 'ship-local', supportId: person.shipId, position: [.9, 0, -3.6] })
  async function enter(person, seated = true) {
    person.client = await core.connect(await person.account.login())
    await person.client.ask({ kind: 'enter' })
    await person.client.see(({ self }) => self)
    if (!seated) return
    await person.client.see(({ self }) => self?.ship)
    assert.equal((await act(person.client, 'sit', person.shipId + ':cockpit')).status, 'accepted')
  }
  /** Restart Core after some downtime. Everyone takes the chair again, unless `seated` says no. Only those in `entering` come back.
   * `meanwhile` changes records while Core is down. */
  async function restart(seconds, { edit, meanwhile, seated = () => true, entering = people } = {}) {
    assert.equal(await core.close(), undefined)
    await meanwhile?.()
    if (edit) await rewriteCheckpoint(world, { edit })
    world.skip(Math.ceil(seconds))
    core = await world.start()
    for (const person of entering) await enter(person, seated(person))
  }
  await restart(0, { edit: editEntries('ships', ships => { for (const ship of ships) ship.door = 'closed' }) })
  return { world, people, restart, elapse: seconds => world.elapse(core, Math.ceil(seconds)), ready: () => core.simulation.ready() }
}

module.exports = { cancel, contactOf, crew, entity, flying, frameOf, gap, plan, revision, start, status, walkTo }
