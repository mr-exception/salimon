// A real Core with administration, on a database of its own that is dropped at the end. It needs `npm run build` in `core/` and the local MongoDB.
const { createServer } = require('node:http')
const { adminCore } = require('../../../core/test/admin/fixture.cjs')

const { health, liveWorld, seed } = require('./records.cjs')
const { starts, seedUniverse } = require('./universe.cjs')

const cleanups = []
void (async () => {
  // No simulation runs here. The tests of Core read a real one.
  const core = await adminCore({ after: cleanup => cleanups.push(cleanup) }, { origin: 'http://127.0.0.1:4174', port: 4176, live: liveWorld, health: { ...health, simulation: { ...health.simulation, starts } }, commands: true })
  await seed(core.db)
  await seedUniverse(core)
  // What a person with access to the container does, and what only time does. Never a part of Core.
  const actions = {
    add: ({ name, role }) => core.members.add(name, role),
    role: ({ name, role }) => core.members.setRole(name, role),
    disable: ({ name }) => core.members.disable(name),
    'end-sessions': async ({ name }) => {
      const { _id } = await core.db.collection('admin_staff').findOne({ name })
      await core.db.collection('admin_sessions').updateMany({ staffId: _id }, { $set: { expiresAt: new Date(0) } })
    },
    'age-proof': async ({ name }) => {
      const { _id } = await core.db.collection('admin_staff').findOne({ name })
      await core.db.collection('admin_sessions').updateMany({ staffId: _id }, { $set: { verifiedAt: new Date(Date.now() - 11 * 60_000) } })
    },
    // All tests come from one address, which has 20 attempts.
    'clear-limits': () => core.db.collection('admin_limits').deleteMany({}),
  }
  const control = createServer((request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1')
    if (url.pathname === '/') return void response.end()
    Promise.resolve(actions[url.pathname.slice(1)](Object.fromEntries(url.searchParams)))
      .then(result => response.end(JSON.stringify(result ?? null)), error => { response.statusCode = 500; response.end(String(error)) })
  }).listen(4177, '127.0.0.1')
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, async () => {
    control.close()
    for (const cleanup of cleanups) await cleanup()
    process.exit()
  })
})().catch(error => { console.error(error); process.exit(1) })
