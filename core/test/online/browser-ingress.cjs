/** Loopback HTTPS ingress for a built browser client: compiled Core, disposable accounts and an adverse network.
 * Usage: node test/online/browser-ingress.cjs <built client directory> <port> */
const { execFileSync } = require('node:child_process')
const { mkdtempSync, readFileSync, rmSync } = require('node:fs')
const { readFile } = require('node:fs/promises')
const { request: forward } = require('node:http')
const { createServer } = require('node:https')
const { tmpdir } = require('node:os')
const { extname, join, resolve, sep } = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const WebSocket = require('ws')
const { hashNewPassword } = require('../../dist/auth/password')
const { gameplayPath, gameplaySubprotocol } = require('../../dist/gameplay-network/protocol')
const { addPlanets } = require('../../dist/world/planet-migration')
const { database, editEntries, entryPoint, rewriteCheckpoint, settings, wholeZone } = require('./fixture.cjs')

const root = resolve(process.argv[2])
const port = Number(process.argv[3])
const origin = 'https://127.0.0.1:' + port
/** The headers of the client's own web server, so every journey here runs under the enforced policy.
 * With `CLIENT_CSP_MODE=report-only` nothing is blocked, and this process prints what would have been. */
const trial = process.env.CLIENT_CSP_MODE === 'report-only'
const headers = import('../../../client/scripts/security-headers.ts').then(({ securityHeaders }) =>
  Object.fromEntries(securityHeaders({ coreOrigins: [origin], reportOnly: trial })
    .map(([name, value]) => [name, name.endsWith('-Report-Only') ? value + '; report-uri /csp-report' : value])))
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' }

let cleanup = async () => {}
let env
/** The port of Core in the current world. */
let core
/** The current Core process, or its start. A test can stop it and start its successor. */
let running
let restart
/** Lets time pass while Core is down. */
let skip
/** The settings of the next Core process in the current world. */
let overrides
const password = 'synthetic password fixture'
const players = new Map()

function openWorld() {
  env = database({ after: run => { cleanup = run } }, origin)
  core = env.then(startCore)
}

async function startCore(value) {
  // Long flights pass in downtime, and moving the clock widens its measured uncertainty.
  overrides = { visibility: wholeZone, simulation: { ...settings.simulation, tickDebt: 2 * 3600 * 60 },
    clock: { ...settings.clock, maxSampleAgeMs: 30_000, maxUncertaintyMs: 30_000 } }
  const entry = await entryPoint(value, overrides, { advancing: true })
  running = entry.start()
  await running
  restart = entry.start
  skip = entry.skip
  return entry.port
}
openWorld()

/** Replace the world by an empty one with its own database. The landing zone holds 16 Scouts, fewer than all tests need. */
async function freshWorld() {
  await core
  await cleanup()
  players.clear()
  openWorld()
  await core
}

function player(name) {
  if (!players.has(name)) players.set(name, { account: env.then(value => value.account(name)),
    network: { delayMs: 0, jitterMs: 0, reorder: 'none' } })
  return players.get(name)
}

const cookies = request => Object.fromEntries((request.headers.cookie ?? '').split('; ').map(entry => entry.split('=')))

async function body(request) {
  let text = ''
  for await (const chunk of request) text += chunk
  return JSON.parse(text)
}

/** Give an account a password, so that a browser can sign in like a person does. */
async function openAccount(name) {
  const { id } = await player(name).account
  const passwordHash = await hashNewPassword(password, async () => 'A'.repeat(35) + ':0')
  await (await env).db.collection('accounts').updateOne({ _id: id }, { $set: { passwordHash } })
}

/** While Core is down, let a Scout that is away fall from 500 m above its own site. */
async function drop(shipId) {
  const { db } = await env
  await rewriteCheckpoint({ db, collection: name => db.collection(name) }, { edit: editEntries('ships', ships => {
    const { flight, frame } = ships.find(ship => ship.shipId === shipId), radiusM = Math.hypot(...frame.position)
    delete flight.program
    Object.assign(flight.motion, { positionM: frame.position.map(value => value * (1 + 500 / radiusM)), velocityMps: [0, 0, 0] })
  }) })
}

/** While Core is down, leave a Scout with this much free energy. */
async function charge({ shipId, freeJ }) {
  const { db } = await env
  await rewriteCheckpoint({ db, collection: name => db.collection(name) }, { edit: editEntries('scheduler', entries => {
    entries.find(entry => entry.shipId === shipId).machines.power.freeQ = freeJ * 60
  }) })
}

/** While Core is down, leave a piece of carried or worn gear with this much durability. */
async function wearGear({ gearId, remaining }) {
  const { db } = await env
  const { matchedCount } = await db.collection('characters').updateOne({ 'carried.inventory.equipment.instances.id': gearId },
    { $set: { 'carried.inventory.equipment.instances.$.remaining': remaining } })
  if (matchedCount !== 1) throw Error('Unknown gear')
}

/** While Core is down, stop the turn of the wreck in orbit, as stabilizers do. */
async function steadyWreck() {
  const { db } = await env
  await rewriteCheckpoint({ db, collection: name => db.collection(name) }, { edit: chunks => chunks.map(chunk => {
    if (chunk.kind !== 'ships') return chunk
    const { wrecks, ...rest } = JSON.parse(Buffer.from(chunk.payload, 'base64').toString())
    for (const { flight } of wrecks) delete flight.spin
    return { ...chunk, payload: Buffer.from(JSON.stringify({ ...rest, wrecks })).toString('base64') }
  }) })
}

/** Restart Core with all approved planets. From now on new characters begin in this region. */
async function startIn(regionId) {
  await setServer({ online: false })
  await addPlanets((await env).db)
  overrides.simulation.regions = 4
  overrides.startingRegions = [regionId]
  await setServer({ online: true })
}

/** Stop or start Core, open a `fresh` world, let new characters begin on another planet with `startIn`, let a ship fall, set its energy, wear gear, steady the wreck, or move the clock: `advanceS` while Core runs, `skipS` while it is down. */
async function setServer({ online, advanceS, skipS, dropShip, charge: energy, wearGear: gear, steadyWreck: steady, fresh, startIn: regionId }) {
  if (fresh) return freshWorld()
  if (regionId) return startIn(regionId)
  if (dropShip) return drop(dropShip)
  if (energy) return charge(energy)
  if (gear) return wearGear(gear)
  if (steady) return steadyWreck()
  if (skipS) skip(skipS)
  if (advanceS) return void await (await running).advance(advanceS)
  if (online === undefined) return
  const { child, exited } = await running
  if (online) return void await (running = restart())
  child.kill('SIGTERM')
  await exited
}

async function toCore(request, response) {
  const upstream = forward({ host: '127.0.0.1', port: await core, path: request.url, method: request.method,
    headers: { ...request.headers, 'x-forwarded-proto': 'https', 'x-forwarded-for': request.socket.remoteAddress } }, reply => {
    response.writeHead(reply.statusCode, reply.headers)
    reply.pipe(response)
  })
  upstream.on('error', () => response.headersSent ? response.destroy() : response.writeHead(502).end())
  request.pipe(upstream)
}

async function serve(request, response) {
  const [, area, name] = request.url.split('?')[0].split('/')
  if (area === 'ready') return void response.end(String(await core))
  if (area === 'session') {
    const token = await (await player(name).account).login()
    response.writeHead(302, { Location: '/tests/gameplay-transport.html', 'Set-Cookie': [
      `__Host-salimon-access=${token}; Path=/; Secure; HttpOnly; SameSite=Strict`, `harness-player=${name}; Path=/; SameSite=Strict`] })
    return void response.end()
  }
  if (area === 'network' && request.method === 'POST') {
    Object.assign(player(name).network, await body(request))
    return void response.end()
  }
  if (area === 'account' && request.method === 'POST') {
    await openAccount(name)
    response.writeHead(201, { 'Content-Type': 'application/json', 'Set-Cookie': `harness-player=${name}; Path=/; SameSite=Strict` })
    return void response.end(JSON.stringify({ identifier: name, password }))
  }
  if (area === 'server' && request.method === 'POST') {
    await setServer(await body(request))
    return void response.end()
  }
  if (area === 'csp-report' && trial) {
    const { 'csp-report': report } = await body(request)
    console.error('CSP report', report['effective-directive'], report['blocked-uri'], report['source-file'] ?? '')
    return void response.end()
  }
  if (area === 'api') return toCore(request, response)
  const path = request.url.split('?')[0]
  const file = resolve(root, '.' + (path === '/' ? '/index.html' : path))
  if (!file.startsWith(root + sep)) return void response.writeHead(404).end()
  let type = types[extname(file)] ?? 'application/octet-stream'
  let content = await readFile(file).catch(() => null)
  if (!content && !extname(file)) {
    // A route of the single-page client, as its web server answers it.
    type = types['.html']
    content = await readFile(join(root, 'index.html')).catch(() => null)
  }
  response.writeHead(content ? 200 : 404, { ...await headers, 'Content-Type': type }).end(content)
}

/** Delay messages in one direction. TCP keeps their order, so only a profile breaks it:
 * `down` lets every snapshot arrive on its own schedule and `up` swaps two consecutive commands. */
function lane(network, direction, deliver) {
  let seed = 1
  let ordered = Promise.resolve()
  let held
  const random = () => (seed = seed * 48_271 % 2_147_483_647) / 2_147_483_647
  function schedule(action) {
    const due = performance.now() + network.delayMs + network.jitterMs * random()
    const arrive = () => delay(Math.max(0, due - performance.now())).then(action)
    if (direction === 'down' && network.reorder === 'down') void arrive()
    else ordered = ordered.then(arrive)
  }
  return {
    schedule,
    send(data) {
      if (direction === 'up' && network.reorder === 'up' && !held) { held = data; return }
      schedule(() => deliver(data))
      if (held) {
        const earlier = held
        held = undefined
        schedule(() => deliver(earlier))
      }
    },
  }
}

/** Core accepts only an HTTPS client origin, so the ingress ends TLS with a throwaway certificate. */
function certificate() {
  const directory = mkdtempSync(join(tmpdir(), 'salimon-ingress-'))
  const [key, cert] = [join(directory, 'key.pem'), join(directory, 'cert.pem')]
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=127.0.0.1',
      '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', key, '-out', cert], { stdio: 'ignore' })
    return { key: readFileSync(key), cert: readFileSync(cert) }
  } finally { rmSync(directory, { recursive: true, force: true }) }
}

const server = createServer(certificate(), (request, response) => {
  serve(request, response).catch(error => { console.error(error); response.writeHead(500).end() })
})
const browsers = new WebSocket.Server({ noServer: true, handleProtocols: () => gameplaySubprotocol })
server.on('upgrade', async (request, socket, head) => {
  socket.on('error', () => socket.destroy())
  const { network } = player(cookies(request)['harness-player'])
  const upstream = new WebSocket(`ws://127.0.0.1:${await core}${request.url}`, network.subprotocol ?? request.headers['sec-websocket-protocol'], {
    headers: { Origin: request.headers.origin, Cookie: request.headers.cookie, 'X-Forwarded-Proto': 'https' } })
  const early = []
  const keep = data => early.push(data)
  upstream.on('message', keep)
  upstream.on('error', () => socket.destroy())
  upstream.on('open', () => browsers.handleUpgrade(request, socket, head, browser => {
    const down = lane(network, 'down', data => browser.send(network.catalogRevision
      ? data.toString().replace(/"catalogRevision":"[^"]*"/, `"catalogRevision":"${network.catalogRevision}"`) : data.toString()))
    const up = lane(network, 'up', data => { if (upstream.readyState === WebSocket.OPEN) upstream.send(data.toString()) })
    upstream.off('message', keep)
    for (const data of early) down.send(data)
    upstream.on('message', down.send)
    upstream.on('close', (code, reason) => down.schedule(() => browser.close(code === 1006 ? 1011 : code, reason)))
    browser.on('message', up.send)
    browser.on('close', () => upstream.terminate())
    browser.on('error', () => browser.terminate())
  }))
})

process.once('SIGTERM', async () => {
  server.closeAllConnections()
  server.close()
  for (const browser of browsers.clients) browser.terminate()
  try { await cleanup?.() } finally { process.exit() }
})
core.then(() => server.listen(port, '127.0.0.1'), async error => {
  console.error(error)
  await cleanup?.()
  process.exit(1)
})
