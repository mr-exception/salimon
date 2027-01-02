import { readFile } from 'node:fs/promises'
import { performance } from 'node:perf_hooks'
import { log, occasionalLog } from './log'
import type { EmbeddedMail } from './mail/embedded'
import type { CoreSimulation, RegionMetrics } from './simulation/runtime'

/** What the summary reads. Each source answers from memory, except `database`, which asks MongoDB once for each record. */
export interface HealthSources {
  database(): Promise<boolean>
  /** Absent in a Core without the game. */
  readonly simulation?: Pick<CoreSimulation, 'ready' | 'metrics' | 'startingRegions' | 'starts'>
  mail(): ReturnType<EmbeddedMail['states']>
}

/** Enough for any world of today, and a bound for the length of a record. */
const maxRegions = 8
const cgroup = '/sys/fs/cgroup/'

const rounded = (value: number, digits = 0) => Number(value.toFixed(digits))
const finite = (value: unknown, digits = 0) => {
  const number = typeof value === 'string' ? Number(value) : value
  return typeof number === 'number' && Number.isFinite(number) ? rounded(number, digits) : undefined
}

/** One number of the container's control group. Undefined where the system has none, or no limit. */
async function containerBytes(file: string) {
  try { return finite((await readFile(cgroup + file, 'utf8')).trim()) } catch { return undefined }
}

/** Log one summary of this Core in each interval, starting one interval after `start`. It only observes: nothing that
 * fails here reaches the game, the readiness answer or the shutdown. A source that fails is left out and named in `missing`. */
export function healthLog(sources: HealthSources, now = performance.now.bind(performance)) {
  const logFailure = occasionalLog(3_600_000)
  let timer: ReturnType<typeof setInterval> | undefined
  let stopped = false
  let writing = false
  let before = { at: 0, cpu: process.cpuUsage(), loop: performance.eventLoopUtilization(), ticks: new Map<string, number>(), failures: new Map<string, number>() }

  /** The regions now. The rates need the numbers of the record before, so the first record has them from `start`. */
  function regions(metrics: Readonly<Record<string, RegionMetrics>>, seconds: number, next: typeof before) {
    return Object.entries(metrics).slice(0, maxRegions).map(([id, region]) => {
      const tick = finite(region.tick), failures = finite(region.checkpointFailedAttempts)
      const lastTick = before.ticks.get(id)
      if (tick !== undefined) next.ticks.set(id, tick)
      if (failures !== undefined) next.failures.set(id, failures)
      return {
        id, ready: region.ready, reason: region.reason ?? undefined,
        ticksPerSecond: tick === undefined || lastTick === undefined ? undefined : finite((tick - lastTick) / seconds, 1),
        lagTicks: finite(region.lagTicks), queuedCommands: finite(region.queuedCommands), pendingEffects: finite(region.pendingEffects),
        checkpointAgeMs: finite(region.checkpointAgeMs), checkpointWriteMs: finite(region.checkpointWriteMs),
        checkpointFailures: failures, newCheckpointFailures: failures === undefined ? undefined : failures - (before.failures.get(id) ?? 0),
        blockedAdmissions: finite(region.blockedAdmissions), recoveryMs: finite(region.reconciliationMs),
      }
    })
  }

  async function write() {
    const missing: string[] = [], degraded: string[] = []
    async function read<T>(source: string, action: () => T | Promise<T>): Promise<T | undefined> {
      try { return await action() } catch (error) {
        missing.push(source)
        logFailure(source, 'warn', 'core.health_source_failed', { source }, error)
        return undefined
      }
    }
    const database = await read('database', () => sources.database())
    const [containerUsed, containerLimit] = await Promise.all([containerBytes('memory.current'), containerBytes('memory.max')])
    // The rest comes from one moment. Core may have begun to stop meanwhile, and a stopping Core is not degraded.
    if (stopped) return
    const at = now(), seconds = (at - before.at) / 1000
    const next: typeof before = { at, cpu: process.cpuUsage(), loop: performance.eventLoopUtilization(), ticks: new Map(), failures: new Map() }
    if (database === false) degraded.push('database')
    const simulation = await read('simulation', () => {
      if (!sources.simulation) return undefined
      const ready = sources.simulation.ready()
      const metrics = sources.simulation.metrics?.()
      const listed = metrics && regions(metrics, seconds, next)
      if (!ready) degraded.push('simulation')
      if (listed?.some(region => region.newCheckpointFailures)) degraded.push('checkpoint')
      return { ready, regionCount: metrics && Object.keys(metrics).length, regions: listed }
    })
    const mail = await read('mail', () => {
      const states = sources.mail()
      if (Object.values(states).includes('degraded')) degraded.push('mail')
      return Object.keys(states).length ? states : undefined
    })
    const processes = await read('process', () => {
      const { rss, heapUsed, heapTotal, external } = process.memoryUsage()
      const cpuUs = next.cpu.user + next.cpu.system - before.cpu.user - before.cpu.system
      return { rssBytes: rss, heapUsedBytes: heapUsed, heapTotalBytes: heapTotal, externalBytes: external,
        cpuPercent: finite(cpuUs / 10_000 / seconds, 1),
        eventLoopPercent: finite(performance.eventLoopUtilization(next.loop, before.loop).utilization * 100, 1) }
    })
    before = next
    log(degraded.length ? 'warn' : 'info', 'core.health', {
      seconds: rounded(seconds), uptimeSeconds: rounded(process.uptime()),
      ...(degraded.length && { degraded }), ...(missing.length && { missing }),
      database: database === undefined ? undefined : database ? 'ready' : 'unavailable',
      simulation, mail, process: processes,
      container: containerUsed === undefined ? undefined : { memoryBytes: containerUsed, memoryLimitBytes: containerLimit },
    })
  }

  return {
    /** An interval of 0 turns the summary off. A second call does nothing. */
    start(intervalSeconds: number) {
      if (!intervalSeconds || timer || stopped) return
      before = { ...before, at: now(), cpu: process.cpuUsage(), loop: performance.eventLoopUtilization() }
      try {
        regions(sources.simulation?.metrics?.() ?? {}, 1, before)
      } catch { /* The first record reports it. */ }
      timer = setInterval(() => {
        // A slow answer of the database never lets records pile up.
        if (writing) return
        writing = true
        void write().catch(error => logFailure('record', 'warn', 'core.health_log_failed', {}, error)).finally(() => { writing = false })
      }, intervalSeconds * 1000)
      timer.unref()
    },
    stop() {
      stopped = true
      clearInterval(timer)
    },
  }
}
