import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
const stepMs = 30_000

export function base32(bytes: Buffer) {
  let bits = '', text = ''
  for (const byte of bytes) bits += byte.toString(2).padStart(8, '0')
  for (let at = 0; at < bits.length; at += 5) text += alphabet[parseInt(bits.slice(at, at + 5).padEnd(5, '0'), 2)]
  return text
}

/** RFC 6238 with SHA-1, six digits and 30 seconds, which every authenticator app knows. */
export function totpCode(secret: Buffer, step: number) {
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(step))
  const digest = createHmac('sha1', secret).update(counter).digest()
  const at = digest.at(-1)! & 15
  return String((digest.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, '0')
}

export const totpStep = (now: Date) => Math.floor(+now / stepMs)
export const newTotpSecret = () => randomBytes(20)

/** The time step of a valid code. One step to either side allows for a clock that is a little off. */
export function matchTotp(secret: Buffer, code: string, now: Date) {
  if (!/^\d{6}$/.test(code)) return undefined
  const current = totpStep(now)
  // Newest first, so that one code never frees an older step.
  return [current + 1, current, current - 1].find(step => timingSafeEqual(Buffer.from(totpCode(secret, step)), Buffer.from(code)))
}

export const totpUri = (secret: Buffer, name: string) =>
  `otpauth://totp/${encodeURIComponent('Salimon Backoffice:' + name)}?secret=${base32(secret)}&issuer=${encodeURIComponent('Salimon Backoffice')}`

/** 80 random bits, in groups that a person can copy from paper. */
export const newRecoveryCode = () => base32(randomBytes(10)).replace(/(.{4})(?=.)/g, '$1-').toLowerCase()
export const plainRecoveryCode = (code: string) => code.toLowerCase().replace(/[\s-]/g, '')
