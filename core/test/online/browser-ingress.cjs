/** Loopback HTTPS ingress for the built browser harness: compiled Core, disposable accounts and an adverse network.
 * Usage: node test/online/browser-ingress.cjs <built harness directory> <port> */
const { execFileSync } = require('node:child_process')
const { mkdtempSync, readFileSync, rmSync } = require('node:fs')
const { readFile } = require('node:fs/promises')
const { createServer } = require('node:https')
const { tmpdir } = require('node:os')
const { extname, join, resolve, sep } = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const WebSocket = require('ws')
const { gameplayPath, gameplaySubprotocol } = require('../../dist/gameplay-network/protocol')
const { database, entryPoint, wholeZone } = require('./fixture.cjs')

const root = resolve(process.argv[2])
const port = Number(process.argv[3])
const origin = 'https://127.0.0.1:' + port
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }

let cleanup = async () => {}
const env = database({ after: run => { cleanup = run } }, origin)
const core = env.then(async value => {
  const entry = await entryPoint(value, { visibility: wholeZone })
  await entry.start()
  return entry.port
})
const players = new Map()

function player(name) {
  if (!players.has(name)) players.set(name, { account: env.then(value => value.account(name)),
    network: { delayMs: 0, jitterMs: 0, reorder: 'none' } })
  return players.get(name)
}

const cookies = request => Object.fromEntries((request.headers.cookie ?? '').split('; ').map(entry => entry.split('=')))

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
    let body = ''
    for await (const chunk of request) body += chunk
    Object.assign(player(name).network, JSON.parse(body))
    return void response.end()
  }
  const file = resolve(root, '.' + request.url.split('?')[0])
  if (!file.startsWith(root + sep)) return void response.writeHead(404).end()
  const content = await readFile(file).catch(() => null)
  response.writeHead(content ? 200 : 404, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream' }).end(content)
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
  const upstream = new WebSocket(`ws://127.0.0.1:${await core}${request.url}`, request.headers['sec-websocket-protocol'], {
    headers: { Origin: request.headers.origin, Cookie: request.headers.cookie, 'X-Forwarded-Proto': 'https' } })
  const early = []
  const keep = data => early.push(data)
  upstream.on('message', keep)
  upstream.on('error', () => socket.destroy())
  upstream.on('open', () => browsers.handleUpgrade(request, socket, head, browser => {
    const down = lane(network, 'down', data => browser.send(data.toString()))
    const up = lane(network, 'up', data => { if (upstream.readyState === WebSocket.OPEN) upstream.send(data.toString()) })
    upstream.off('message', keep)
    for (const data of early) down.send(data)
    upstream.on('message', down.send)
    upstream.on('close', code => down.schedule(() => browser.close(code === 1006 ? 1011 : code)))
    browser.on('message', up.send)
    browser.on('close', () => upstream.terminate())
    browser.on('error', () => browser.terminate())
  }))
})

process.once('SIGTERM', async () => {
  server.closeAllConnections()
  server.close()
  for (const browser of browsers.clients) browser.terminate()
  try { await cleanup() } finally { process.exit() }
})
core.then(() => server.listen(port, '127.0.0.1'), async error => {
  console.error(error)
  await cleanup()
  process.exit(1)
})
