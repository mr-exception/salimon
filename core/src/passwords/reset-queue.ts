const maximumOutstanding = 32

// Local ingress only. Accepted addresses stay in memory until issuance commits.
export function resetRequestQueue(process: (address: string) => Promise<void>, onFailure: () => void) {
  const waiting: string[] = []
  let running: Promise<void> | undefined
  let closed = false

  async function drain(first: string) {
    let address: string | undefined = first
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
    submit(address: string) {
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
