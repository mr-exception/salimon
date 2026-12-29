const assert = require('node:assert/strict')
const { execFile, execFileSync } = require('node:child_process')
const { createHash, randomUUID } = require('node:crypto')
const { chmod, mkdtemp, readFile, readdir, rm, writeFile } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { test } = require('node:test')
const { setTimeout: delay } = require('node:timers/promises')
const { MongoClient } = require('mongodb')

// Needs Docker and the image: docker build --tag salimon-core:qualify core
const image = process.env.CORE_QUALIFY_IMAGE ?? 'salimon-core:qualify'
const tools = 'mongo:8.0'
const password = 'sentinel-password'
const scripts = join(__dirname, '../../scripts')
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 28 }).trim()
/** Run one of the scripts and return how it ended. */
const script = (name, ...args) => new Promise(resolve => {
  const began = performance.now()
  execFile('bash', [join(scripts, name), ...args], (error, stdout, stderr) =>
    resolve({ code: error ? error.code : 0, output: stdout + stderr, seconds: (performance.now() - began) / 1000 }))
})

test('a backup of a running server is one moment of it, and only a good one passes the restore check', { timeout: 300_000 }, async t => {
  const id = 'salimon-backup-test-' + randomUUID().slice(0, 8)
  const directory = await mkdtemp(join(tmpdir(), 'salimon-backup-'))
  const containers = []
  t.after(async () => {
    for (const name of containers) docker('rm', '--force', '--volumes', name)
    docker('volume', 'rm', '--force', id)
    docker('network', 'rm', id)
    await rm(directory, { recursive: true, force: true })
  })
  docker('network', 'create', id)
  docker('volume', 'create', id)

  // A server certificate of its own authority, as a real server has.
  const openssl = (...args) => execFileSync('openssl', args, { cwd: directory, stdio: 'ignore' })
  openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ca.key', '-out', 'ca.pem', '-subj', '/CN=test-ca', '-days', '2')
  openssl('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'server.key', '-out', 'server.csr', '-subj', '/CN=source')
  await writeFile(join(directory, 'names'), `subjectAltName=DNS:${id},DNS:localhost`)
  openssl('x509', '-req', '-in', 'server.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-days', '2', '-extfile', 'names', '-out', 'server.crt')
  await writeFile(join(directory, 'server.pem'), await readFile(join(directory, 'server.key'), 'utf8') + await readFile(join(directory, 'server.crt'), 'utf8'))
  await writeFile(join(directory, 'keyfile'), createHash('sha512').update(randomUUID()).digest('base64'))

  /** Start the source on the test's network, reachable only from this computer. */
  async function startSource(server = '') {
    containers.push(id)
    docker('run', '--detach', '--name', id, '--network', id, '--publish', '127.0.0.1::27017', '--volume', directory + ':/in:ro', '--volume', id + ':/data/db', '--entrypoint', 'bash', tools, '-c',
      `mkdir /tls; cp /in/*.pem /in/keyfile /tls; chown -R mongodb /tls /data/db; chmod 400 /tls/keyfile; exec gosu mongodb mongod --replSet rs0 --bind_ip_all --setParameter ttlMonitorEnabled=false ${server}`)
    const host = '127.0.0.1:' + docker('port', id, '27017').split(':').at(-1)
    const client = new MongoClient(`mongodb://${host}/?directConnection=true`, server ? { tls: true, tlsCAFile: join(directory, 'ca.pem'), servername: 'localhost', auth: { username: 'root', password } } : {})
    for (let attempt = 0; ; attempt++) {
      try {
        await client.db('admin').command({ replSetInitiate: { _id: 'rs0', members: [{ _id: 0, host: id + ':27017' }] } }).catch(error => { if (error.codeName !== 'AlreadyInitialized') throw error })
        if ((await client.db('admin').command({ hello: 1 })).isWritablePrimary) return { host, client }
      } catch (error) { if (attempt > 100) throw error }
      await delay(200)
    }
  }
  const hashOf = async (client, name) => (await client.db(name).command({ dbHash: 1 })).collections
  /** Restore an archive into another server of the test and look at it. */
  async function restored(archive, look) {
    const name = id + '-copy-' + randomUUID().slice(0, 4)
    containers.push(name)
    docker('run', '--detach', '--name', name, '--publish', '127.0.0.1::27017', tools, 'mongod', '--bind_ip_all', '--replSet', 'copy', '--setParameter', 'ttlMonitorEnabled=false')
    const client = new MongoClient(`mongodb://127.0.0.1:${docker('port', name, '27017').split(':').at(-1)}/?directConnection=true`)
    try {
      for (let attempt = 0; attempt < 100; attempt++) {
        const primary = await client.db('admin').command({ replSetInitiate: { _id: 'copy', members: [{ _id: 0, host: '127.0.0.1:27017' }] } }).catch(() => {})
          .then(() => client.db('admin').command({ hello: 1 })).then(hello => hello.isWritablePrimary, () => false)
        if (primary) break
        await delay(200)
      }
      execFileSync('bash', ['-c', 'docker exec --interactive "$0" mongorestore --archive --gzip --oplogReplay --stopOnError <"$1"', name, archive], { stdio: 'pipe' })
      await look(client)
    } finally { await client.close() }
  }
  const output = join(directory, 'backups')
  execFileSync('mkdir', ['-m', '700', output])
  const newest = async () => join(output, (await readdir(output)).filter(name => name.endsWith('.archive.gz')).sort().at(-1))
  const leftovers = target => docker('ps', '--all', '--quiet', '--filter', 'name=' + target) + docker('network', 'ls', '--quiet', '--filter', 'name=' + target)
  const target = () => 'salimon-restore-test-' + randomUUID().slice(0, 8)
  const check = (archive, name = target()) => script('restore-check.sh', '--archive', archive, '--target', name, '--core-image', image)

  const plain = await startSource()
  const config = join(directory, 'config.yaml')
  await writeFile(config, `uri: mongodb://${id}:27017/?replicaSet=rs0\n`, { mode: 0o600 })

  await t.test('while Core runs and transactions change records at both ends of a collection', async t => {
    process.env.CORE_TEST_MONGODB_URI = `mongodb://${plain.host}/?replicaSet=rs0&directConnection=true`
    const { online } = require('../online/fixture.cjs')
    const world = await online(t)
    const core = await world.start()
    const players = []
    for (const name of ['Ada', 'Ben']) {
      const player = await core.connect(await (await world.account(name)).login())
      await player.ask({ kind: 'provision' })
      await player.ask({ kind: 'enter' })
      players.push(player)
    }
    const ledger = plain.client.db('neighbour').collection('ledger')
    await ledger.insertMany(Array.from({ length: 40_000 }, (_, index) => ({ _id: index, count: 0, filler: randomUUID().repeat(20) })))
    let writing = true, transfers = 0
    const writer = (async () => {
      while (writing) {
        await plain.client.withSession(session => session.withTransaction(async () => {
          for (const _id of [0, 20_000, 39_999]) await ledger.updateOne({ _id }, { $inc: { count: 1 } }, { session })
        }))
        transfers++
      }
    })()
    const before = Object.values(core.simulation.metrics())[0]
    const made = await script('backup.sh', '--config', config, '--database', world.mongodbDatabase, '--output', output, '--network', id)
    writing = false
    await writer
    assert.equal(made.code, 0, made.output)
    const after = Object.values(core.simulation.metrics())[0]
    assert.ok(after.ready && BigInt(after.tick) > BigInt(before.tick) && after.checkpointFailedAttempts === 0, JSON.stringify(after))
    const archive = await newest()
    t.diagnostic(`backup with Core running: ${made.seconds.toFixed(1)} s, ${(await readFile(archive)).length} bytes, ${transfers} transactions`)

    const passed = await check(archive)
    t.diagnostic(`restore check: ${passed.seconds.toFixed(1)} s`)
    assert.equal(passed.code, 0, passed.output)
    assert.match(passed.output, /2 accounts, 2 characters[\s\S]*Core opens the world from this backup/)
    await restored(archive, async client => {
      const counts = (await client.db('neighbour').collection('ledger').find({ _id: { $in: [0, 20_000, 39_999] } }).toArray()).map(({ count }) => count)
      assert.equal(new Set(counts).size, 1, String(counts))
      assert.ok(counts[0] > 0)
    })
    for (const player of players) player.ws.close()
    assert.equal(await core.close(), undefined)
    // The rest of the test needs this world after the fixture has removed its own.
    execFileSync('bash', ['-c', `docker exec ${id} mongodump --quiet --db ${world.mongodbDatabase} --archive | docker exec -i ${id} mongorestore --quiet --archive --nsFrom '${world.mongodbDatabase}.*' --nsTo 'salimon_private.*'`], { stdio: 'pipe' })
  })

  // The same data behind TLS and a password, as on a real server. The user may only make backups.
  const source = await hashOf(plain.client, 'salimon_private')
  for (const [user, role] of [['root', 'root'], ['backup', 'backup']]) await plain.client.db('admin').command({ createUser: user, pwd: password, roles: [role] })
  await plain.client.close()
  docker('stop', id)
  docker('rm', '--volumes', id)
  containers.shift()
  const secure = await startSource('--auth --keyFile /tls/keyfile --tlsMode requireTLS --tlsCertificateKeyFile /tls/server.pem --tlsCAFile /tls/ca.pem --tlsAllowConnectionsWithoutCertificates')
  t.after(() => secure.client.close())
  const address = secret => `uri: mongodb://backup:${secret}@${id}:27017/?replicaSet=rs0&tls=true&tlsCAFile=/run/backup/ca.pem&authSource=admin\n`
  await writeFile(config, address(password), { mode: 0o600 })
  const backup = (overrides = {}) => script('backup.sh', ...Object.entries({ '--config': config, '--database': 'salimon_private', '--output': output, '--network': id,
    '--ca': join(directory, 'ca.pem'), ...overrides }).flat())
  let archive

  await t.test('over TLS with a user that may only make backups, every record and index comes back', async t => {
    const made = await backup()
    assert.equal(made.code, 0, made.output)
    archive = await newest()
    assert.doesNotMatch(made.output + await readFile(archive.replace('.archive.gz', '.manifest'), 'utf8'), /sentinel|mongodb:/)
    const [passed] = await Promise.all([check(archive), restored(archive, async client => {
      assert.deepEqual(await hashOf(client, 'salimon_private'), source)
      const indexes = db => Promise.all(Object.keys(source).sort().map(async name => [name, (await db.collection(name).listIndexes().toArray()).sort((a, b) => a.name < b.name ? -1 : 1)]))
      assert.deepEqual(await indexes(client.db('salimon_private')), await indexes(secure.client.db('salimon_private')))
    })])
    assert.equal(passed.code, 0, passed.output)
    t.diagnostic(`restore check: ${passed.seconds.toFixed(1)} s`)
  })

  await t.test('a backup that cannot be complete leaves no file, and no secret in its output', async () => {
    const files = await readdir(output)
    const wrong = join(directory, 'wrong.yaml'), open = join(directory, 'open.yaml')
    await writeFile(wrong, address('sentinel-wrong'), { mode: 0o600 })
    await writeFile(open, address(password))
    await chmod(open, 0o644)
    for (const [overrides, message] of [
      [{ '--config': wrong }, /AuthenticationFailed|auth error[\s\S]*incomplete and was removed/],
      [{ '--config': open }, /Others can read/],
      [{ '--database': 'salimon_other' }, /no collection salimon_other\.accounts/],
      [{ '--output': join(directory, 'nowhere') }, /does not exist/],
      [{ '--database': 'a;b' }, /Usage/],
    ]) {
      const { code, output: text } = await backup(overrides)
      assert.notEqual(code, 0)
      assert.match(text, message)
      assert.doesNotMatch(text, /sentinel/)
    }
    assert.deepEqual(await readdir(output), files)
  })

  await t.test('a damaged, foreign or incomplete archive fails, and nothing of the check stays', async () => {
    const good = await readFile(archive), manifest = await readFile(archive.replace('.archive.gz', '.manifest'), 'utf8')
    /** A changed archive. With `sealed` its manifest is made to fit, as if it had been damaged before. */
    async function variant(name, bytes, { sealed = false, edit = text => text } = {}) {
      const path = join(output, name + '.archive.gz')
      await writeFile(path, bytes)
      let text = manifest.replace(/^archive=.*/m, `archive=${name}.archive.gz`)
      if (sealed) text = text.replace(/^bytes=.*/m, 'bytes=' + bytes.length).replace(/^sha256=.*/m, 'sha256=' + createHash('sha256').update(bytes).digest('hex'))
      await writeFile(path.replace('.archive.gz', '.manifest'), edit(text))
      return path
    }
    const flipped = Buffer.from(good)
    flipped[good.length >> 1] ^= 0xff
    const cut = good.subarray(0, good.length >> 1)
    const cases = [
      [await variant('cut', cut), /cut off or changed/],
      [await variant('flipped', flipped), /does not match its checksum/],
      [await variant('sealed-cut', cut, { sealed: true }), /cannot be restored/],
      [await variant('sealed-other', Buffer.from('not an archive'), { sealed: true }), /cannot be restored/],
      [await variant('neighbour', good, { edit: text => text.replace(/^database=.*/m, 'database=neighbour') }), /Not a complete backup of this database[\s\S]*did not pass/],
      [await variant('renamed', good, { edit: text => text.replace(/^archive=.*/m, 'archive=another.archive.gz') }), /belongs to another archive/],
      [await variant('tools', good, { edit: text => text.replace(/^tools=.*/m, 'tools=mongo:7.0') }), /other MongoDB tools/],
      [join(output, 'absent.archive.gz'), /does not exist/],
    ]
    await Promise.all(cases.map(async ([path, message]) => {
      const name = target(), { code, output: text } = await check(path, name)
      assert.notEqual(code, 0, path)
      assert.match(text, message)
      assert.doesNotMatch(text, /sentinel/)
      assert.equal(leftovers(name), '')
    }))
  })

  await t.test('an existing or unclear target is refused and stays as it is', async () => {
    const taken = target()
    containers.push(taken)
    docker('create', '--name', taken, tools)
    for (const [name, message] of [[taken, /exists already/], [id, /must be a new name/], ['salimon_private', /must be a new name/],
      [`mongodb://root:${password}@${id}:27017/`, /must be a new name/], ['salimon-restore-', /must be a new name/]]) {
      const { code, output: text } = await check(archive, name)
      assert.notEqual(code, 0)
      assert.match(text, message)
      assert.doesNotMatch(text, /sentinel/)
    }
    assert.notEqual(leftovers(taken), '')
  })

  assert.deepEqual(await hashOf(secure.client, 'salimon_private'), source)
})
