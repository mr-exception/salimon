'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { ConfigError, loadConfig } = require('../dist/config');

const production = {
  NODE_ENV: 'production',
  API_PUBLIC_URL: 'https://api.example.invalid',
  CLIENT_PUBLIC_URL: 'https://client.example.invalid',
  CORS_ALLOWED_ORIGINS: 'https://client.example.invalid',
  MONGODB_URI: 'mongodb://test-user:placeholder@db.example.invalid/?replicaSet=fixture&tls=true',
  MONGODB_DATABASE: 'salimon_test',
};

test('local defaults bind to loopback with OpenAPI closed', () => {
  const config = loadConfig({});
  assert.equal(config.mode, 'development');
  assert.equal(config.host, '127.0.0.1');
  assert.equal(config.port, 3000);
  assert.equal(config.openApi, false);
  assert.deepEqual(config.corsOrigins, ['http://localhost:5173']);
  assert.equal(loadConfig({ NODE_ENV: 'test', OPENAPI_ENABLED: 'true' }).openApi, true);
});

test('valid production configuration accepts explicit HTTPS and authenticated TLS MongoDB', () => {
  const config = loadConfig(production);
  assert.equal(config.host, '0.0.0.0');
  assert.equal(config.openApi, false);
  assert.equal(config.mongodbDatabase, 'salimon_test');
});

test('production rejects missing or unsafe inputs and omits their values from validation errors', () => {
  for (const key of Object.keys(production).filter(key => key !== 'NODE_ENV')) {
    const values = { ...production };
    delete values[key];
    assert.throws(() => loadConfig(values), error => error instanceof ConfigError && error.variable === key);
  }
  for (const [key, value] of [
    ['NODE_ENV', 'staging'],
    ['PORT', '65536'],
    ['HOST', 'example.invalid'],
    ['API_PUBLIC_URL', 'http://api.example.invalid'],
    ['CLIENT_PUBLIC_URL', 'https://user:sentinel@client.example.invalid'],
    ['CORS_ALLOWED_ORIGINS', '*'],
    ['CORS_ALLOWED_ORIGINS', 'https://unrelated.example.invalid'],
    ['MONGODB_URI', 'sentinel'],
    ['MONGODB_URI', 'mongodb://db.example.invalid/?tls=true'],
    ['MONGODB_URI', production.MONGODB_URI.replace('tls=true', 'tls=false')],
    ['MONGODB_URI', production.MONGODB_URI + '&tlsAllowInvalidCertificates=true'],
    ['MONGODB_URI', production.MONGODB_URI + '&tlsAllowInvalidHostnames=true'],
    ['MONGODB_URI', production.MONGODB_URI + '&tlsInsecure=true'],
    ['MONGODB_DATABASE', 'admin'],
    ['OPENAPI_ENABLED', 'true'],
  ]) assert.throws(() => loadConfig({ ...production, [key]: value }), error =>
    error instanceof ConfigError && error.variable === key && !error.message.includes(value));
  assert.throws(() => loadConfig({ HOST: '0.0.0.0', OPENAPI_ENABLED: 'true' }), { variable: 'OPENAPI_ENABLED' });
});

test('production requires explicit private opt-in for authenticated MongoDB without TLS', () => {
  for (const uri of [
    'mongodb://test-user:placeholder@db.example.invalid/?replicaSet=fixture',
    'mongodb://test-user:placeholder@db.example.invalid/?replicaSet=fixture&tls=false',
  ]) {
    assert.throws(() => loadConfig({ ...production, MONGODB_URI: uri }), { variable: 'MONGODB_URI' });
    assert.throws(() => loadConfig({
      ...production, MONGODB_URI: uri, MONGODB_ALLOW_PRIVATE_NO_TLS: 'false',
    }), { variable: 'MONGODB_URI' });
    const config = loadConfig({ ...production, MONGODB_URI: uri, MONGODB_ALLOW_PRIVATE_NO_TLS: 'true' });
    assert.equal(config.mode, 'production');
    assert.equal(config.mongodbUri, uri);
  }
  assert.equal(loadConfig({ ...production, MONGODB_ALLOW_PRIVATE_NO_TLS: 'true' }).mongodbUri, production.MONGODB_URI);
  for (const flag of ['', 'TRUE', '1', ' true', 'false ']) {
    assert.throws(() => loadConfig({ ...production, MONGODB_ALLOW_PRIVATE_NO_TLS: flag }),
      { variable: 'MONGODB_ALLOW_PRIVATE_NO_TLS' });
  }
});

test('private opt-in still rejects missing credentials, invalid URIs and TLS verification bypass', () => {
  for (const uri of [
    'mongodb://db.example.invalid/?replicaSet=fixture&authSource=admin',
    'mongodb://test-user@db.example.invalid/?replicaSet=fixture',
    'not-a-mongo-uri',
    ...['tls=true', 'tls=false'].flatMap(tls =>
      ['tlsAllowInvalidCertificates', 'tlsAllowInvalidHostnames', 'tlsInsecure'].map(option =>
        `mongodb://test-user:placeholder@db.example.invalid/?replicaSet=fixture&${tls}&${option}=true`)),
  ]) {
    assert.throws(() => loadConfig({ ...production, MONGODB_URI: uri, MONGODB_ALLOW_PRIVATE_NO_TLS: 'true' }),
      error => error instanceof ConfigError && error.variable === 'MONGODB_URI' && !error.message.includes(uri));
  }
});
