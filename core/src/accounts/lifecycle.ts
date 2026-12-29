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
  // An account that is still unverified at its deadline is over, whether or not a sweep has removed it yet.
  const accountAccess = account.status === 'active' && (!!account.emailVerifiedAt || isUnexpired(account.verificationDeadline, now))
  return { accountAccess, gameplayAccess: accountAccess }
}

/** The same rule as `accountEligibility`, for a query. */
export const accessibleAccount = (now: Date) => ({
  status: 'active' as const, $or: [{ emailVerifiedAt: { $type: 'date' as const } }, { verificationDeadline: { $gt: now } }],
})

/** An account whose address was never verified. A suspended one is left to the operator. */
export const unverifiedAccount = { emailVerifiedAt: null, status: { $in: ['active' as const, 'deleted' as const] } }
