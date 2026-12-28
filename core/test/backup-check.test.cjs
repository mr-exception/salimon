const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { spawnSync } = require('node:child_process')
const { join } = require('node:path')
const { test } = require('node:test')
const { checkRestored } = require('../dist/backup-check')
const { online } = require('./online/fixture.cjs')

const failed = findings => findings.filter(({ level }) => level === 'failed').map(({ text }) => text)

test('a copy of a played world passes, and each kind of damage fails with its reason', { timeout: 120_000 }, async t => {
  const world = await online(t)
  const core = await world.start()
  for (const name of ['Ada', 'Ben']) {
    const client = await core.connect(await (await world.account(name)).login())
    await client.ask({ kind: 'provision' })
    await client.ask({ kind: 'enter' })
    client.ws.close()
  }
  assert.equal(await core.close(), undefined)
  const { client } = world.db

  /** Copy the database as a restore would leave it, damage the copy and check it. */
  async function check(damage = async () => {}) {
    const name = 'salimon_backup_test_' + randomUUID().replaceAll('-', ''), copy = client.db(name)
    try {
      for (const { name: collection } of await world.db.listCollections().toArray()) {
        await copy.createCollection(collection)
        const indexes = (await world.db.collection(collection).listIndexes().toArray()).filter(index => index.name !== '_id_').map(({ v, ...index }) => index)
        if (indexes.length) await copy.collection(collection).createIndexes(indexes)
        const records = await world.db.collection(collection).find().toArray()
        if (records.length) await copy.collection(collection).insertMany(records)
      }
      await damage(copy)
      return await checkRestored(world.mongodbUri, name)
    } finally { await copy.dropDatabase() }
  }

  const good = await check()
  assert.deepEqual(failed(good), [])
  assert.match(good[0].text, /2 accounts, 2 characters/)
  assert.match(good.at(-1).text, /^Core opens the world/)

  // A Core that was running when the backup was made still holds the world in it.
  assert.deepEqual(failed(await check(copy => copy.collection('simulation_metadata').updateOne({}, { $set: { owner: 'other', expiresAt: new Date(Date.now() + 60_000) } }))), [])

  for (const [damage, message] of [
    [copy => copy.dropCollection('characters'), /Missing or empty: characters$/],
    [copy => copy.collection('simulation_checkpoint_heads').deleteMany({}), /Missing or empty: simulation_checkpoint_heads$/],
    [copy => copy.collection('accounts').dropIndex('v1_email_unique'), /indexes are not those.*: Missing in accounts$/],
    [copy => copy.collection('characters').dropIndex('v1_living_account'), /: Missing in characters$/],
    [copy => copy.collection('accounts').deleteOne({}), /^1 sign-in identities without their account$/],
    [copy => copy.collection('characters').deleteOne({}), /^1 ships without their character$/],
    [copy => copy.collection('simulation_critical_receipts').deleteOne({}), /^1 operations without their receipt$/],
    [copy => copy.collection('simulation_checkpoint_chunks').updateMany({ kind: 'characters' }, { $set: { payload: 'AAAA' } }), /checkpoint of the world is damaged: Its parts/],
    [copy => copy.collection('simulation_critical_sequences').updateOne({}, { $set: { sequence: '0' } }), /damaged: It is newer than the operations/],
  ]) {
    const [first, ...more] = failed(await check(damage))
    assert.match(first ?? 'nothing failed', message)
    assert.deepEqual(more, [])
  }
})

test('the command accepts only the name of a disposable server', () => {
  for (const [target, database] of [['', ''], ['mongodb://user:sentinel@db.example.test', 'salimon'], ['core.example.test', 'salimon'], ['salimon-restore-a', 'sentinel://x']]) {
    const { status, stdout, stderr } = spawnSync(process.execPath, [join(__dirname, '../dist/backup-check.js'), target, database], { encoding: 'utf8' })
    assert.equal(status, 1)
    assert.match(stderr, /Usage: node|could not run/)
    assert.doesNotMatch(stdout + stderr, /sentinel/)
  }
})
