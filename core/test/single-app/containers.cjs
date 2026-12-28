const { execFile } = require('node:child_process')
const { randomBytes, randomUUID } = require('node:crypto')
const { chmod, writeFile } = require('node:fs/promises')
const { join } = require('node:path')
const { promisify } = require('node:util')
const { openAccountRepository } = require('../../dist/accounts/repository')
const { createOutbox } = require('../../dist/mail/outbox')
const { fakeAws } = require('../fake-aws.cjs')
const { until } = require('../online/fixture.cjs')
const { deployment } = require('../online/readiness-fixture.cjs')
const example = require('../../gameplay-settings.example.json')

const run = promisify(execFile)
const image = process.env.CORE_QUALIFY_IMAGE ?? 'salimon-core:qualify'
const region = 'us-east-1'
const roles = { MAIL_WORKER_EMBEDDED: 'true', MAIL_EVENTS_EMBEDDED: 'true' }

/** The unchanged Core image in containers on the host's network, with a disposable database, a loopback AWS and a local time server.
 * It runs in test mode, because production mode demands a MongoDB with TLS and a password. */
async function containers(t) {
  const world = await deployment(t)
  const aws = await fakeAws(t, region)
  await writeFile(join(aws.directory, 'time.conf'), 'local stratum 1\nallow 127.0.0.1\nbindaddress 127.0.0.1\ncmdport 0\npidfile /tmp/time.pid\n')
  // The image runs as another user.
  for (const name of ['', 'transport.cjs', 'time.conf']) await chmod(join(aws.directory, name), name ? 0o644 : 0o755)
  const repository = await openAccountRepository(world)
  world.cleanups.push(() => repository.close())
  const outbox = createOutbox(repository.models, Buffer.from(world.env.MAIL_PAYLOAD_KEY, 'base64'), Buffer.from(world.env.MAIL_SUPPRESSION_KEY, 'base64'))

  const env = { ...world.env, ...aws.env, NODE_ENV: 'test', HOST: '127.0.0.1', PORT: String(world.port), GAMEPLAY_ENABLED: 'true',
    GAMEPLAY_TRANSFER_KEY: randomBytes(32).toString('base64'), GAMEPLAY_TIME_SERVERS: '127.0.0.1',
    GAMEPLAY_SETTINGS: JSON.stringify({ ...example, epoch: { ...example.epoch, day: Math.floor(Date.now() / 86_400_000) } }),
    API_PUBLIC_URL: world.config.apiPublicUrl, CLIENT_PUBLIC_URL: world.config.clientPublicUrl, CORS_ALLOWED_ORIGINS: world.config.clientPublicUrl,
    MONGODB_URI: world.mongodbUri, MONGODB_DATABASE: world.mongodbDatabase, NODE_OPTIONS: '--require /fixture/transport.cjs' }
  const docker = async (...args) => (await run('docker', args, { env: { ...process.env, ...env }, maxBuffer: 1 << 26 })).stdout.trim()
  const names = []
  world.cleanups.push(async () => { for (const name of names) await docker('rm', '--force', name) })

  /** Start a container of the image. Without a command it runs what Coolify runs. */
  async function start(overrides = {}, command = [], options = []) {
    const name = 'salimon-qualify-' + randomUUID().slice(0, 8)
    names.push(name)
    const variables = { ...env, ...overrides }
    // Names only, so that no key is on a command line.
    await run('docker', ['run', '--detach', '--name', name, '--network', 'host', '--volume', aws.directory + ':/fixture:ro', ...options,
      ...Object.keys(variables).flatMap(variable => ['--env', variable]), image, ...command], { env: { ...process.env, ...variables } })
    const logs = async () => {
      const { stdout, stderr } = await run('docker', ['logs', name], { maxBuffer: 1 << 26 })
      return stdout + stderr
    }
    return { name, logs,
      stop: () => docker('stop', '--time', '60', name), again: () => docker('start', name), kill: () => docker('kill', name),
      state: async () => JSON.parse(await docker('inspect', '--format', '{{json .State}}', name)),
      /** Wait for its end and return its exit code. */
      ended: async () => Number(await docker('wait', name)),
      exec: (...args) => docker('exec', '--env', 'NODE_OPTIONS=', name, ...args) }
  }
  await start({}, ['chronyd', '-d', '-x', '-f', '/fixture/time.conf'], ['--user', 'root'])

  const health = () => world.request('GET', 'health/ready').then(async response => ({ status: response.status, ...await response.json() }), () => null)
  return { world, aws, repository, outbox, start, health,
    ready: () => until(async () => (await health())?.status === 'ready', 'Core did not become ready', 9000),
    enqueue: to => outbox.enqueue({ accountId: 'fixture', kind: 'account-deleted', to, expiresAt: new Date(Date.now() + 3_600_000) }),
    outcome: async id => (await repository.models.outbox.findById(id).lean()).outcome }
}

module.exports = { containers, roles }
