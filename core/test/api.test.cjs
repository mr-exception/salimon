'use strict';

const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { createServer } = require('node:net');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');

async function availablePort() {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}

// Child output can contain arbitrary errors. Use only the known startup
// envelope and fixed values when reporting a failed launch.
/** One log record without its time, which has to be there. */
function untimed(line) {
  const { time, ...record } = JSON.parse(line);
  assert.ok(Math.abs(Date.parse(time) - Date.now()) < 60_000, 'A record needs its time');
  return record;
}

function startupFailure(stderr) {
  const phases = ['configuration', 'application_setup', 'listen'];
  const categories = ['bind_address_in_use', 'bind_address_unavailable', 'permission_denied', 'unexpected_error'];
  for (const line of stderr.split('\n')) {
    try {
      const event = JSON.parse(line);
      if (event?.event === 'core.invalid_configuration') return 'invalid_configuration';
      if (event?.event === 'core.startup_failed') {
        return [phases.includes(event.phase) ? event.phase : 'unknown_phase',
          categories.includes(event.category) ? event.category : 'other_error'].join('/');
      }
    } catch { /* Ignore non-JSON output. */ }
  }
  return 'no structured startup error';
}

async function start(t, env = {}, preload) {
  const port = await availablePort();
  const child = spawn(process.execPath, [...(preload ? ['--require', preload] : []), 'dist/main.js'], {
    env: { NODE_ENV: 'test', PORT: String(port), ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = once(child, 'close');
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
  });
  let output = '';
  let errors = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { errors += chunk; });
  await Promise.race([
    new Promise(resolve => child.stdout.on('data', chunk => {
      output += chunk;
      if (output.includes('core.listening')) resolve();
    })),
    exited.then(([code, signal]) => {
      const status = Number.isInteger(code) ? `exit ${code}` : signal ? 'terminated by signal' : 'unknown exit';
      throw new Error(`Core exited before listening (${status}, ${startupFailure(errors)})`);
    }),
  ]);
  return {
    crash: async () => {
      child.kill('SIGKILL');
      assert.deepEqual(await exited, [null, 'SIGKILL']);
    },
    get: (path, options) => fetch(`http://127.0.0.1:${port}${path}`, { signal: AbortSignal.timeout(4000), ...options }),
    output: () => output,
    errors: () => errors,
    waitForDiagnostic: async () => {
      for (let attempt = 0; attempt < 100; attempt++) {
        if (errors.includes('core.database_readiness_failed')) return;
        await delay(30);
      }
      assert.fail('Core did not log a database readiness diagnostic');
    },
  };
}

test('production entry point fails closed without revealing malformed credentials', () => {
  const result = spawnSync(process.execPath, ['dist/main.js'], {
    env: {
      NODE_ENV: 'production',
      API_PUBLIC_URL: 'https://api.example.invalid',
      CLIENT_PUBLIC_URL: 'https://client.example.invalid',
      CORS_ALLOWED_ORIGINS: 'https://client.example.invalid',
      MONGODB_URI: 'mongodb://user:private-sentinel@localhost/?tls=false',
      MONGODB_DATABASE: 'salimon_test',
    },
    encoding: 'utf8', timeout: 5000,
  });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.deepEqual(untimed(result.stderr), {
    level: 'error', event: 'core.invalid_configuration', component: 'core', phase: 'configuration', category: 'configuration_invalid', variable: 'MONGODB_URI',
  });
});

test('compiled entry-point harness reports a sanitized startup category', { timeout: 10000 }, async t => {
  await assert.rejects(start(t, { PORT: 'sentinel-invalid-port' }), error => {
    assert.equal(error.message, 'Core exited before listening (exit 1, invalid_configuration)');
    return true;
  });
});

test('unavailable MongoDB yields 503 readiness while liveness and prefixed routes work', { timeout: 10000 }, async t => {
  const port = await availablePort();
  const core = await start(t, { MONGODB_URI: `mongodb://127.0.0.1:${port}/?replicaSet=rs0` });
  const live = await core.get('/api/v1/health/live');
  assert.equal(live.status, 200);
  assert.deepEqual(await live.json(), { status: 'live' });
  assert.equal((await core.get('/health/live')).status, 404);

  const ready = await core.get('/api/v1/health/ready');
  assert.equal(ready.status, 503);
  assert.deepEqual(await ready.json(), { status: 'not_ready', database: 'unavailable' });
  assert.equal((await core.get('/api/v1/health/live')).status, 200);
  assert.equal((await core.get('/api/v1/docs-json')).status, 404);
  const records = core.errors().trim().split('\n').map(line => JSON.parse(line));
  assert.equal(records.length, 1);
  assert.equal(records[0].level, 'warn');
  assert.equal(records[0].event, 'core.database_readiness_failed');
  assert.ok(['connection_refused', 'server_selection_failed', 'timeout'].includes(records[0].category));
  assert.deepEqual(Object.keys(JSON.parse(core.output())).sort(), ['event', 'gameplay', 'level', 'port', 'time']);
});

test('real local replica set is ready, CORS is exact, and OpenAPI is opt-in', { timeout: 10000 }, async t => {
  const uri = process.env.CORE_TEST_MONGODB_URI ?? 'mongodb://127.0.0.1:27017/?replicaSet=rs0&directConnection=true';
  const core = await start(t, { MONGODB_URI: uri, MONGODB_DATABASE: 'salimon_api_test', OPENAPI_ENABLED: 'true' });
  const ready = await core.get('/api/v1/health/ready', { headers: { Origin: 'http://localhost:5173' } });
  assert.equal(ready.status, 200);
  assert.deepEqual(await ready.json(), { status: 'ready', database: 'ready' });
  assert.equal(ready.headers.get('access-control-allow-origin'), 'http://localhost:5173');
  const external = await core.get('/api/v1/health/live', { headers: { Origin: 'https://untrusted.example.invalid' } });
  assert.equal(external.headers.get('access-control-allow-origin'), null);

  const spec = await core.get('/api/v1/docs-json');
  assert.equal(spec.status, 200);
  assert.deepEqual(Object.keys((await spec.json()).paths).sort(), ['/api/v1/health/live', '/api/v1/health/ready']);
  assert.equal((await core.get('/api/v1/docs-yaml')).status, 404);
  assert.equal((await core.get('/api/v1/auth/register', { method: 'POST' })).status, 404);
  assert.equal((await core.get('/api/v1/auth/login', { method: 'POST' })).status, 404);
  assert.equal((await core.get('/api/v1/auth/google', { method: 'POST' })).status, 404);
});

test('valid production startup keeps auth and OpenAPI routes closed', { timeout: 10000 }, async t => {
  const core = await start(t, {
    NODE_ENV: 'production', HOST: '127.0.0.1',
    API_PUBLIC_URL: 'https://api.example.invalid',
    CLIENT_PUBLIC_URL: 'https://client.example.invalid',
    CORS_ALLOWED_ORIGINS: 'https://client.example.invalid',
    MONGODB_URI: 'mongodb://fixture-user:placeholder@127.0.0.1:1/?tls=true',
    MONGODB_DATABASE: 'salimon_api_test',
  });
  assert.equal((await core.get('/api/v1/health/live')).status, 200);
  for (const path of ['docs', 'docs/', 'docs-json', 'docs-yaml', 'docs/swagger-ui.css']) {
    assert.equal((await core.get('/api/v1/' + path)).status, 404);
  }
  assert.equal((await core.get('/api/v1/auth/verify-email')).status, 404);
  for (const route of ['register', 'login', 'google']) {
    assert.equal((await core.get('/api/v1/auth/' + route, { method: 'POST' })).status, 404);
  }
});

const production = {
  NODE_ENV: 'production', HOST: '127.0.0.1',
  API_PUBLIC_URL: 'https://api.example.invalid',
  CLIENT_PUBLIC_URL: 'https://client.example.invalid',
  CORS_ALLOWED_ORIGINS: 'https://client.example.invalid',
  MONGODB_DATABASE: 'salimon_api_test',
};

test('compiled production startup reports a bind error safely', { timeout: 10000 }, async t => {
  const occupied = createServer().listen(0, '127.0.0.1');
  await once(occupied, 'listening');
  t.after(() => occupied.close());
  const result = spawnSync(process.execPath, ['dist/main.js'], {
    env: { ...production, PORT: String(occupied.address().port),
      MONGODB_URI: 'mongodb://fixture:sentinel-secret@localhost/?tls=true' },
    encoding: 'utf8', timeout: 5000,
  });
  assert.equal(result.status, 1);
  const { error, ...record } = untimed(result.stderr);
  assert.deepEqual(record, { level: 'error', event: 'core.startup_failed', component: 'core', phase: 'listen', category: 'bind_address_in_use' });
  assert.equal(error.code, 'EADDRINUSE');
  assert.doesNotMatch(result.stderr, /sentinel/);
});

test('production logs a redacted missing CA diagnosis at startup without a readiness request', { timeout: 10000 }, async t => {
  const path = '/missing-core-ca-fixture/private-file-sentinel.pem';
  const core = await start(t, { ...production,
    MONGODB_URI: 'mongodb://fixture:sentinel-secret@localhost/?tls=true&tlsCAFile=' + encodeURIComponent(path),
  });
  assert.equal((await core.get('/api/v1/health/live')).status, 200);
  await core.waitForDiagnostic();
  const startupDiagnostic = JSON.parse(core.errors());
  const { error, ...record } = untimed(core.errors());
  assert.deepEqual(record, { level: 'warn', event: 'core.database_readiness_failed', category: 'tls_ca_file_missing' });
  assert.equal(error.code, 'ENOENT');
  const ready = await core.get('/api/v1/health/ready?sentinel-query=1', { headers: { authorization: 'sentinel-header' } });
  assert.equal(ready.status, 503);
  assert.deepEqual(await ready.json(), { status: 'not_ready', database: 'unavailable' });
  assert.equal((await core.get('/api/v1/health/ready')).status, 503);
  assert.deepEqual(JSON.parse(core.errors()), startupDiagnostic);
  assert.doesNotMatch(core.output() + core.errors(), /sentinel|localhost/);
});

test('Nest preserves unexpected and expected HTTP responses while logging only safe server-failure data', async t => {
  const { Controller, Get, Module, BadRequestException } = require('@nestjs/common');
  const { NestFactory } = require('@nestjs/core');
  const { RequestDiagnostics } = require('../dist/request-diagnostics');
  class Fixture {
    broken() { throw new Error('sentinel-exception mongodb://user:secret@host'); }
    rejected() { throw new BadRequestException('fixture rejection'); }
  }
  Controller('fixture')(Fixture);
  Get('broken/:id')(Fixture.prototype, 'broken', Object.getOwnPropertyDescriptor(Fixture.prototype, 'broken'));
  Get('rejected')(Fixture.prototype, 'rejected', Object.getOwnPropertyDescriptor(Fixture.prototype, 'rejected'));
  class FixtureModule {}
  Module({ controllers: [Fixture] })(FixtureModule);
  const app = await NestFactory.create(FixtureModule, { logger: false });
  app.useGlobalFilters(new RequestDiagnostics(app.getHttpAdapter()));
  t.after(() => app.close());
  await app.listen(0, '127.0.0.1');
  const capture = t.mock.method(process.stderr, 'write', () => true);
  const origin = await app.getUrl();
  const broken = await fetch(origin + '/fixture/broken/sentinel-param?sentinel-query=1', {
    headers: { authorization: 'sentinel-header', 'x-request-id': 'sentinel-client-id' },
  });
  assert.equal(broken.status, 500);
  assert.deepEqual(await broken.json(), { statusCode: 500, message: 'Internal server error' });
  const rejected = await fetch(origin + '/fixture/rejected');
  assert.equal(rejected.status, 400);
  assert.equal((await rejected.json()).message, 'fixture rejection');
  assert.equal(capture.mock.calls.length, 1);
  assert.doesNotMatch(capture.mock.calls[0].arguments[0], /sentinel|secret/);
  const { requestId, error, ...record } = untimed(capture.mock.calls[0].arguments[0]);
  assert.match(requestId, /^[0-9a-f-]{36}$/);
  assert.equal(broken.headers.get('x-request-id'), requestId);
  assert.equal(rejected.headers.get('x-request-id'), null);
  assert.equal(error.name, 'Error');
  assert.deepEqual(record, { level: 'error', event: 'core.request_failed', method: 'GET',
    route: '/fixture/broken/:id', status: 500, category: 'unexpected_error' });
});

test('compiled B1 runtime and competing workers preserve durable recovery across process restarts', { timeout: 25000 }, async t => {
  const { generateKeyPairSync, randomBytes, randomUUID } = require('node:crypto');
  const { mkdtemp, rm, writeFile } = require('node:fs/promises');
  const { tmpdir } = require('node:os');
  const { join } = require('node:path');
  const { MongoClient } = require('mongodb');
  const { localAuthMongoUri, requireLocalReplicaPrimary } = require('./local-auth-mongo.cjs');
  const { openAccountRepository } = require('../dist/accounts/repository');
  const uri = localAuthMongoUri();
  const directory = await mkdtemp(join(tmpdir(), 'core-b1-runtime-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const database = 'core_b1_' + randomUUID().replaceAll('-', '');
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 3000 });
  t.after(async () => { try { await client.db(database).dropDatabase(); } finally { await client.close(); } });
  await requireLocalReplicaPrimary(client);
  const repository = await openAccountRepository({ mongodbUri: uri, mongodbDatabase: database });
  try { await repository.applyIndexes(); } finally { await repository.close(); }

  const pair = generateKeyPairSync('rsa', { modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
  const api = 'https://api.fixture.invalid';
  const origin = 'https://client.fixture.invalid';
  const env = {
    AUTH_ENABLED: 'true', API_PUBLIC_URL: api, CLIENT_PUBLIC_URL: origin, MONGODB_URI: uri, MONGODB_DATABASE: database,
    MAIL_PROVIDER: 'ses', AUTH_JWT_KEY_ID: 'fixture-key', AUTH_JWT_PRIVATE_KEY: pair.privateKey,
    AUTH_JWT_PUBLIC_KEYS: JSON.stringify([['fixture-key', pair.publicKey]]),
    GOOGLE_CLIENT_ID: 'fixture-app', GOOGLE_CLIENT_SECRET: 'fixture-secret',
    GOOGLE_REDIRECT_URI: api + '/api/v1/auth/google/callback',
    TURNSTILE_SECRET_KEY: 'fixture-captcha-key', TERMS_VERSION: 'fixture-tos', PRIVACY_POLICY_VERSION: 'fixture-privacy',
    AUTH_TRUSTED_PROXY_IPS: '127.0.0.1',
  };
  for (const name of ['AUTH_ABUSE_KEY', 'AUTH_CSRF_KEY', 'AUTH_OIDC_FLOW_KEY', 'MAIL_PAYLOAD_KEY', 'MAIL_SUPPRESSION_KEY']) {
    env[name] = randomBytes(32).toString('base64');
  }
  const preload = join(directory, 'provider-fixture.cjs');
  await writeFile(preload, `
    globalThis.fetch = async (url, settings) => {
      if (url === 'https://challenges.cloudflare.com/turnstile/v0/siteverify') {
        if (settings.body.get('remoteip') !== '198.51.100.2') throw Error('Wrong trusted ingress IP')
        return Response.json({ success: true, hostname: 'client.fixture.invalid', action: 'register',
          challenge_ts: new Date().toISOString() })
      }
      if (/^https:\\/\\/api\\.pwnedpasswords\\.com\\/range\\/[A-F0-9]{5}$/.test(url)) return new Response('A'.repeat(35) + ':0')
      throw Error('Unexpected provider request')
    }
  `);
  await assert.rejects(start(t, { ...env, AUTH_CSRF_KEY: env.AUTH_ABUSE_KEY }), /invalid_configuration/);
  await assert.rejects(start(t, { ...env, AUTH_TRUSTED_PROXY_IPS: '0.0.0.0' }), /invalid_configuration/);
  await assert.rejects(start(t, { ...env, MAIL_PROVIDER: 'mock' }), /invalid_configuration/);
  await assert.rejects(start(t, { ...env, MONGODB_DATABASE: database + '_missing' }), /application_setup/);
  const core = await start(t, env, preload);
  assert.equal((await core.get('/api/v1/docs')).status, 404);
  assert.equal((await core.get('/api/v1/health/ready')).status, 200);

  assert.equal((await core.get('/api/v1/auth/me', { headers: { origin } })).status, 403);
  const forwarded = { 'x-forwarded-proto': 'https' };
  const password = 'A fixture-only long passphrase';
  const post = (route, body, headers = {}) => core.get('/api/v1/auth/' + route, { method: 'POST',
    headers: { 'content-type': 'application/json', origin, ...forwarded, ...headers }, body: JSON.stringify(body) });
  const registration = await post('register', { username: 'FixtureB1', email: 'fixture@example.invalid', password,
    captcha: 'synthetic-token', termsVersion: env.TERMS_VERSION, privacyVersion: env.PRIVACY_POLICY_VERSION },
  { 'x-forwarded-for': '192.0.2.1, 198.51.100.2' });
  assert.equal(registration.status, 202);
  assert.equal(await client.db(database).collection('mail_outbox').countDocuments(), 1);

  assert.notEqual((await post('login', { identifier: 'FixtureB1', password }, { origin: 'https://other.invalid' })).status, 200);
  const login = await post('login', { identifier: 'FixtureB1', password });
  assert.equal(login.status, 200);
  assert.equal(login.headers.get('access-control-allow-origin'), origin);
  const cookies = login.headers.getSetCookie();
  assert.equal(cookies.length, 2);
  for (const cookie of cookies) {
    assert.match(cookie, /; Secure/i);
    assert.match(cookie, /; HttpOnly/i);
    assert.match(cookie, /; SameSite=Strict/i);
  }
  const cookie = cookies.map(value => value.split(';')[0]).join('; ');
  const me = await core.get('/api/v1/auth/me', { headers: { origin, cookie, ...forwarded } });
  assert.equal(me.status, 200);
  assert.equal((await me.json()).gameplayAccess, true);
  assert.notEqual((await post('logout', {}, { cookie })).status, 200);
  assert.equal((await core.get('/api/v1/auth/me', { headers: { origin, cookie, ...forwarded } })).status, 200);
  assert.equal(await client.db(database).collection('characters').countDocuments(), 0);
  assert.doesNotMatch(core.output() + core.errors(), /synthetic-token|fixture-secret|fixture-captcha-key/);

  const db = client.db(database);
  const accounts = db.collection('accounts');
  await accounts.updateOne({ usernameKey: 'fixtureb1' }, { $set: { emailVerifiedAt: new Date() } });
  const now = Date.now();
  await accounts.insertMany([
    { _id: randomUUID(), usernameKey: 'deletedfixture', emailKey: 'deleted@example.invalid',
      status: 'deleted', deletionDeadline: new Date(now + 100_000), emailVerifiedAt: new Date(now) },
    { _id: randomUUID(), usernameKey: 'purgefixture', emailKey: 'purge@example.invalid',
      status: 'deleted', deletionDeadline: new Date(now - 1000), emailVerifiedAt: new Date(now) },
  ]);
  const accepted = await post('forgot-password', { email: 'fixture@example.invalid' });
  assert.equal(accepted.status, 202);
  const missing = await post('forgot-password', { email: 'missing@example.invalid' });
  assert.equal(missing.status, 202);
  assert.deepEqual(await accepted.json(), await missing.json());
  // Two requests of this client wait already, so a third one is dropped without a word. Another client has places of its own.
  const dropped = await post('request-reactivation', { identifier: 'dropped@example.invalid' });
  const recovery = await post('request-reactivation', { identifier: 'deleted@example.invalid' }, { 'x-forwarded-for': '198.51.100.3' });
  assert.deepEqual([dropped.status, recovery.status], [202, 202]);
  assert.deepEqual(await dropped.json(), await recovery.json());

  const requests = db.collection('recovery_requests');
  assert.equal(await requests.countDocuments({ kind: 'reset' }), 2);
  assert.equal(await requests.countDocuments({ kind: 'reactivation' }), 4);
  assert.equal(await db.collection('auth_tokens').countDocuments({ purpose: 'reset' }), 0);
  assert.doesNotMatch(JSON.stringify(await requests.find().toArray()), /@example|127\.0\.0\.1/);
  await core.crash();

  const workers = Array.from({ length: 2 }, () => {
    const child = spawn(process.execPath, ['dist/mail/main.js', 'worker'], {
      env: { ...env, NODE_ENV: 'test', MAIL_PROVIDER: 'mock' }, stdio: ['ignore', 'ignore', 'pipe'],
    });
    let logs = '';
    child.stderr.setEncoding('utf8').on('data', chunk => { logs += chunk; });
    const exited = once(child, 'close');
    t.after(async () => { if (child.exitCode === null && child.signalCode === null) child.kill(); await exited; });
    return { child, exited, logs: () => logs };
  });
  const outbox = db.collection('mail_outbox');
  for (let attempt = 0; attempt < 120; attempt++) {
    assert.ok(workers.every(worker => worker.child.exitCode === null));
    if (await outbox.countDocuments({ kind: { $in: ['reset', 'reactivation'] }, status: 'sent' }) === 2) break;
    await delay(50);
  }
  for (const worker of workers) {
    worker.child.kill('SIGTERM');
    assert.deepEqual(await worker.exited, [0, null]);
    assert.doesNotMatch(worker.logs(), /@example|fixture-secret|fixture-captcha-key/);
  }
  assert.equal(await requests.countDocuments(), 0);
  for (const kind of ['reset', 'reactivation']) {
    assert.equal(await outbox.countDocuments({ kind, status: 'sent', payload: { $exists: false } }), 1);
    assert.equal(await db.collection('auth_tokens').countDocuments({ purpose: kind }), 1);
  }
  assert.equal(await accounts.countDocuments({ usernameKey: 'purgefixture' }), 0);
  assert.equal(await db.collection('username_reservations').countDocuments({ _id: 'purgefixture' }), 1);
});
