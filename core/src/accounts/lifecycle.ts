export interface Clock {
  now(): Date
}

export const utcClock: Clock = { now: () => new Date() }

const day = 24 * 60 * 60 * 1000
const reserved = new Set(['admin', 'system', 'salimon'])

export function normalizeUsername(value: string) {
  const normalized = value.toLowerCase()
  if (!/^[A-Za-z0-9_]{3,24}$/.test(value) || reserved.has(normalized)) {
    throw new Error('Invalid username')
  }
  return normalized
}

export function normalizeEmail(value: string) {
  const normalized = value.trim().toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized) || normalized.length > 254) {
    throw new Error('Invalid email')
  }
  return normalized
}

export function verificationDeadline(createdAt: Date) {
  return new Date(createdAt.getTime() + 7 * day)
}

export function isUnexpired(expiresAt: Date, now: Date) {
  return now.getTime() < expiresAt.getTime()
}

export function accountEligibility(account: {
  status: 'active' | 'suspended' | 'deleted'
  emailVerifiedAt?: Date | null
  verificationDeadline: Date
}, now: Date) {
  const accountAccess = account.status === 'active'
  return {
    accountAccess,
    gameplayAccess: accountAccess && (!!account.emailVerifiedAt || isUnexpired(account.verificationDeadline, now)),
  }
}
