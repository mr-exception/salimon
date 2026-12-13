import { localClient, openOffline } from './offline-fixture.mts'

// The parent owns the disposable DB. Exit after commit before sending any
// reply, to model a lost acknowledgment without an external fault injector.
const client = localClient()
const db = client.db(process.argv[2])
const clock = { ms: 0 }
const { authority, ship } = openOffline(db, 'crash', clock)
if ((await authority.recover()).kind !== 'active') process.exit(1)
for (const ms of [17, 34]) {
  clock.ms = ms
  if ((await ship.pulse(false)).kind !== 'committed') process.exit(2)
}
process.exit(71)
