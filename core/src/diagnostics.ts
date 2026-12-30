import { X509Certificate } from 'node:crypto'

const codes = new Map<unknown, string>([
  ['EADDRINUSE', 'bind_address_in_use'],
  ['EADDRNOTAVAIL', 'bind_address_unavailable'],
  ['EACCES', 'permission_denied'],
  ['EPERM', 'permission_denied'],
  ['ENOTFOUND', 'dns_lookup_failed'],
  ['EAI_AGAIN', 'dns_lookup_failed'],
  ['ECONNREFUSED', 'connection_refused'],
  ['ECONNRESET', 'connection_reset'],
  ['EHOSTUNREACH', 'network_unreachable'],
  ['ENETUNREACH', 'network_unreachable'],
  ['ETIMEDOUT', 'timeout'],
  ['ERR_TLS_CERT_ALTNAME_INVALID', 'tls_hostname_mismatch'],
  ['CERT_HAS_EXPIRED', 'tls_certificate_expired'],
  ['CERT_NOT_YET_VALID', 'tls_certificate_not_yet_valid'],
  ['DEPTH_ZERO_SELF_SIGNED_CERT', 'tls_untrusted_chain'],
  ['SELF_SIGNED_CERT_IN_CHAIN', 'tls_untrusted_chain'],
  ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'tls_untrusted_chain'],
  ['UNABLE_TO_GET_ISSUER_CERT', 'tls_untrusted_chain'],
  ['UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'tls_untrusted_chain'],
  ['ERR_SSL_WRONG_VERSION_NUMBER', 'tls_handshake_failed'],
  ['ERR_SSL_SSLV3_ALERT_HANDSHAKE_FAILURE', 'tls_handshake_failed'],
  ['ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION', 'tls_handshake_failed'],
  ['ERR_SSL_CERTIFICATE_VERIFY_FAILED', 'tls_certificate_verification_failed'],
  ['ERR_OSSL_PEM_NO_START_LINE', 'tls_material_invalid'],
  ['ERR_OSSL_PEM_BAD_BASE64_DECODE', 'tls_material_invalid'],
  ['ERR_OSSL_ASN1_WRONG_TAG', 'tls_material_invalid'],
  ['RECOVERY_BOUND', 'downtime_exceeds_recovery_bound'],
  ['SCHEMA_OUTDATED', 'database_schema_outdated'],
  ['NOT_REPLICA_SET', 'database_not_replica_set'],
  ['NO_WRITABLE_PRIMARY', 'no_writable_primary'],
])

/** Codes of the MongoDB server. */
const serverCodes = new Map<unknown, string>([
  [13, 'database_permission_denied'],
  [18, 'database_authentication_failed'],
  // A collection that no migration has made yet.
  [26, 'database_schema_outdated'],
  [50, 'timeout'],
  // An index of the same name or fields exists with another definition.
  [85, 'database_index_conflict'],
  [86, 'database_index_conflict'],
  [91, 'no_writable_primary'],
  [189, 'no_writable_primary'],
  [10107, 'no_writable_primary'],
  [11000, 'duplicate_key'],
  [11600, 'no_writable_primary'],
  [11602, 'no_writable_primary'],
])

/** Names of AWS errors, with the exception suffix and the namespace of the older protocol removed. */
const awsNames = new Map<string, string>([
  ['CredentialsProviderError', 'aws_credentials_missing'],
  ['AccessDenied', 'aws_access_denied'],
  ['NotAuthorized', 'aws_access_denied'],
  ['UnrecognizedClient', 'aws_credentials_rejected'],
  ['InvalidClientTokenId', 'aws_credentials_rejected'],
  ['InvalidAccessKeyId', 'aws_credentials_rejected'],
  ['SignatureDoesNotMatch', 'aws_credentials_rejected'],
  ['InvalidSignature', 'aws_credentials_rejected'],
  ['MissingAuthenticationToken', 'aws_credentials_rejected'],
  ['ExpiredToken', 'aws_credentials_expired'],
  ['RequestExpired', 'aws_credentials_expired'],
  ['Throttling', 'aws_throttled'],
  ['ThrottledClient', 'aws_throttled'],
  ['TooManyRequests', 'aws_throttled'],
  ['RequestThrottled', 'aws_throttled'],
  ['LimitExceeded', 'aws_throttled'],
  ['QueueDoesNotExist', 'aws_resource_missing'],
  ['NonExistentQueue', 'aws_resource_missing'],
  ['NotFound', 'aws_resource_missing'],
  ['MailFromDomainNotVerified', 'mail_sender_unverified'],
  ['AccountSuspended', 'mail_sending_disabled'],
  ['SendingPaused', 'mail_sending_disabled'],
  ['MessageRejected', 'mail_rejected'],
  ['BadRequest', 'mail_rejected'],
])

/** AWS sets `$metadata` on every answer of a service. Without an answer only the credential chain is told apart. */
function awsCategory(name: unknown, metadata: { httpStatusCode?: unknown } | undefined) {
  const short = typeof name === 'string' ? name.replace(/^.*\./, '').replace(/Exception$/, '') : ''
  const known = short === 'CredentialsProviderError' || metadata ? awsNames.get(short) : undefined
  const status = metadata?.httpStatusCode
  if (known || typeof status !== 'number') return known
  return status === 403 ? 'aws_access_denied' : status === 429 ? 'aws_throttled' : status >= 500 ? 'aws_service_unavailable' : 'aws_request_refused'
}

type Detail = {
  code?: unknown
  name?: unknown
  cause?: unknown
  $metadata?: { httpStatusCode?: unknown }
  path?: unknown
  reason?: { type?: unknown, servers?: Map<unknown, { type?: unknown, error?: unknown }> }
}

export function errorCategory(error: unknown, caFile?: string): string {
  const pending = [error]
  const seen = new Set<object>()
  const hints = new Set<string>()
  const fallback = new Set<string>()
  for (let index = 0; index < pending.length && index < 32; index++) {
    const value = pending[index]
    if (typeof value !== 'object' || value === null || seen.has(value)) continue
    seen.add(value)
    const { code, name, cause, path, reason, $metadata } = value as Detail
    if (caFile && path === caFile) {
      if (code === 'ENOENT' || code === 'ENOTDIR') return 'tls_ca_file_missing'
      if (code === 'EACCES' || code === 'EPERM' || code === 'EISDIR') return 'tls_ca_file_unreadable'
    }
    const category = codes.get(code)
    if (category) hints.add(category)
    // Mongoose brings its own copy of the driver, so its errors are of another class with the same name.
    if (typeof name === 'string' && name.startsWith('Mongo')) {
      const refused = serverCodes.get(code)
      if (refused) hints.add(refused)
    }
    const aws = awsCategory(name, $metadata)
    if (aws) hints.add(aws)
    if (name === 'MongoServerSelectionError' || name === 'MongooseServerSelectionError') fallback.add('server_selection_failed')
    if (name === 'MongoNetworkError') fallback.add('network_error')
    if (name === 'MongoNetworkTimeoutError' || name === 'MongoOperationTimeoutError' ||
        // The deadline of a request, as `fetch` and the AWS client name it.
        name === 'TimeoutError' || name === 'AbortError') fallback.add('timeout')
    if (cause) pending.push(cause)
    if (reason?.servers instanceof Map) {
      let count = 0
      for (const server of reason.servers.values()) {
        if (++count > 16) break
        if (server.error) pending.push(server.error)
        if (server.type === 'Standalone') hints.add('database_not_replica_set')
        if (reason.type === 'ReplicaSetNoPrimary' && server.type === 'RSSecondary') {
          fallback.add('no_writable_primary')
        }
      }
    }
  }
  if (hints.size === 1) return [...hints][0]!
  if (hints.size > 1) return 'multiple_failure_signals'
  return ['no_writable_primary', 'server_selection_failed', 'timeout', 'network_error']
    .find(category => fallback.has(category)) ?? 'unexpected_error'
}

export function readinessCategory(reply: Record<string, unknown>): string | undefined {
  if (reply.ok !== 1) return 'database_hello_failed'
  if (typeof reply.setName !== 'string' || !reply.setName) return 'database_not_replica_set'
  if (reply.isWritablePrimary !== true) return 'no_writable_primary'
  return undefined
}

export function databaseErrorCategory(error: unknown, caFile?: string, ca?: unknown): string {
  const category = errorCategory(error, caFile)
  // OpenSSL can ignore invalid CA contents and report a trust-chain failure later.
  // Inspect only material already loaded by the driver, and only on that failure.
  if (category !== 'tls_untrusted_chain' || !caFile || !Buffer.isBuffer(ca) || ca.length > 1_048_576) {
    return category
  }
  const certificates = ca.toString().match(/-----BEGIN (?:TRUSTED )?CERTIFICATE-----[\s\S]*?-----END (?:TRUSTED )?CERTIFICATE-----/g)
  if ((certificates ?? [ca]).some(value => {
    try {
      new X509Certificate(value)
      return true
    } catch {
      return false
    }
  })) return category
  return 'tls_ca_file_invalid'
}
