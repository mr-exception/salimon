const maximumOutstanding = 32

// Local ingress only. Accepted addresses stay in memory until issuance commits.
export function resetRequestQueue<T = string>(process: (address: T) => Promise<void>, onFailure: () => void) {
  const waiting: T[] = []
  let running: Promise<void> | undefined
  let closed = false

  async function drain(first: T) {
    let address: T | undefined = first
    try {
      while (!closed && address !== undefined) {
        try { await process(address) } catch { onFailure() }
        address = waiting.shift()
      }
    } finally {
      running = undefined
    }
  }

  return {
    submit(address: T) {
      if (closed || waiting.length + Number(!!running) >= maximumOutstanding) return false
      if (running) waiting.push(address)
      else running = Promise.resolve().then(() => drain(address))
      return true
    },
    async idle() { await running },
    async close() {
      closed = true
      waiting.length = 0
      await running
    },
  }
}
