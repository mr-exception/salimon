import { useCallback, useRef, useState } from 'react'

/** Runs one request at a time. A second click or Enter during a request does nothing. */
export function useTask() {
  const running = useRef(false)
  const [busy, setBusy] = useState(false)
  const run = useCallback(async (task: () => Promise<void>) => {
    if (running.current) return
    running.current = true
    setBusy(true)
    try { await task() } finally {
      running.current = false
      setBusy(false)
    }
  }, [])
  return { busy, run }
}
