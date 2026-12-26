const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const { createServer } = require('node:http')
const { join } = require('node:path')
const { test } = require('node:test')
const { gameplaySubprotocol } = require('../dist/gameplay-network/protocol')
const { checkLaunch, send } = require('../dist/launch-check')

const core = 'https://core.example.test', client = 'https://example.test'
const page = '<script type="module" crossorigin src="/assets/index-1.js"></script>', built = `"${core}" "${gameplaySubprotocol}"`
/** A healthy private launch, with some answers replaced. */
function hosted(replaced = {}) {
  const usual = (url, { origin, authorization, upgrade } = {}) => {
    if (upgrade) return { status: origin === client ? 401 : 403 }
    if (url.endsWith('/auth/me')) return { status: 401 }
    if (url.startsWith(core)) return { status: 200, headers: origin === client ? { 'access-control-allow-origin': client } : {}, body: '{"status":"ready"}' }
    if (authorization !== 'Basic ' + Buffer.from('me:secret').toString('base64')) return { status: 401 }
    return { status: 200, body: url.endsWith('.js') ? built : page }
  }
  return async (url, headers = {}) => ({ headers: {}, body: '', ...usual(url, headers), ...await Object.entries(replaced).find(([part]) => (headers.upgrade ? 'game ' + headers.origin : url).includes(part))?.[1] })
}
const check = async (replaced, clientAuth = 'me:secret', addresses = [core, client]) => {
  const findings = await checkLaunch(...addresses, { send: hosted(replaced), ...(clientAuth && { clientAuth }) })
  return findings.filter(({ level }) => level !== 'ok').map(({ level, text }) => level + ' ' + text).join('\n')
}

test('a private launch that is set up right has nothing to report', async () => {
  assert.equal(await check(), '')
  assert.match(await check({}, null), /^warning .*LAUNCH_CLIENT_AUTH/)
})

test('each mistake is named with the setting that corrects it', async () => {
  for (const [replaced, expected] of [
    [{ '/health/ready': { status: 503, body: '{"simulation":"unavailable"}' } }, /not ready: 503 .*simulation/],
    [{ '/health/ready': { headers: {} } }, /refuses the client.*CORS_ALLOWED_ORIGINS/],
    [{ '/health/ready': { headers: { 'access-control-allow-origin': client } } }, /accepts other sites/],
    [{ '/auth/me': { status: 404 } }, /AUTH_ENABLED/], [{ '/auth/me': { status: 403 } }, /AUTH_TRUSTED_PROXY_IPS/],
    [{ ['game ' + client]: { status: 404 } }, /GAMEPLAY_ENABLED/], [{ ['game ' + client]: { status: 503 } }, /world is not running/],
    [{ 'game https://another': { status: 401 } }, /other sites with 401/],
    [{ '.js': { body: gameplaySubprotocol } }, /not built for this Core/], [{ '.js': { body: core + ' salimon.gameplay.v1"' } }, /same commit/],
    [{ [client + '/']: { status: 200, body: page } }, /^warning Anybody can open/],
  ]) assert.match(await check(replaced), expected)
  assert.match(await check({}, 'me:wrong'), /refuses LAUNCH_CLIENT_AUTH/)
  assert.match(await check({}, null, ['http://core.example.test', client]), /HTTPS/)
  assert.match(await check({}, null, [core, 'https://elsewhere.test']), /one domain/)
  await assert.rejects(check({}, null, [core + '/api', client]), /only a scheme and a name/)
})

test('an address that does not answer is reported, and an upgrade is read like any answer', async t => {
  const server = createServer((_, response) => response.end('there'))
  server.on('upgrade', (_, socket) => socket.end('HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n'))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const here = 'http://127.0.0.1:' + server.address().port
  assert.deepEqual(await send(here + '/').then(({ status, body }) => [status, body]), [200, 'there'])
  assert.equal((await send(here + '/', { connection: 'Upgrade', upgrade: 'websocket' })).status, 401)
  const child = spawn(process.execPath, [join(__dirname, '../dist/launch-check.js'), 'http://127.0.0.1:1', here], { env: {} })
  let output = ''
  child.stdout.on('data', data => { output += data })
  assert.deepEqual(await once(child, 'close'), [1, null])
  assert.match(output, /failed {2}http:\/\/127\.0\.0\.1:1\/api\/v1\/health\/ready does not answer: ECONNREFUSED/)
  assert.match(output, /warning Anybody can open/)
})
