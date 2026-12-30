import { spawn, type ChildProcess } from 'node:child_process'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { loadConfig, type CoreConfig } from './config'
import { provisionIndexes } from './index-preflight'
import { log, logCrashes } from './log'
import { loadGameplayRuntimeConfig } from './online/runtime-config'
import { openChronyClock } from './simulation/chrony-clock'

/** Core never resumes a stopped world by itself. Tell when only a new process can bring it back. */
export function restartWatch(failures = 3) {
  let answered = false
  let failed = 0
  /** `status` is the body of the readiness route, or null without an answer. */
  return (status: { readonly simulation?: unknown } | null) => {
    answered ||= status !== null
    // A long recovery answers nothing yet. During a database outage a restart cannot help, so wait for its return.
    failed = answered && (status === null || status.simulation === 'unavailable') ? failed + 1 : 0
    return failed >= failures
  }
}

/** The clock daemon only measures. The host keeps its own clock right. */
export function chronyConfig(servers: string, monitorPort: number) {
  const names = servers.split(/[\s,]+/).filter(Boolean)
  if (!names.length || !names.every(name => /^[A-Za-z0-9.:-]+$/.test(name))) throw Error('Invalid GAMEPLAY_TIME_SERVERS')
  return [...names.map(name => `pool ${name} iburst maxpoll 8`), `cmdport ${monitorPort}`, 'bindcmdaddress 127.0.0.1',
    'bindcmdaddress /', 'port 0', 'pidfile /tmp/chronyd.pid', ''].join('\n')
}

/** Core refuses to start on a poor clock. A new daemon needs some measurements before its error is small enough. */
async function qualified({ chrony, clock }: NonNullable<ReturnType<typeof loadGameplayRuntimeConfig>>['settings'], seconds: number) {
  let failure: unknown, uncertaintyNs: bigint | undefined
  for (let attempt = 0; attempt < seconds; attempt++) {
    const source = await openChronyClock(chrony).catch(error => { failure = error; return null })
    uncertaintyNs = source?.readUtc().uncertaintyNs
    source?.close()
    if (uncertaintyNs !== undefined && uncertaintyNs <= BigInt(clock.maxUncertaintyMs) * 1_000_000n) return true
    await delay(1000)
  }
  // Either the clock never answered, or its error stayed too large.
  log('error', 'core.clock_unsynchronized', { seconds, maxUncertaintyMs: clock.maxUncertaintyMs,
    ...(uncertaintyNs !== undefined && { uncertaintyMs: Number(uncertaintyNs / 1_000_000n) }) }, uncertaintyNs === undefined ? failure : undefined)
  return false
}

async function host() {
  logCrashes({ component: 'hosting' })
  let config: CoreConfig | undefined
  let gameplay: ReturnType<typeof loadGameplayRuntimeConfig> = null
  // Core itself reports an invalid configuration.
  try {
    config = loadConfig(process.env)
    gameplay = loadGameplayRuntimeConfig(process.env)
  } catch { /* see above */ }
  let core: ChildProcess | undefined
  let clock: ChildProcess | undefined
  let stopping = false
  let preflight: AbortController | undefined
  const stop = () => {
    stopping = true
    if (preflight) {
      // It closes its database connection first. One without an answer cannot say goodbye, and ends with the process.
      setTimeout(() => process.exit(0), 3000)
      return preflight.abort()
    }
    if (!core) {
      clock?.kill()
      process.exit(0)
    }
    core.kill('SIGTERM')
  }
  process.on('SIGTERM', stop)
  process.on('SIGINT', stop)

  if (config?.autoMigrateIndexes) {
    preflight = new AbortController()
    const provisioned = await provisionIndexes(config, preflight.signal)
    if (!provisioned) process.exit(stopping ? 0 : 1)
    preflight = undefined
  } else if (config) log('info', 'core.index_migration_skipped', { component: 'hosting' })

  if (gameplay) {
    const { monitorPort } = gameplay.settings.chrony
    writeFileSync('/tmp/chrony.conf', chronyConfig(process.env.GAMEPLAY_TIME_SERVERS || 'pool.ntp.org', monitorPort))
    // A killed daemon leaves this file in the container, and the next one would refuse to start.
    rmSync('/tmp/chronyd.pid', { force: true })
    clock = spawn('chronyd', ['-x', '-U', '-u', 'node', '-d', '-L', '1', '-f', '/tmp/chrony.conf'], { stdio: ['ignore', 'ignore', 'inherit'] })
    clock.on('error', error => log('error', 'core.clock_start_failed', {}, error))
    clock.on('exit', (code, signal) => {
      if (stopping) return
      log('error', 'core.clock_stopped', { code, signal })
      if (!core) process.exit(1)
    })
    const synchronized = await qualified(gameplay.settings, 90)
    if (!synchronized) {
      stopping = true
      clock.kill()
      process.exit(1)
    }
  }

  core = spawn(process.execPath, [join(__dirname, 'main.js')], { stdio: 'inherit' })
  core.on('exit', (code, signal) => {
    const requested = stopping
    // A process that the system killed, such as for its memory, cannot say so itself.
    if (!requested) log('error', 'core.process_ended', { code, signal })
    stopping = true
    clock?.kill()
    process.exit(code ?? (requested ? 0 : 1))
  })
  if (!gameplay) return
  const url = `http://127.0.0.1:${process.env.PORT ?? '3000'}/api/v1/health/ready`
  const needsRestart = restartWatch()
  for (;;) {
    await delay(5000)
    const status = await fetch(url, { signal: AbortSignal.timeout(4000) })
      .then(response => response.json() as Promise<{ simulation?: unknown }>).catch(() => null)
    if (stopping || !needsRestart(status)) continue
    log('error', 'core.simulation_restart', { reason: status ? 'simulation_unavailable' : 'no_answer' })
    core.kill('SIGTERM')
    await delay(60_000)
    core.kill('SIGKILL')
    return
  }
}

if (require.main === module) void host()
