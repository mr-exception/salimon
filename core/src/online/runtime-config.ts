import { MongoClient } from 'mongodb'
import { ConfigError, type CoreConfig } from '../config'
import { admissionDefaults, gatewayLimits, type GameplayTransport } from '../gameplay-network/gateway'
import type { ChronyOptions } from '../simulation/chrony-clock'
import { openChronyCheckpointedSimulation, type CoreSimulation, type SimulationLimits } from '../simulation/runtime'
import type { worldEpochAfterTicks } from '../world/epoch'
import { databaseWorlds } from '../world/planet-migration'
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
  readonly clock: { readonly maxSampleAgeMs: number; readonly maxUncertaintyMs: number; readonly maxClockDisagreementMs: number }
}

const shape: Readonly<Record<Exclude<keyof GameplaySettings, 'startingRegions'>, readonly string[]>> = {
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
  let settings: unknown, startingRegions: unknown
  try { ({ startingRegions, ...settings } = JSON.parse(env.GAMEPLAY_SETTINGS ?? '')) } catch { throw new ConfigError('GAMEPLAY_SETTINGS') }
  if (startingRegions !== undefined && !(Array.isArray(startingRegions) && startingRegions.length && startingRegions.every(id => typeof id === 'string') &&
      new Set(startingRegions).size === startingRegions.length)) throw new ConfigError('GAMEPLAY_SETTINGS.startingRegions')
  if (!hasExactly(settings, Object.keys(shape)) || !Object.entries(shape).every(([section, names]) => {
    const value = (settings as Record<string, unknown>)[section]
    const present = (optional[section as keyof typeof shape] ?? []).filter(name =>
      typeof value === 'object' && value !== null && Object.hasOwn(value, name))
    return hasExactly(value, [...names, ...present]) && [...names, ...present].every(name => strings.has(name) ? typeof value[name] === 'string'
      : Number.isSafeInteger(value[name]) && (value[name] as number) >= 0)
  }) || !gatewayLimits((settings as unknown as GameplaySettings).transport)) throw new ConfigError('GAMEPLAY_SETTINGS')
  return { transferKey: Buffer.from(secret, 'base64'), settings: { ...settings as unknown as GameplaySettings, ...(startingRegions !== undefined && { startingRegions }) } }
}

/** Open the Chrony-qualified live world. Lifecycle and account migrations must already be applied. */
export async function openConfiguredGameplay(config: CoreConfig, env: NodeJS.ProcessEnv) {
  const loaded = loadGameplayRuntimeConfig(env)
  if (!loaded) return null
  const { transferKey, settings: { epoch, simulation: limits, transport, visibility, chrony, clock, startingRegions } } = loaded
  const nanos = (milliseconds: number) => BigInt(milliseconds) * 1_000_000n
  const client = new MongoClient(config.mongodbUri, { serverSelectionTimeoutMS: limits.ioTimeoutMs })
  try {
    const db = client.db(config.mongodbDatabase)
    const registry = await databaseWorlds(db)
    if (registry.bundles.length > limits.regions) throw new ConfigError('GAMEPLAY_SETTINGS.simulation.regions')
    if (startingRegions?.some(id => !registry.bundles.some(({ regionId }) => regionId === id))) throw new ConfigError('GAMEPLAY_SETTINGS.startingRegions')
    const online = await openOnlineGameplay(db, { transferKey, limits: transport, visibility, worlds: { registry }, ...(startingRegions && { startingRegions }) }, (regions, universe) =>
      openChronyCheckpointedSimulation(db, universe, epoch, limits, regions, chrony, {
        maxSampleAgeNs: nanos(clock.maxSampleAgeMs), maxUncertaintyNs: nanos(clock.maxUncertaintyMs),
        maxClockDisagreementNs: nanos(clock.maxClockDisagreementMs) }))
    const simulation: CoreSimulation = {
      ready: online.simulation.ready,
      start: online.simulation.start,
      metrics: online.simulation.metrics,
      observe: online.simulation.observe,
      startingRegions: startingRegions ?? [registry.bundles[0]!.regionId],
      async close() {
        try { await online.simulation.close() } finally { await client.close() }
      },
    }
    return { simulation, transport: online.transport }
  } catch (error) {
    await client.close().catch(() => undefined)
    throw error
  }
}
