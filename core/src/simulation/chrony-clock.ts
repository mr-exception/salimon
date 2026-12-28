import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { promisify } from 'node:util'
import { log } from '../log'
import type { UtcClockSample } from './restart-clock'

const run = promisify(execFile)
const nsPerMs = 1_000_000n
const nsPerSecond = 1_000_000_000n
const ntpUnixOffset = 2_208_988_800n
const abs = (value: bigint) => value < 0n ? -value : value

export interface ChronyOptions {
  readonly chronycPath: string
  readonly monitorPort: number
  readonly leapSecondsPath: string
  readonly pollMs: number
  readonly commandTimeoutMs: number
  readonly maxReferenceAgeMs: number
}

function secondsNs(value: string) {
  const match = /^(-?)([0-9]{1,14})(?:\.([0-9]{1,9}))?$/.exec(value)
  if (!match) throw Error('Invalid Chrony time field')
  const magnitude = BigInt(match[2]!) * nsPerSecond + BigInt((match[3] ?? '').padEnd(9, '0'))
  return match[1] ? -magnitude : magnitude
}

function taiOffset(table: string, earliestNs: bigint, latestNs: bigint) {
  let expires: bigint | undefined
  let previous: bigint | undefined
  let offset: number | undefined
  let previousOffset: number | undefined
  if (table.length > 64 * 1024) throw Error('Leap-second table exceeds the supported size')
  for (const raw of table.split(/\r?\n/)) {
    const line = raw.trim()
    if (line.startsWith('#@')) {
      const expiry = /^#@\s+([0-9]{1,14})$/.exec(line)
      if (!expiry || expires !== undefined) throw Error('Invalid leap-second expiration')
      expires = (BigInt(expiry[1]!) - ntpUnixOffset) * nsPerSecond
    } else if (line && !line.startsWith('#')) {
      const entry = /^([0-9]{1,14})\s+([0-9]{1,3})(?:\s*#.*)?$/.exec(line)
      if (!entry) throw Error('Invalid leap-second entry')
      const instant = (BigInt(entry[1]!) - ntpUnixOffset) * nsPerSecond
      const taiMinusUtc = Number(entry[2])
      if (previous !== undefined && (instant <= previous || Math.abs(taiMinusUtc - previousOffset!) !== 1)) {
        throw Error('Invalid leap-second sequence')
      }
      if (instant <= earliestNs) offset = taiMinusUtc
      else if (instant <= latestNs) throw Error('UTC uncertainty crosses a leap-second boundary')
      previous = instant
      previousOffset = taiMinusUtc
    }
  }
  if (offset === undefined || expires === undefined || previous === undefined || expires <= previous || expires <= latestNs) {
    throw Error('Leap-second evidence is missing or expired')
  }
  return offset
}

function parseTracking(report: string) {
  // chronyc -n -c tracking emits reference ID and name, then the 12 tracking fields.
  const fields = report.trim().split(',')
  const referenceId = fields[0] ?? ''
  const stratum = fields[2] ?? ''
  if (fields.length !== 14 || !/^[0-9A-F]{8}$/.test(referenceId) || ['00000000', '7F7F0101'].includes(referenceId) ||
      !/^(?:[1-9]|1[0-5])$/.test(stratum) || fields[13] !== 'Normal') {
    throw Error('Chrony is not synchronized to an external reference')
  }
  const reference = secondsNs(fields[3]!)
  const correction = secondsNs(fields[4]!)
  const delay = secondsNs(fields[10]!)
  const dispersion = secondsNs(fields[11]!)
  if (reference <= 0n || dispersion < 0n) throw Error('Invalid Chrony tracking evidence')
  // Chrony's estimated absolute error, rounded outwards for CSV precision.
  return { reference, error: abs(correction) + (abs(delay) + 1n) / 2n + dispersion + 3n }
}

/** Poll only the configured local daemon. A failed poll invalidates the cached sample. */
export async function openChronyClock(supplied: ChronyOptions) {
  const options = { ...supplied }
  const paths = [options.chronycPath, options.leapSecondsPath]
  const intervals = [options.pollMs, options.commandTimeoutMs, options.maxReferenceAgeMs]
  if (paths.some(path => typeof path !== 'string' || !isAbsolute(path) || /[\0\r\n]/.test(path)) ||
      !Number.isInteger(options.monitorPort) || options.monitorPort < 1 || options.monitorPort > 65535 ||
      intervals.some(value => !Number.isSafeInteger(value) || value <= 0 || value > 2_147_483_647)) {
    throw Error('Invalid Chrony clock configuration')
  }
  let latest: UtcClockSample | undefined
  let failing = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const stop = new AbortController()

  async function sample(): Promise<UtcClockSample> {
    const before = process.hrtime.bigint()
    const beforeMs = Date.now()
    const [{ stdout }, table] = await Promise.all([
      run(options.chronycPath, ['-n', '-c', '-h', '127.0.0.1', '-p', String(options.monitorPort), 'tracking'], {
        timeout: options.commandTimeoutMs, maxBuffer: 4096, signal: stop.signal,
        env: { LC_ALL: 'C' },
      }),
      readFile(options.leapSecondsPath, { encoding: 'utf8', signal: stop.signal }),
    ]).catch(cause => { throw Error('Chrony tracking or leap-second evidence unavailable', { cause }) })
    const monotonicNs = process.hrtime.bigint()
    const unixNs = BigInt(Date.now()) * nsPerMs
    const elapsedNs = monotonicNs - before
    const disagreement = abs(unixNs - BigInt(beforeMs) * nsPerMs - elapsedNs)
    const { reference, error } = parseTracking(stdout)
    const uncertaintyNs = error + elapsedNs + disagreement + nsPerMs
    if (reference > unixNs + uncertaintyNs || unixNs + uncertaintyNs - reference > BigInt(options.maxReferenceAgeMs) * nsPerMs) {
      throw Error('Chrony reference is stale or ahead of the system clock')
    }
    const taiMinusUtcSeconds = taiOffset(table, unixNs - uncertaintyNs, unixNs + uncertaintyNs)
    return { unixNs, monotonicNs, uncertaintyNs, taiMinusUtcSeconds, synchronized: true }
  }

  async function poll() {
    try {
      latest = await sample()
      if (failing) log('info', 'core.clock_recovered')
      failing = false
    } catch (error) {
      latest = undefined
      if (!failing && !stop.signal.aborted) log('error', 'core.clock_failed', {}, error)
      failing = true
    } finally { schedule() }
  }

  function schedule() {
    if (!stop.signal.aborted) timer = setTimeout(() => { void poll() }, options.pollMs).unref()
  }

  latest = await sample()
  schedule()
  return {
    readUtc() {
      if (stop.signal.aborted || !latest) throw Error('Chrony clock sample unavailable')
      return { ...latest }
    },
    close() {
      stop.abort()
      clearTimeout(timer)
    },
  }
}
