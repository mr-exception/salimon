import { X509Certificate } from 'node:crypto'
import { MongoServerError } from 'mongodb'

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
])

type Detail = {
  code?: unknown
  name?: unknown
  cause?: unknown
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
    const { code, name, cause, path, reason } = value as Detail
    if (caFile && path === caFile) {
      if (code === 'ENOENT' || code === 'ENOTDIR') return 'tls_ca_file_missing'
      if (code === 'EACCES' || code === 'EPERM' || code === 'EISDIR') return 'tls_ca_file_unreadable'
    }
    const category = codes.get(code)
    if (category) hints.add(category)
    if (value instanceof MongoServerError) {
      if (code === 18) hints.add('database_authentication_failed')
      if (code === 13) hints.add('database_permission_denied')
    }
    if (name === 'MongoServerSelectionError') fallback.add('server_selection_failed')
    if (name === 'MongoNetworkError') fallback.add('network_error')
    if (name === 'MongoNetworkTimeoutError' || name === 'MongoOperationTimeoutError') fallback.add('timeout')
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
