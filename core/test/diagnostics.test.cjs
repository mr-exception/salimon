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

test('AWS answers, missing credentials and server codes get their own category', () => {
  const answer = (name, httpStatusCode) => Object.assign(Error('sentinel 123456789012'), { name, $metadata: { httpStatusCode } });
  for (const [error, category] of [
    [Object.assign(Error('sentinel'), { name: 'CredentialsProviderError' }), 'aws_credentials_missing'],
    [answer('AccessDeniedException', 403), 'aws_access_denied'],
    [answer('SomethingNew', 403), 'aws_access_denied'],
    [answer('UnrecognizedClientException', 403), 'aws_credentials_rejected'],
    [answer('ExpiredTokenException', 403), 'aws_credentials_expired'],
    [answer('TooManyRequestsException', 429), 'aws_throttled'],
    [answer('AWS.SimpleQueueService.NonExistentQueue', 400), 'aws_resource_missing'],
    [answer('QueueDoesNotExist', 400), 'aws_resource_missing'],
    [answer('MailFromDomainNotVerifiedException', 400), 'mail_sender_unverified'],
    [answer('SendingPausedException', 400), 'mail_sending_disabled'],
    [answer('InternalFailure', 500), 'aws_service_unavailable'],
    [answer('SomethingNew', 400), 'aws_request_refused'],
    // Other libraries may use the same names.
    [Object.assign(Error('sentinel'), { name: 'BadRequestException' }), 'unexpected_error'],
    [Error('wrapped', { cause: answer('MessageRejected', 400) }), 'mail_rejected'],
    [new DOMException('sentinel', 'TimeoutError'), 'timeout'],
    [new MongoServerError({ code: 26, message: 'sentinel' }), 'database_schema_outdated'],
    [new MongoServerError({ code: 10107, message: 'sentinel' }), 'no_writable_primary'],
    [new MongoServerError({ code: 11602, message: 'sentinel' }), 'no_writable_primary'],
    [new MongoServerError({ code: 86, message: 'sentinel' }), 'database_index_conflict'],
    [Object.assign(Error('x'), { code: 'SCHEMA_OUTDATED' }), 'database_schema_outdated'],
  ]) assert.equal(errorCategory(error), category, error.name);
});
