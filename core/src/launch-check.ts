import { request as requestHttp } from 'node:http'
import { request as requestHttps } from 'node:https'
import { gameplayPath, gameplaySubprotocol } from './gameplay-network/protocol'

/** Check a hosted Core and client from outside, before anybody plays on them. It only reads, signs nobody in and prints no secret.
 * Usage: node dist/launch-check.js https://core.example.test https://example.test
 * `LAUNCH_CLIENT_AUTH=user:password` opens a client behind a password. */

interface Reply { readonly status: number; readonly headers: Readonly<Record<string, string | string[] | undefined>>; readonly body: string }
export type Send = (url: string, headers?: Readonly<Record<string, string>>) => Promise<Reply>
export interface Finding { readonly level: 'ok' | 'warning' | 'failed'; readonly text: string }

const mostBytes = 20_000_000

export const send: Send = (url, headers = {}) => new Promise((resolve, reject) => {
  const start = url.startsWith('https:') ? requestHttps : requestHttp
  const request = start(url, { headers, signal: AbortSignal.timeout(15_000) }, response => {
    let body = ''
    response.setEncoding('utf8').on('data', (part: string) => {
      body += part
      if (body.length > mostBytes) request.destroy(Error('The answer is too long'))
    }).on('end', () => resolve({ status: response.statusCode!, headers: response.headers, body })).on('error', reject)
  })
  request.on('upgrade', (response, socket) => {
    socket.destroy()
    resolve({ status: response.statusCode!, headers: response.headers, body: '' })
  })
  request.on('error', reject).end()
})

function originOf(value: string | undefined) {
  const url = new URL(value ?? '')
  if (!['https:', 'http:'].includes(url.protocol) || url.pathname !== '/' || url.search || url.username) throw Error('An address is only a scheme and a name, like https://example.test')
  return url
}

export async function checkLaunch(coreAddress: string, clientAddress: string, { send: ask = send, clientAuth }: { readonly send?: Send; readonly clientAuth?: string } = {}): Promise<Finding[]> {
  const findings: Finding[] = [], core = originOf(coreAddress), client = originOf(clientAddress)
  const report = (level: Finding['level'], text: string) => { findings.push({ level, text }) }
  const expect = (passed: boolean, good: string, bad: string) => report(passed ? 'ok' : 'failed', passed ? good : bad)
  /** An address that does not answer is one finding and stops only its own checks. */
  async function reach(url: string, headers?: Readonly<Record<string, string>>) {
    try { return await ask(url, headers) } catch (error) {
      report('failed', `${url} does not answer: ${error instanceof Error ? (error as NodeJS.ErrnoException).code ?? error.message : 'unknown error'}`)
      return undefined
    }
  }
  const api = (path: string) => core.origin + '/api/v1' + path
  const parent = ({ hostname }: URL) => hostname.split('.').slice(-2).join('.')

  expect(core.protocol === 'https:' && client.protocol === 'https:', 'Both addresses use HTTPS', 'Both addresses have to use HTTPS, or nobody can sign in')
  expect(parent(core) === parent(client), 'Core and the client share a domain', 'Core and the client need one domain, or browsers do not send the sign-in cookie')

  const ready = await reach(api('/health/ready'), { origin: client.origin })
  if (ready) {
    expect(ready.status === 200, 'Core is ready', `Core is not ready: ${ready.status} ${ready.body.slice(0, 200)}`)
    expect(ready.headers['access-control-allow-origin'] === client.origin, 'Core accepts the client', 'Core refuses the client. Set CLIENT_PUBLIC_URL and CORS_ALLOWED_ORIGINS to its address')
    const foreign = await reach(api('/health/ready'), { origin: 'https://another-site.invalid' })
    if (foreign) expect(!foreign.headers['access-control-allow-origin'], 'Core refuses other sites', 'Core accepts other sites. Correct CORS_ALLOWED_ORIGINS')

    const me = await reach(api('/auth/me'), { origin: client.origin })
    if (me) expect(me.status === 401, 'Sign-in is on', me.status === 404 ? 'Sign-in is off. Set AUTH_ENABLED' :
      me.status === 403 ? 'Core does not trust the proxy. Correct AUTH_TRUSTED_PROXY_IPS' : `Sign-in answers ${me.status} instead of 401`)

    const upgrade = (origin: string) => reach(core.origin + gameplayPath, { origin, connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13',
      'sec-websocket-key': Buffer.alloc(16).toString('base64'), 'sec-websocket-protocol': gameplaySubprotocol })
    const play = await upgrade(client.origin)
    // Without a cookie the last thing that Core asks for is the session.
    if (play) expect(play.status === 401, 'The game connection reaches Core and asks for a sign-in', play.status === 503 ? 'The world is not running' :
      play.status === 404 ? 'The game is off, or the proxy does not pass on WebSockets. Set GAMEPLAY_ENABLED' :
      play.status === 403 ? 'Core refuses the game connection. Check AUTH_TRUSTED_PROXY_IPS and CORS_ALLOWED_ORIGINS' : `The game connection answers ${play.status} instead of 401`)
    const elsewhere = await upgrade('https://another-site.invalid')
    if (elsewhere) expect(elsewhere.status === 403, 'The game connection refuses other sites', `The game connection answers other sites with ${elsewhere.status} instead of 403`)
  }

  const open = await reach(client.origin + '/')
  if (!open) return findings
  if (open.status === 200) report('warning', 'Anybody can open the client and register. Put a password on it until the public launch')
  else expect(open.status === 401, 'The client asks for a password', `The client answers ${open.status}`)
  const headers: Record<string, string> = clientAuth === undefined ? {} : { authorization: 'Basic ' + Buffer.from(clientAuth).toString('base64') }
  const page = open.status === 401 && clientAuth !== undefined ? await reach(client.origin + '/', headers) : open
  if (page?.status !== 200) {
    if (page?.status === 401) report(clientAuth === undefined ? 'warning' : 'failed', clientAuth === undefined ? 'The client was not compared with Core. Set LAUNCH_CLIENT_AUTH=user:password for that' : 'The client refuses LAUNCH_CLIENT_AUTH')
    return findings
  }
  let code = ''
  for (const [, path] of page.body.matchAll(/<script[^>]+src="(\/[^"/][^"]*\.js)"/g)) code += (await reach(client.origin + path, headers))?.body ?? ''
  expect(code.includes(core.origin), 'The client was built for this Core', 'The client was not built for this Core. Build it again with VITE_ONLINE_API_ORIGIN')
  // This program comes with Core, so it only knows the version of the deployed Core when it runs inside its container.
  expect(code.includes(gameplaySubprotocol), `The client speaks ${gameplaySubprotocol}, like this version of Core`, `The client does not speak ${gameplaySubprotocol}. Deploy it from the same commit as Core`)
  return findings
}

if (require.main === module) {
  const [core = '', client = ''] = process.argv.slice(2), clientAuth = process.env.LAUNCH_CLIENT_AUTH
  checkLaunch(core, client, clientAuth ? { clientAuth } : {}).then(findings => {
    process.stdout.write(`${new Date().toISOString()} ${core} ${client}\n` + findings.map(({ level, text }) => `${level.padEnd(7)} ${text}\n`).join(''))
    if (findings.some(({ level }) => level === 'failed')) process.exitCode = 1
  }, (error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : 'The check failed'}\nUsage: node dist/launch-check.js https://core.example.test https://example.test\n`)
    process.exitCode = 1
  })
}
