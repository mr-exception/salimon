import { createHash } from 'node:crypto'
import { Algorithm, hash, verify } from '@node-rs/argon2'
import { Overloaded, workQueue } from '../admission'
import { log } from '../log'

export const passwordHashOptions = {
  algorithm: Algorithm.Argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1, outputLen: 32,
}

/** Hashing takes a core and 19 MiB, so all of this process shares one small budget. */
export const passwordWork = { running: 2, waiting: 8, waitMs: 3000 }
let work = workQueue(passwordWork)
/** Set the budget of this process, before it serves requests. */
export function limitPasswordWork(limits: typeof passwordWork) { work = workQueue(limits) }

export class PasswordPolicyError extends Error {
  constructor() { super('Password does not meet policy') }
}

export type PasswordRange = (prefix: string) => Promise<string>

export function pwnedPasswordsRange(request: typeof fetch = fetch): PasswordRange {
  return async prefix => {
    if (!/^[A-F0-9]{5}$/.test(prefix)) throw new Error('Invalid password range')
    const response = await request(`https://api.pwnedpasswords.com/range/${prefix}`, {
      headers: { 'Add-Padding': 'true' }, signal: AbortSignal.timeout(5000), redirect: 'error',
    })
    if (!response.ok) throw new Error(`Password screening answered ${response.status}`)
    return response.text()
  }
}

function validPassword(password: string) {
  if (typeof password !== 'string' || password.length > 256 || /[\uD800-\uDFFF]/u.test(password)) return false
  const length = [...password].length
  return length >= 15 && length <= 128
}

export async function hashNewPassword(password: string, range: PasswordRange) {
  if (!validPassword(password)) throw new PasswordPolicyError()
  const digest = createHash('sha1').update(password).digest('hex').toUpperCase()
  let lines: string[]
  try {
    lines = (await range(digest.slice(0, 5))).trim().split(/\r?\n/)
    if (!lines.every(line => /^[A-F0-9]{35}:[0-9]+$/.test(line))) throw new Error('Password screening sent an unknown answer')
  } catch (cause) {
    throw new Error('Password screening unavailable', { cause })
  }
  if (lines.some(line => line.slice(0, 35) === digest.slice(5) && Number(line.slice(36)) > 0)) {
    throw new PasswordPolicyError()
  }
  // Only now, so that nobody holds a place while waiting for the screening.
  return work.run(() => hash(password, passwordHashOptions))
}

export async function verifyPassword(encoded: string, password: string) {
  if (!validPassword(password) || !encoded.startsWith('$argon2id$')) return false
  try { return await work.run(() => verify(encoded, password)) } catch (error) {
    if (error instanceof Overloaded) throw error
    // The player only sees a wrong password.
    log('error', 'core.password_check_failed', {}, error)
    return false
  }
}
