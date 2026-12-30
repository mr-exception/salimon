import { MongoClient } from 'mongodb'

export interface CoreConfig {
  readonly mode: 'development' | 'test' | 'production'
  readonly host: '127.0.0.1' | '0.0.0.0'
  readonly port: number
  readonly apiPublicUrl: string
  readonly clientPublicUrl: string
  readonly corsOrigins: string[]
  readonly mongodbUri: string
  readonly mongodbDatabase: string
  readonly openApi: boolean
  /** How often Core logs `core.health`. 0 turns it off. */
  readonly healthLogSeconds: number
  /** Whether the entry point adds missing indexes before it starts anything else. */
  readonly autoMigrateIndexes: boolean
}

export class ConfigError extends Error {
  constructor(readonly variable: string) {
    super('Invalid Core configuration')
  }
}

function origin(value: string, variable: string, production: boolean) {
  let url: URL
  try { url = new URL(value) } catch { throw new ConfigError(variable) }
  if (value !== url.origin && value !== url.origin + '/') throw new ConfigError(variable)
  if (url.protocol !== 'https:' && (production || url.protocol !== 'http:')) throw new ConfigError(variable)
  return url.origin
}

export function loadConfig(env: NodeJS.ProcessEnv): CoreConfig {
  const mode = env.NODE_ENV ?? 'development'
  if (mode !== 'development' && mode !== 'test' && mode !== 'production') throw new ConfigError('NODE_ENV')
  const production = mode === 'production'
  function read(variable: string, localDefault: string): string {
    const value = env[variable] ?? (production ? undefined : localDefault)
    if (!value || value.trim() !== value) throw new ConfigError(variable)
    return value
  }

  const host = env.HOST ?? (production ? '0.0.0.0' : '127.0.0.1')
  if (host !== '127.0.0.1' && host !== '0.0.0.0') throw new ConfigError('HOST')
  const portText = env.PORT ?? '3000'
  const port = Number(portText)
  if (!/^\d{1,5}$/.test(portText) || port < 1 || port > 65535) throw new ConfigError('PORT')
  const apiPublicUrl = origin(read('API_PUBLIC_URL', `http://localhost:${port}`), 'API_PUBLIC_URL', production)
  const clientPublicUrl = origin(read('CLIENT_PUBLIC_URL', 'http://localhost:5173'), 'CLIENT_PUBLIC_URL', production)
  const corsOrigins = [...new Set(read('CORS_ALLOWED_ORIGINS', clientPublicUrl).split(',').map(value =>
    origin(value.trim(), 'CORS_ALLOWED_ORIGINS', production)))]
  if (!corsOrigins.includes(clientPublicUrl)) throw new ConfigError('CORS_ALLOWED_ORIGINS')

  const mongodbUri = read('MONGODB_URI', 'mongodb://127.0.0.1:27017/?replicaSet=rs0&directConnection=true')
  try {
    // Parsing constructs a client without opening a connection.
    const { options } = new MongoClient(mongodbUri)
    if (production && (!options.credentials || !options.tls || options.rejectUnauthorized === false || options.checkServerIdentity)) {
      throw new ConfigError('MONGODB_URI')
    }
  } catch { throw new ConfigError('MONGODB_URI') }
  const mongodbDatabase = read('MONGODB_DATABASE', 'salimon_local')
  if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,62}$/.test(mongodbDatabase) || ['admin', 'config', 'local'].includes(mongodbDatabase)) {
    throw new ConfigError('MONGODB_DATABASE')
  }

  const docs = env.OPENAPI_ENABLED ?? 'false'
  if (docs !== 'true' && docs !== 'false' || docs === 'true' && (production || host !== '127.0.0.1')) {
    throw new ConfigError('OPENAPI_ENABLED')
  }
  const healthLogText = env.HEALTH_LOG_SECONDS || '60'
  const healthLogSeconds = Number(healthLogText)
  if (!/^\d{1,4}$/.test(healthLogText) || healthLogSeconds && (healthLogSeconds < 5 || healthLogSeconds > 3600)) throw new ConfigError('HEALTH_LOG_SECONDS')
  const autoMigrateIndexes = env.AUTO_MIGRATE_INDEXES ?? 'false'
  if (autoMigrateIndexes !== 'true' && autoMigrateIndexes !== 'false') throw new ConfigError('AUTO_MIGRATE_INDEXES')
  return { mode, host, port, apiPublicUrl, clientPublicUrl, corsOrigins, mongodbUri, mongodbDatabase, openApi: docs === 'true', healthLogSeconds,
    autoMigrateIndexes: autoMigrateIndexes === 'true' }
}
