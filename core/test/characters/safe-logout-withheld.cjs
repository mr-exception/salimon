const { MongoClient } = require('mongodb')
const { localAuthMongoUri, requireLocalReplicaPrimary } = require('../local-auth-mongo.cjs')
const { openSafeLogout } = require('../../dist/characters/safe-logout.js')
const { ports } = require('./safe-logout-fixture.cjs')

async function commit() {
  const [uri, name, request] = process.argv.slice(2)
  if (!/^character_test_[a-f0-9]{32}$/.test(name)) throw Error('Invalid fixture database')
  const client = new MongoClient(localAuthMongoUri(uri))
  try {
    await requireLocalReplicaPrimary(client)
    const db = client.db(name)
    await openSafeLogout(db, ports(db)).confirm(...JSON.parse(request), true)
  } finally {
    await client.close()
  }
}

commit().catch(error => { console.error(error); process.exitCode = 1 })
