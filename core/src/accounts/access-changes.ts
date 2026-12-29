import type { ClientSession } from 'mongoose'

/** Learns which accounts a transaction of this process is about to change, before the change can become visible. */
export interface AccessHolds {
  hold(accountId: string): void
  /** The transaction ended, whether or not it changed anything. */
  release(accountId: string): void
}

const announced = new WeakMap<ClientSession, (accountId: string) => void>()

/** Say that this transaction can take access away from an account or its sessions. Call it before the write. From then until the
 * transaction ends, Core trusts nothing that it knew about the access of the account. */
export function changesAccess(accountId: string, session: ClientSession) {
  const announce = announced.get(session)
  if (!announce) throw Error('An access change requires a repository transaction')
  announce(accountId)
}

export function accessChanges() {
  const listeners = new Set<AccessHolds>()
  return {
    listen(listener: AccessHolds) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    /** Run a transaction that can call `changesAccess`. A retried callback holds an account once. */
    async track<T>(transaction: (begin: (session: ClientSession) => void) => Promise<T>) {
      const held = new Map<string, readonly AccessHolds[]>()
      try {
        return await transaction(session => announced.set(session, accountId => {
          if (held.has(accountId)) return
          const told = [...listeners]
          held.set(accountId, told)
          for (const listener of told) listener.hold(accountId)
        }))
      } finally {
        for (const [accountId, told] of held) for (const listener of told) listener.release(accountId)
      }
    },
  }
}
