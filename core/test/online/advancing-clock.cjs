/** Preloaded into the compiled Core by the readiness check, so that a long walk or flight takes seconds.
 * It moves the wall and monotonic clocks together. Core still simulates every tick in between. */
const { renameSync, writeFileSync } = require('node:fs')
const { isMainThread } = require('node:worker_threads')

const RealDate = Date
const realNow = Date.now, realHrtime = process.hrtime.bigint
const stepMs = 1000, everyMs = 50
let offsetMs = Number(process.env.TEST_CLOCK_OFFSET_MS)

process.hrtime.bigint = () => realHrtime() + BigInt(offsetMs) * 1_000_000n
globalThis.Date = class Date extends RealDate {
  constructor(...values) { super(...(values.length ? values : [realNow() + offsetMs])) }
  static now() { return realNow() + offsetMs }
}

/** The synthetic Chrony source reports the same clock. */
function share() {
  const file = process.env.TEST_CLOCK_FILE
  writeFileSync(file + '.next', String(offsetMs))
  renameSync(file + '.next', file)
}
share()
// The planets are prepared in a thread, which has no such channel and needs no moving clock.
if (isMainThread) process.on('message', ({ advanceMs }) => {
  // Small steps stay inside Core's clock uncertainty and gap limits.
  const until = offsetMs + advanceMs
  const timer = setInterval(() => {
    offsetMs = Math.min(until, offsetMs + stepMs)
    share()
    if (offsetMs < until) return
    clearInterval(timer)
    process.send({ offsetMs })
  }, everyMs)
})
if (isMainThread) process.channel.unref()
