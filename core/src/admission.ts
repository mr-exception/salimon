import { createHmac, randomBytes } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { isIPv6 } from 'node:net'

/**
 * The address of the client behind the one trusted ingress. Only an immediate peer that is trusted can name another
 * address, and only in the last entry, which it wrote itself. Everything before that entry comes from the client.
 */
export function clientAddress(request: IncomingMessage, trustProxy: (address: string, hop: number) => boolean) {
  const immediate = request.socket.remoteAddress ?? ''
  if (!trustProxy(immediate, 0)) return immediate
  const forwarded = request.headers['x-forwarded-for']
  const last = (Array.isArray(forwarded) ? forwarded.join() : forwarded ?? '').split(',').at(-1)!.trim()
  return last || immediate
}

/** One home or phone holds a whole IPv6 /64, so its addresses share a budget. */
function network(address: string) {
  const plain = address.split('%')[0]!.toLowerCase()
  if (!isIPv6(plain)) return plain
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(plain)
  if (mapped) return mapped[1]!
  const [head = '', tail] = plain.replace(/:\d+\.\d+\.\d+\.\d+$/, ':0:0').split('::')
  const left = head ? head.split(':') : [], right = tail ? tail.split(':') : []
  const groups = tail === undefined ? left : [...left, ...Array<string>(8 - left.length - right.length).fill('0'), ...right]
  return groups.slice(0, 4).map(group => parseInt(group, 16).toString(16)).join(':') + '::/64'
}

/** Names a client in memory without keeping its address. The key changes with every start of Core. */
export function clientKeys(secret = randomBytes(32)) {
  return (address: string) => createHmac('sha256', secret).update(network(address)).digest('base64url').slice(0, 22)
}

/** Counts events per key in fixed windows. It never holds more than `maxKeys` keys: the oldest window goes first. */
export function windowedCounter(limit: number, windowMs: number, maxKeys = 4096, now: () => number = () => performance.now()) {
  const windows = new Map<string, { readonly from: number; count: number }>()
  return {
    /** Returns 0 when the event fits, or else the time until the next window. */
    take(key: string) {
      const at = now()
      // Every window has the same length, so the map is in order of expiry.
      for (const [other, { from }] of windows) {
        if (at - from < windowMs) break
        windows.delete(other)
      }
      const window = windows.get(key)
      if (window) return window.count < limit ? (window.count++, 0) : Math.max(1, window.from + windowMs - at)
      if (windows.size >= maxKeys) windows.delete(windows.keys().next().value!)
      windows.set(key, { from: at, count: 1 })
      return 0
    },
    size: () => windows.size,
  }
}

/** Slots for work in progress, in total and per key. A slot stays taken until its work has really ended. */
export function workSlots(total: number, perKey: number) {
  const held = new Map<string, number>()
  let used = 0
  return {
    /** Returns the release of a slot, or the budget that is spent. */
    take(key: string): (() => void) | 'total' | 'key' {
      const mine = held.get(key) ?? 0
      if (mine >= perKey) return 'key'
      if (used >= total) return 'total'
      used++
      held.set(key, mine + 1)
      let released = false
      return () => {
        if (released) return
        released = true
        used--
        const left = held.get(key)! - 1
        if (left) held.set(key, left)
        else held.delete(key)
      }
    },
    used: () => used,
  }
}
