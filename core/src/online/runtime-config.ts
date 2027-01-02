import { MongoClient } from 'mongodb'
import { ConfigError, type CoreConfig } from '../config'
import { admissionDefaults, gatewayLimits, type GameplayTransport } from '../gameplay-network/gateway'
import type { ChronyOptions } from '../simulation/chrony-clock'
import { openChronyCheckpointedSimulation, type CoreSimulation, type SimulationLimits } from '../simulation/runtime'
import type { worldEpochAfterTicks } from '../world/epoch'
import { poolSettings, type PoolSettings } from '../universe/pool'
import { startPreparer } from '../universe/preparer-thread'
import { databaseWorlds } from '../world/planet-migration'
import { databaseDocuments } from '../world/stored-worlds'
import { openOnlineGameplay } from './gameplay'

interface GameplaySettings {
  /** Fixed TT origin of this universe. It is pinned to the database on first activation. */
  readonly epoch: ReturnType<typeof worldEpochAfterTicks>
  readonly simulation: SimulationLimits
  readonly transport: GameplayTransport['limits']
  readonly visibility: { readonly distanceM: number }
  readonly chrony: ChronyOptions
  /** Planets on which new runs can begin. Without it that is only the first one of the database. */
  readonly startingRegions?: readonly string[]
  /** Starts that Core keeps ready. Planets are prepared ahead only if this asks for some. */
  readonly starterPool?: Partial<PoolSettings>
  readonly clock: { readonly maxSampleAgeMs: number; readonly maxUncertaintyMs: number; readonly maxClockDisagreementMs: number }
}

const shape: Readonly<Record<Exclude<keyof GameplaySettings, 'startingRegions' | 'starterPool'>, readonly string[]>> = {
  epoch: ['day', 'nanos', 'scale'],
  simulation: ['pulseMs', 'leaseMs', 'heartbeatMs', 'ioTimeoutMs', 'clockGapMs', 'regions', 'catchUpSteps', 'tickDebt',
    'queuedCommands', 'pendingEffects', 'snapshotEveryTicks'],
  transport: ['connections', 'handshakeMs', 'revalidateMs', 'ownerRequestMs', 'inboundBytes', 'queuedCommands',
    'commandsPerSecond', 'outboundBytes'],
  visibility: ['distanceM'],
  chrony: ['chronycPath', 'monitorPort', 'leapSecondsPath', 'pollMs', 'commandTimeoutMs', 'maxReferenceAgeMs'],
  clock: ['maxSampleAgeMs', 'maxUncertaintyMs', 'maxClockDisagreementMs'],
}
/** Settings that arrived later. A deployment from before them keeps working with their defaults. */
const optional: Partial<Record<keyof typeof shape, readonly string[]>> = { transport: Object.keys(admissionDefaults) }
/** Bounds of the pool. More at the same time would only take turns on one thread. */
const poolBounds: Record<keyof PoolSettings, readonly [number, number]> = { open: [1, 100], prepared: [0, 50], concurrent: [1, 10] }
const isPool = (value: unknown): value is Partial<PoolSettings> => typeof value === 'object' && value !== null && !Array.isArray(value) && Object.entries(value).every(([name, count]) => {
  const [least, most] = Object.hasOwn(poolBounds, name) ? poolBounds[name as keyof PoolSettings] : [1, 0]
  return Number.isSafeInteger(count) && count >= least && count <= most
})
const strings = new Set(['scale', 'chronycPath', 'leapSecondsPath'])
const hasExactly = (value: unknown, names: readonly string[]): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) &&
  Object.keys(value).sort().join() === [...names].sort().join()

/** Parse the explicit gameplay activation boundary. Every operational limit is supplied by the deployment. */
export function loadGameplayRuntimeConfig(env: NodeJS.ProcessEnv) {
  const enabled = env.GAMEPLAY_ENABLED ?? 'false'
  if (enabled === 'false') return null
  if (enabled !== 'true') throw new ConfigError('GAMEPLAY_ENABLED')
  if (env.AUTH_ENABLED !== 'true') throw new ConfigError('AUTH_ENABLED')
  const secret = env.GAMEPLAY_TRANSFER_KEY ?? ''
  if (!/^[A-Za-z0-9+/]{43}=$/.test(secret) || Buffer.from(secret, 'base64').toString('base64') !== secret) {
    throw new ConfigError('GAMEPLAY_TRANSFER_KEY')
  }
  let settings: unknown, startingRegions: unknown, starterPool: unknown
  try { ({ startingRegions, starterPool, ...settings } = JSON.parse(env.GAMEPLAY_SETTINGS ?? '')) } catch { throw new ConfigError('GAMEPLAY_SETTINGS') }
  if (startingRegions !== undefined && !(Array.isArray(startingRegions) && startingRegions.length && startingRegions.every(id => typeof id === 'string') &&
      new Set(startingRegions).size === startingRegions.length)) throw new ConfigError('GAMEPLAY_SETTINGS.startingRegions')
  if (starterPool !== undefined && !isPool(starterPool)) throw new ConfigError('GAMEPLAY_SETTINGS.starterPool')
  if (!hasExactly(settings, Object.keys(shape)) || !Object.entries(shape).every(([section, names]) => {
    const value = (settings as Record<string, unknown>)[section]
    const present = (optional[section as keyof typeof shape] ?? []).filter(name =>
      typeof value === 'object' && value !== null && Object.hasOwn(value, name))
    return hasExactly(value, [...names, ...present]) && [...names, ...present].every(name => strings.has(name) ? typeof value[name] === 'string'
      : Number.isSafeInteger(value[name]) && (value[name] as number) >= 0)
  }) || !gatewayLimits((settings as unknown as GameplaySettings).transport)) throw new ConfigError('GAMEPLAY_SETTINGS')
  return { transferKey: Buffer.from(secret, 'base64'), settings: { ...settings as unknown as GameplaySettings, ...(startingRegions !== undefined && { startingRegions }), ...(starterPool !== undefined && { starterPool }) } }
}

/** Open the Chrony-qualified live world. Lifecycle and account migrations must already be applied. */
export async function openConfiguredGameplay(config: CoreConfig, env: NodeJS.ProcessEnv) {
  const loaded = loadGameplayRuntimeConfig(env)
  if (!loaded) return null
  const { transferKey, settings: { epoch, simulation: limits, transport, visibility, chrony, clock, startingRegions, starterPool } } = loaded, pool = { ...poolSettings, ...starterPool }
  const nanos = (milliseconds: number) => BigInt(milliseconds) * 1_000_000n
  const client = new MongoClient(config.mongodbUri, { serverSelectionTimeoutMS: limits.ioTimeoutMs })
  try {
    const db = client.db(config.mongodbDatabase)
    const registry = await databaseWorlds(db)
    if (registry.bundles.length > limits.regions) throw new ConfigError('GAMEPLAY_SETTINGS.simulation.regions')
    if (startingRegions?.some(id => !registry.bundles.some(({ regionId }) => regionId === id))) throw new ConfigError('GAMEPLAY_SETTINGS.startingRegions')
    const online = await openOnlineGameplay(db, { transferKey, limits: transport, visibility, worlds: { registry, root: databaseDocuments(db) }, readyStarts: pool.open, ...(startingRegions && { startingRegions }) }, (regions, universe) =>
      openChronyCheckpointedSimulation(db, universe, epoch, limits, regions, chrony, {
        maxSampleAgeNs: nanos(clock.maxSampleAgeMs), maxUncertaintyNs: nanos(clock.maxUncertaintyMs),
        maxClockDisagreementNs: nanos(clock.maxClockDisagreementMs) }))
    const preparer = pool.prepared ? startPreparer({ uri: config.mongodbUri, database: config.mongodbDatabase, settings: pool }) : undefined
    const simulation: CoreSimulation = {
      ready: online.simulation.ready,
      start: online.simulation.start,
      metrics: online.simulation.metrics,
      observe: online.simulation.observe,
      starts: online.simulation.starts,
      startingRegions: startingRegions ?? [registry.bundles[0]!.regionId],
      async close() {
        try { await Promise.all([online.simulation.close(), preparer?.close()]) } finally { await client.close() }
      },
    }
    return { simulation, transport: online.transport }
  } catch (error) {
    await client.close().catch(() => undefined)
    throw error
  }
}
