import { ConfigError, type CoreConfig } from '../config'

export interface AdminConfig {
  /** The one origin of the Backoffice. */
  readonly origin: string
  readonly abuseKey: Buffer
  readonly csrfKey: Buffer
  readonly mfaKey: Buffer
  /** Whether the commands of phase 2 exist at all. */
  readonly commands: boolean
}

const keyNames = ['ADMIN_ABUSE_KEY', 'ADMIN_CSRF_KEY', 'ADMIN_MFA_KEY'] as const
/** Keys of other owners. An admin key that repeats one of them would let one leak open both sides. */
const otherKeys = ['AUTH_ABUSE_KEY', 'AUTH_CSRF_KEY', 'AUTH_OIDC_FLOW_KEY', 'MAIL_PAYLOAD_KEY', 'MAIL_SUPPRESSION_KEY', 'GAMEPLAY_TRANSFER_KEY'] as const

function secret(env: NodeJS.ProcessEnv, variable: string) {
  const value = env[variable] ?? ''
  if (!/^[A-Za-z0-9+/]{43}=$/.test(value) || Buffer.from(value, 'base64').toString('base64') !== value) throw new ConfigError(variable)
  return value
}

/** Administration is off without `ADMIN_ENABLED=true`. When it is on, everything it needs has to be there. */
export function loadAdminConfig(env: NodeJS.ProcessEnv, core: CoreConfig): AdminConfig | null {
  const enabled = env.ADMIN_ENABLED || 'false'
  if (enabled === 'false') return null
  // Player accounts bring the trusted proxy and HTTPS that staff rely on, too.
  if (enabled !== 'true' || env.AUTH_ENABLED !== 'true') throw new ConfigError('ADMIN_ENABLED')
  const origin = env.ADMIN_ORIGIN ?? ''
  let url: URL
  try { url = new URL(origin) } catch { throw new ConfigError('ADMIN_ORIGIN') }
  // A player's origin may also open gameplay connections, so the two must stay apart.
  if (url.origin !== origin || url.protocol !== 'https:' || core.corsOrigins.includes(origin) || origin === core.apiPublicUrl) throw new ConfigError('ADMIN_ORIGIN')
  const commands = env.ADMIN_COMMANDS_ENABLED || 'false'
  if (commands !== 'true' && commands !== 'false') throw new ConfigError('ADMIN_COMMANDS_ENABLED')
  const values = keyNames.map(name => secret(env, name))
  if (new Set(values).size !== values.length || otherKeys.some(name => env[name] && values.includes(env[name]))) throw new ConfigError('ADMIN_KEYS')
  const [abuseKey, csrfKey, mfaKey] = values.map(value => Buffer.from(value, 'base64')) as [Buffer, Buffer, Buffer]
  return { origin, abuseKey, csrfKey, mfaKey, commands: commands === 'true' }
}
