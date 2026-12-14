import { writeFile } from 'node:fs/promises'
import type { Page, TestInfo } from '@playwright/test'

/** Observe one turn without extra Playwright calls between simulated steps. */
export async function observeCockpitTurn(page: Page) {
  return page.evaluateHandle(() => {
    const main = document.querySelector('main[data-ship]')
    const readShip = () => {
      const raw = main?.getAttribute('data-ship')
      if (!raw) return undefined
      const { tick, yaw } = JSON.parse(raw)
      return Number.isSafeInteger(tick) && Number.isFinite(yaw) ? { tick: tick as number, yaw: yaw as number } : undefined
    }
    const tag = (target: EventTarget | null) => target instanceof Element ? target.localName : null
    const entries: object[] = []
    let dropped = 0
    let held = false
    let nextTick = 0
    const limit = 64
    const sample = (kind: string, event?: Event) => {
      if (entries.length >= limit) {
        dropped++
        return
      }
      entries.push({
        kind, atMs: performance.now(), ship: readShip(),
        targetTag: tag(event?.target ?? null), activeTag: tag(document.activeElement),
        visibility: document.visibilityState, pointerLockTag: tag(document.pointerLockElement),
        viewport: [window.innerWidth, window.innerHeight], trusted: event?.isTrusted,
        code: event instanceof KeyboardEvent ? event.code : undefined,
      })
    }
    const recordEvent = (event: Event) => {
      if (event instanceof KeyboardEvent) {
        if (event.code !== 'ArrowLeft') return
        held = event.type === 'keydown'
        nextTick = (readShip()?.tick ?? 0) + 12
      }
      sample(event.type, event)
    }
    const windowEvents = ['focusin', 'focusout', 'focus', 'blur', 'resize', 'keydown', 'keyup']
    const documentEvents = ['visibilitychange', 'pointerlockchange', 'pointerlockerror']
    for (const type of windowEvents) window.addEventListener(type, recordEvent, true)
    for (const type of documentEvents) document.addEventListener(type, recordEvent, true)
    const observer = new MutationObserver(() => {
      if (!held) return
      const ship = readShip()
      if (ship && ship.tick >= nextTick) {
        sample('published')
        nextTick = ship.tick + 12
      }
    })
    if (main) observer.observe(main, { attributes: true, attributeFilter: ['data-ship'] })
    sample('start')
    return {
      stop() {
        observer.disconnect()
        for (const type of windowEvents) window.removeEventListener(type, recordEvent, true)
        for (const type of documentEvents) document.removeEventListener(type, recordEvent, true)
        sample('end')
        return { version: 1, limit, dropped, entries }
      },
    }
  })
}

export async function retainCockpitTurn(probe: Awaited<ReturnType<typeof observeCockpitTurn>>, info: TestInfo) {
  // A closed page may no longer have a recorder. Never replace the original
  // test failure with an evaluation error or serialize an untrusted message.
  const result = await probe.evaluate(recorder => recorder.stop()).catch(() => ({ version: 1, unavailable: true }))
  await probe.dispose().catch(() => {})
  const path = info.outputPath('cockpit-turn.json')
  await writeFile(path, JSON.stringify(result))
  await info.attach('cockpit-turn.json', { path, contentType: 'application/json' })
}
