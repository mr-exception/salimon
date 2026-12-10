'use strict';

const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { createServer } = require('node:net');
const { test } = require('node:test');

async function availablePort() {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}

async function start(t, env = {}) {
  const port = await availablePort();
  const child = spawn(process.execPath, ['dist/main.js'], {
    env: { NODE_ENV: 'test', PORT: String(port), ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = once(child, 'exit');
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
  });
  let output = '';
  await Promise.race([
    new Promise(resolve => child.stdout.on('data', chunk => {
      output += chunk;
      if (output.includes('core.listening')) resolve();
    })),
    exited.then(() => { throw new Error('Core exited before listening'); }),
  ]);
  return {
    get: (path, options) => fetch(`http://127.0.0.1:${port}${path}`, { signal: AbortSignal.timeout(4000), ...options }),
    output: () => output,
  };
}

test('production entry point fails closed without revealing credentials in an unsafe URI', () => {
  const result = spawnSync(process.execPath, ['dist/main.js'], {
    env: {
      NODE_ENV: 'production',
      API_PUBLIC_URL: 'https://api.example.invalid',
      CLIENT_PUBLIC_URL: 'https://client.example.invalid',
      CORS_ALLOWED_ORIGINS: 'https://client.example.invalid',
      MONGODB_URI: 'mongodb://user:private-sentinel@localhost/?tls=true&tlsInsecure=true',
      MONGODB_DATABASE: 'salimon_test',
    },
    encoding: 'utf8', timeout: 5000,
  });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.deepEqual(JSON.parse(result.stderr), {
    level: 'error', event: 'core.invalid_configuration', variable: 'MONGODB_URI',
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
  assert.deepEqual(Object.keys(JSON.parse(core.output())).sort(), ['event', 'level', 'port']);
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

test('valid production startup serves no Swagger UI, JSON, or YAML', { timeout: 10000 }, async t => {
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
});

test('authenticated MongoDB without TLS preserves production startup and unavailable database health', { timeout: 10000 }, async t => {
  const port = await availablePort();
  const core = await start(t, {
    NODE_ENV: 'production', HOST: '127.0.0.1',
    API_PUBLIC_URL: 'https://api.example.invalid',
    CLIENT_PUBLIC_URL: 'https://client.example.invalid',
    CORS_ALLOWED_ORIGINS: 'https://client.example.invalid',
    MONGODB_URI: `mongodb://fixture-user:placeholder@127.0.0.1:${port}/?replicaSet=fixture&tls=false`,
    MONGODB_DATABASE: 'salimon_test',
  });
  assert.equal((await core.get('/api/v1/health/live')).status, 200);
  const readiness = await core.get('/api/v1/health/ready');
  assert.equal(readiness.status, 503);
  assert.deepEqual(await readiness.json(), { status: 'not_ready', database: 'unavailable' });
  assert.equal((await core.get('/api/v1/docs-json')).status, 404);
  for (const route of ['register', 'login', 'google']) {
    assert.equal((await core.get('/api/v1/auth/' + route, { method: 'POST' })).status, 404);
  }
});
