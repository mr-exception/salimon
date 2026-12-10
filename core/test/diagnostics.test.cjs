'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { MongoServerError } = require('mongodb');
const { databaseErrorCategory, errorCategory, readinessCategory } = require('../dist/diagnostics');

test('nested MongoDB selection errors use bounded safe evidence', () => {
  const selection = { name: 'MongoServerSelectionError', reason: { type: 'ReplicaSetNoPrimary', servers: new Map() } };
  const wrapper = { name: 'MongoOperationTimeoutError', cause: selection };
  assert.equal(errorCategory(wrapper), 'server_selection_failed');
  selection.reason.servers.set('sentinel-host', { type: 'RSSecondary' });
  assert.equal(errorCategory(wrapper), 'no_writable_primary');
  const nested = { code: 'ERR_TLS_CERT_ALTNAME_INVALID', message: 'sentinel-password', cause: wrapper };
  selection.reason.servers.get('sentinel-host').error = nested;
  assert.equal(errorCategory(wrapper), 'tls_hostname_mismatch');
  nested.code = 'ENOTFOUND';
  assert.equal(errorCategory(wrapper), 'dns_lookup_failed');
  assert.equal(errorCategory(new MongoServerError({ code: 18, message: 'sentinel-user' })), 'database_authentication_failed');
  assert.equal(errorCategory({ code: 'sentinel', message: 'wrong certificate' }), 'unexpected_error');
});

test('CA and hello diagnostics keep private inputs out of categories', () => {
  assert.equal(databaseErrorCategory({ code: 'EACCES', path: 'sentinel-path' }, 'sentinel-path'), 'tls_ca_file_unreadable');
  assert.equal(databaseErrorCategory({ code: 'CERT_HAS_EXPIRED' }), 'tls_certificate_expired');
  assert.equal(databaseErrorCategory({ code: 'SELF_SIGNED_CERT_IN_CHAIN' }, 'sentinel-path',
    Buffer.from('malformed material')), 'tls_ca_file_invalid');
  assert.equal(readinessCategory({ ok: 1, isWritablePrimary: true }), 'database_not_replica_set');
  assert.equal(readinessCategory({ ok: 1, isWritablePrimary: false, setName: 'sentinel-name' }), 'no_writable_primary');
  assert.equal(readinessCategory({ ok: 1, isWritablePrimary: true, setName: 'fixture' }), undefined);
});
