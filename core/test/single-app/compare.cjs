const { setTimeout: delay } = require('node:timers/promises')
const { begin } = require('../online/readiness-fixture.cjs')
const { until } = require('../online/fixture.cjs')
const { containers, roles } = require('./containers.cjs')

// Compares one Core application with Core, worker and queue consumer as three. The same image, database, players and mail for both,
// in the order one, three, three, one, so that a slow change of the computer weighs on both alike. It is no measure of what a server can carry.
const players = 8, movesPerSecond = 5, mailsPerSecond = 2, warmUpS = 15, measuredS = 20
const middle = values => values.toSorted((a, b) => a - b)[values.length >> 1]
const nearlyAll = values => values.toSorted((a, b) => a - b)[Math.floor(values.length * .95)]

/** Memory and processor time of every process in a container. Shared pages count once in all (PSS), so sums are fair. */
async function usage(container) {
  const output = await container.exec('sh', '-c', `for p in /proc/[0-9]*; do
    [ "$(cat $p/comm 2>/dev/null)" = sh ] && continue
    echo "$(cat $p/comm) $(awk '/^Pss:/{print $2}' $p/smaps_rollup) $(awk '/^Rss:/{print $2}' $p/smaps_rollup) $(awk '{print $14 + $15}' $p/stat)"
  done 2>/dev/null`)
  return output.split('\n').map(line => line.split(' ')).filter(([, pss]) => Number(pss) > 0)
    .map(([name, pss, rss, ticks]) => ({ name, pssKb: Number(pss), rssKb: Number(rss), cpuS: Number(ticks) / 100 }))
}

async function main() {
  const cleanups = []
  try {
    const { world, aws, start, ready, health, enqueue, outcome } = await containers({ after: cleanup => cleanups.push(cleanup) })
    const names = Array.from({ length: players }, (_, index) => 'Player' + index)
    for (const name of names) await world.register(name)
    let begun = false

    // Tells their connections from those of this script.
    const appName = world.mongodbDatabase + '_compared'
    const own = { MONGODB_URI: world.mongodbUri.replace(/appName=.*/, 'appName=' + appName) }

    async function round(single) {
      const all = [await start({ ...own, ...(single && roles) })]
      await ready()
      if (!single) all.push(await start(own, ['node', 'dist/mail/main.js', 'worker']), await start(own, ['node', 'dist/mail/main.js', 'sqs']))
      const clients = []
      for (const name of names) {
        const client = await world.join(await world.signIn(name))
        if (begun) await client.ask({ kind: 'enter' })
        else await begin(client)
        clients.push(client)
      }
      begun = true

      const moves = [], answers = [], mails = [], events = []
      let measuring = false, working = true
      const every = async (perSecond, work) => {
        while (working) {
          const from = performance.now()
          await work()
          await delay(Math.max(0, 1000 / perSecond - (performance.now() - from)))
        }
      }
      const timed = async (into, work) => {
        const from = performance.now(), counted = measuring
        await work()
        if (counted) into.push(performance.now() - from)
      }
      let turn = 0
      const jobs = [
        ...clients.map(client => every(movesPerSecond, () => timed(moves, () => client.ask({ kind: 'move', x: turn++ % 2 ? 1 : -1, y: 0 })))),
        every(movesPerSecond, () => timed(answers, health)),
        every(mailsPerSecond, () => timed(mails, async () => {
          const id = await enqueue(`mail${turn++}@example.test`)
          await until(() => outcome(id).then(value => value === 'accepted'), 'mail not sent', 3000)
        })),
        every(mailsPerSecond, () => timed(events, async () => {
          const { id } = aws.publish(aws.bounce(`bounce${turn++}@example.test`))
          await until(() => !aws.queue.has(id), 'bounce not read', 3000)
        })),
      ]
      await delay(warmUpS * 1000)
      const sample = async () => (await Promise.all(all.map(usage))).flat()
      const cpuS = processes => processes.reduce((sum, each) => sum + each.cpuS, 0)
      const before = await sample(), from = performance.now(), tick = Number(clients[0].last().tick)
      measuring = true
      const samples = []
      while (performance.now() - from < measuredS * 1000) {
        samples.push(await sample())
        await delay(2000)
      }
      measuring = false
      const seconds = (performance.now() - from) / 1000
      const after = await sample(), ticks = Number(clients[0].last().tick) - tick
      const [{ connections }] = await world.db.client.db('admin').aggregate([{ $currentOp: { allUsers: true, idleConnections: true } },
        { $match: { appName } }, { $count: 'connections' }]).toArray()
      working = false
      await Promise.all(jobs)
      for (const client of clients) client.ws.close()
      for (const container of all) await container.stop()
      const mb = key => Math.round(middle(samples.map(processes => processes.reduce((sum, each) => sum + each[key], 0))) / 102.4) / 10
      return { mode: single ? 'one' : 'three', processes: samples[0].map(({ name }) => name).sort().join(' '), pssMb: mb('pssKb'), rssMb: mb('rssKb'),
        cpuPercent: Math.round((cpuS(after) - cpuS(before)) / seconds * 100), connections, ticksPerSecond: Math.round(ticks / seconds * 10) / 10,
        moveMs: [middle(moves), nearlyAll(moves)].map(Math.round), healthMs: [middle(answers), nearlyAll(answers)].map(Math.round),
        mailMs: [middle(mails), nearlyAll(mails)].map(Math.round), bounceMs: [middle(events), nearlyAll(events)].map(Math.round) }
    }

    const results = []
    for (const single of [true, false, false, true]) {
      results.push(await round(single))
      console.log(JSON.stringify(results.at(-1)))
    }
    const mean = mode => {
      const memory = results.filter(result => result.mode === mode).map(({ pssMb }) => pssMb)
      return memory.reduce((sum, value) => sum + value, 0) / memory.length
    }
    console.log(JSON.stringify({ savedMb: Math.round(mean('three') - mean('one')), savedPercent: Math.round((1 - mean('one') / mean('three')) * 100) }))
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup()
  }
}

void main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
