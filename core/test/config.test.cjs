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

test('the health summary has a default interval, can be turned off and stays within bounds', () => {
  const seconds = value => loadConfig({ HEALTH_LOG_SECONDS: value }).healthLogSeconds;
  assert.deepEqual([undefined, '', '0', '5', '3600'].map(seconds), [60, 60, 0, 5, 3600]);
  for (const value of ['1', '4', '3601', '-60', '60.5', '1e3', ' 60', 'off']) assert.throws(() => seconds(value), { variable: 'HEALTH_LOG_SECONDS' });
});

test('Core adds indexes at its start only after an exact opt-in', () => {
  const enabled = value => loadConfig({ AUTO_MIGRATE_INDEXES: value }).autoMigrateIndexes;
  assert.deepEqual([undefined, 'false', 'true'].map(enabled), [false, false, true]);
  for (const value of ['', 'TRUE', 'yes', '1', ' true']) assert.throws(() => enabled(value), { variable: 'AUTO_MIGRATE_INDEXES' });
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


test('auth activation rejects an unsupported AWS mail region without disclosing its value', () => {
  const { loadAuthRuntimeConfig } = require('../dist/auth/runtime-config');
  const config = loadConfig(production);
  assert.equal(loadAuthRuntimeConfig({ AUTH_ENABLED: 'false', AWS_REGION: 'invalid' }, config), null);
  assert.throws(() => loadAuthRuntimeConfig({ AUTH_ENABLED: 'true', MAIL_PROVIDER: 'ses', AWS_REGION: 'sentinel' }, config),
    error => error instanceof ConfigError && error.variable === 'AWS_REGION' && !error.message.includes('sentinel'));
});
