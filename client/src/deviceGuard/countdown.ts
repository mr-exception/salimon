/** The announced date of mobile support: 13:00 in London. Only an announcement. Nothing opens by itself when it passes. */
export const mobileSupportTarget = '2027-06-12T12:00:00Z'

const target = Date.parse(mobileSupportTarget)

/** The time left, always from the fixed target and never from an earlier reading. A started second counts, so only the target itself shows none. */
export function countdown(now: number) {
  const left = Math.max(0, target - now)
  const seconds = Math.ceil(left / 1000)
  const two = (value: number) => String(value).padStart(2, '0')
  return {
    ended: left === 0,
    days: two(Math.floor(seconds / 86400)),
    hours: two(Math.floor(seconds / 3600) % 24),
    minutes: two(Math.floor(seconds / 60) % 60),
    seconds: two(seconds % 60),
    /** Milliseconds until the reading changes. */
    next: left % 1000 || 1000,
  }
}
