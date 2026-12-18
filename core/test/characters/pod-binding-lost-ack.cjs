const { MongoClient } = require('mongodb')
const { localAuthMongoUri, requireLocalReplicaPrimary } = require('../local-auth-mongo.cjs')
const { openPodBinding } = require('../../dist/characters/pod-binding.js')
const { fixturePorts, catalog } = require('./pod-binding-fixture.cjs')

async function commit() {
  const [uri, name, request] = process.argv.slice(2)
  if (!/^character_test_[a-f0-9]{32}$/.test(name)) throw Error('Invalid fixture database')
  const client = new MongoClient(localAuthMongoUri(uri))
  await requireLocalReplicaPrimary(client)
  const db = client.db(name)
  const [context, action, confirmation] = JSON.parse(request)
  await openPodBinding(db, fixturePorts(db), catalog).commit(context, action, confirmation)
  // Synchronization marker for the test. The result is deliberately withheld before process loss.
  process.send('committed')
}
commit().catch(error => { console.error(error); process.exitCode = 1; process.disconnect() })
