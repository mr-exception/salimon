import { spawn, type ChildProcess } from 'node:child_process'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { loadGameplayRuntimeConfig } from './online/runtime-config'
import { openChronyClock } from './simulation/chrony-clock'

const log = (level: 'info' | 'error', event: string) => {
  (level === 'info' ? process.stdout : process.stderr).write(JSON.stringify({ level, event }) + '\n')
}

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
  for (let attempt = 0; attempt < seconds; attempt++) {
    const source = await openChronyClock(chrony).catch(() => null)
    const uncertaintyNs = source?.readUtc().uncertaintyNs
    source?.close()
    if (uncertaintyNs !== undefined && uncertaintyNs <= BigInt(clock.maxUncertaintyMs) * 1_000_000n) return true
    await delay(1000)
  }
  return false
}

async function host() {
  let gameplay: ReturnType<typeof loadGameplayRuntimeConfig> = null
  // Core itself reports an invalid configuration.
  try { gameplay = loadGameplayRuntimeConfig(process.env) } catch { /* see above */ }
  let core: ChildProcess | undefined
  let clock: ChildProcess | undefined
  let stopping = false
  const stop = () => {
    stopping = true
    if (!core) process.exit(0)
    core.kill('SIGTERM')
  }
  process.on('SIGTERM', stop)
  process.on('SIGINT', stop)

  if (gameplay) {
    const { monitorPort } = gameplay.settings.chrony
    writeFileSync('/tmp/chrony.conf', chronyConfig(process.env.GAMEPLAY_TIME_SERVERS || 'pool.ntp.org', monitorPort))
    // A killed daemon leaves this file in the container, and the next one would refuse to start.
    rmSync('/tmp/chronyd.pid', { force: true })
    clock = spawn('chronyd', ['-x', '-U', '-u', 'node', '-d', '-L', '1', '-f', '/tmp/chrony.conf'], { stdio: ['ignore', 'ignore', 'inherit'] })
    clock.on('error', () => log('error', 'core.clock_start_failed'))
    clock.on('exit', () => {
      if (stopping) return
      log('error', 'core.clock_stopped')
      if (!core) process.exit(1)
    })
    const synchronized = await qualified(gameplay.settings, 90)
    if (!synchronized) {
      stopping = true
      log('error', 'core.clock_unsynchronized')
      clock.kill()
      process.exit(1)
    }
  }

  core = spawn(process.execPath, [join(__dirname, 'main.js')], { stdio: 'inherit' })
  core.on('exit', code => {
    const requested = stopping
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
    log('error', 'core.simulation_restart')
    core.kill('SIGTERM')
    await delay(60_000)
    core.kill('SIGKILL')
    return
  }
}

if (require.main === module) void host()
