import { isIP } from 'node:net'
import { ConfigError, type CoreConfig } from '../config'
import { accessTokens } from './access-token'
import { authLoadSettings, type AuthLoadLimits } from './load'
import { resolveMailRegion } from '../mail/region'

const policies = /^[A-Za-z0-9._-]{1,64}$/

/** Parse the explicit auth activation boundary without contacting the database or a provider. */
export function loadAuthRuntimeConfig(env: NodeJS.ProcessEnv, core: CoreConfig) {
  const enabled = env.AUTH_ENABLED ?? 'false'
  if (enabled === 'false') return null
  if (enabled !== 'true') throw new ConfigError('AUTH_ENABLED')
  for (const [variable, url] of [['API_PUBLIC_URL', core.apiPublicUrl], ['CLIENT_PUBLIC_URL', core.clientPublicUrl]] as const) {
    if (new URL(url).protocol !== 'https:') throw new ConfigError(variable)
  }
  if (core.openApi) throw new ConfigError('OPENAPI_ENABLED')
  if (core.corsOrigins.some(origin => new URL(origin).protocol !== 'https:')) throw new ConfigError('CORS_ALLOWED_ORIGINS')
  if (env.MAIL_PROVIDER !== 'ses') throw new ConfigError('MAIL_PROVIDER')
  try { resolveMailRegion(env.AWS_REGION) } catch { throw new ConfigError('AWS_REGION') }

  function required(variable: string) {
    const value = env[variable]
    if (!value || value.trim() !== value) throw new ConfigError(variable)
    return value
  }
  function pem(variable: string) {
    const value = env[variable]?.trim()
    if (!value) throw new ConfigError(variable)
    return value
  }

  const names = ['AUTH_ABUSE_KEY', 'AUTH_CSRF_KEY', 'AUTH_OIDC_FLOW_KEY', 'MAIL_PAYLOAD_KEY', 'MAIL_SUPPRESSION_KEY'] as const
  const encoded = names.map(variable => {
    const value = required(variable)
    if (!/^[A-Za-z0-9+/]{43}=$/.test(value) || Buffer.from(value, 'base64').toString('base64') !== value) {
      throw new ConfigError(variable)
    }
    return value
  })
  if (new Set(encoded).size !== encoded.length) throw new ConfigError('AUTH_KEYS')
  const secrets = Object.fromEntries(names.map((name, index) => [name, Buffer.from(encoded[index]!, 'base64')])) as
    Record<typeof names[number], Buffer>

  const activeKeyId = required('AUTH_JWT_KEY_ID')
  const privateKey = pem('AUTH_JWT_PRIVATE_KEY')
  let publicKeys: Map<string, string>
  try {
    // List entries preserve duplicate IDs so they can be detected before making the verification ring.
    const ring: unknown = JSON.parse(required('AUTH_JWT_PUBLIC_KEYS'))
    if (!Array.isArray(ring) || !ring.length || ring.length > 16 ||
        !ring.every(entry => Array.isArray(entry) && entry.length === 2 && entry.every(value => typeof value === 'string'))) {
      throw Error('Invalid verification ring')
    }
    publicKeys = new Map(ring as [string, string][])
    if (publicKeys.size !== ring.length) throw Error('Duplicate verification key')
  } catch { throw new ConfigError('AUTH_JWT_PUBLIC_KEYS') }

  const keyring = { issuer: core.apiPublicUrl, audience: core.clientPublicUrl, activeKeyId, privateKey, publicKeys }
  try { accessTokens(keyring) } catch { throw new ConfigError('AUTH_JWT_KEYRING') }

  const googleClientId = required('GOOGLE_CLIENT_ID')
  const googleClientSecret = required('GOOGLE_CLIENT_SECRET')
  const callbackUrl = required('GOOGLE_REDIRECT_URI')
  if (callbackUrl !== core.apiPublicUrl + '/api/v1/auth/google/callback') throw new ConfigError('GOOGLE_REDIRECT_URI')
  const turnstileSecret = required('TURNSTILE_SECRET_KEY')
  const termsVersion = required('TERMS_VERSION')
  const privacyVersion = required('PRIVACY_POLICY_VERSION')
  if (!policies.test(termsVersion)) throw new ConfigError('TERMS_VERSION')
  if (!policies.test(privacyVersion)) throw new ConfigError('PRIVACY_POLICY_VERSION')

  const proxyValue = env.AUTH_TRUSTED_PROXY_IPS
  const trustedProxyIps = proxyValue === undefined ? [] : proxyValue.split(',')
  if (trustedProxyIps.some(ip => !isIP(ip) || ip.includes('%') || ip === '0.0.0.0' || ip === '::') ||
      new Set(trustedProxyIps).size !== trustedProxyIps.length || (core.host !== '127.0.0.1' && !trustedProxyIps.length)) {
    throw new ConfigError('AUTH_TRUSTED_PROXY_IPS')
  }

  const load = Object.fromEntries(Object.entries(authLoadSettings).map(([name, [variable, fallback, most]]) => {
    // A deployment template can supply an empty value for a variable that is not set.
    const value = env[variable] || String(fallback)
    if (!/^[1-9]\d{0,8}$/.test(value) || Number(value) > most) throw new ConfigError(variable)
    return [name, Number(value)]
  })) as AuthLoadLimits
  if (load.concurrentRequestsPerClient > load.concurrentRequests) throw new ConfigError('AUTH_CONCURRENT_REQUESTS_PER_CLIENT')

  return { load, keyring, secrets, googleClientId, googleClientSecret, callbackUrl, turnstileSecret, termsVersion, privacyVersion,
    turnstileHostname: new URL(core.clientPublicUrl).hostname, trustedProxyIps }
}
