import { Controller, Get, Inject, Res } from '@nestjs/common'
import type { HealthSources } from '../health-log'
import { Admin, available } from './access'

type Response = Parameters<typeof available>[0]
/** `off` is a part that this Core does not have. `unknown` is one that Core cannot see. */
type Status = 'healthy' | 'degraded' | 'unavailable' | 'unknown' | 'off'

/** Core saves every 5 seconds and catches up at once, so more than this is not normal. Only for this page: the game has its own limits. */
export const calm = { checkpointAgeMs: 15_000, lagTicks: 60 }
const maxRegions = 64
const finite = (value: unknown) => {
  const number = value === undefined || value === null ? NaN : Number(value)
  return Number.isFinite(number) ? Math.round(number) : null
}

export function systemReader(sources: HealthSources) {
  // It bounds its own time and asks only once for everybody who looks at the same moment.
  const database = () => sources.database().then((ready): Status => ready ? 'healthy' : 'unavailable', (): Status => 'unknown')

  function simulation() {
    const game = sources.simulation
    if (!game) return { status: 'off' as Status, regions: [] }
    try {
      const regions = Object.entries(game.metrics?.() ?? {}).slice(0, maxRegions).map(([id, region]) => {
        const lagTicks = finite(region.lagTicks), checkpointAgeMs = finite(region.checkpointAgeMs)
        const status: Status = !region.ready ? 'unavailable' : (lagTicks ?? 0) > calm.lagTicks || (checkpointAgeMs ?? 0) > calm.checkpointAgeMs ? 'degraded' : 'healthy'
        return { id, status, reason: region.reason ?? null, tick: String(region.tick), lagTicks, queuedCommands: finite(region.queuedCommands), checkpointAgeMs,
          checkpointWriteMs: finite(region.checkpointWriteMs), checkpointFailures: finite(region.checkpointFailedAttempts) }
      })
      return { status: (!game.ready() ? 'unavailable' : regions.some(({ status }) => status !== 'healthy') ? 'degraded' : 'healthy') as Status, regions }
    } catch { return { status: 'unknown' as Status, regions: [] } }
  }
  /** Core only knows the roles that run in its own process. */
  function mail() {
    const statuses = { running: 'healthy', starting: 'degraded', degraded: 'degraded', stopped: 'unavailable' } as const
    let states: ReturnType<HealthSources['mail']> = {}
    try { states = sources.mail() } catch { /* The same as a role elsewhere. */ }
    return Object.fromEntries((['worker', 'sqs'] as const).map(role => [role, { status: (states[role] ? statuses[states[role]] : 'unknown') as Status, state: states[role] ?? null }]))
  }
  return async () => {
    const answered = await database()
    return { observedAt: new Date().toISOString(), uptimeSeconds: Math.round(process.uptime()), database: { status: answered }, simulation: simulation(), mail: mail() }
  }
}
export type SystemReader = ReturnType<typeof systemReader>
export const SYSTEM_READER = Symbol('Admin system reader')

@Controller('admin/system')
export class AdminSystemController {
  constructor(@Inject(SYSTEM_READER) private readonly read: SystemReader) {}

  @Get('health') @Admin('system.read')
  health(@Res({ passthrough: true }) response: Response) {
    return available(response, this.read)
  }
}
