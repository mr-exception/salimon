// Check the answers of a running client: node scripts/check-client-headers.mjs http://127.0.0.1:8080 https://core.example.invalid
// With HTTPS it also reports the HSTS header, which belongs to the proxy in front.
const [address, core] = process.argv.slice(2)
if (!address || !core) throw Error('Name the address of the client and the origin of Core')
const problems = []
const expect = (ok, path, message) => { if (!ok) problems.push(`${path}: ${message}`) }
const page = await (await fetch(new URL('/', address))).text()
const script = /src="(\/assets\/[^"]+\.js)"/.exec(page)?.[1] ?? '/assets/unknown.js'
const common = { 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()' }
for (const [path, status, cache] of [['/', 200, 'no-cache'], ['/index.html', 200, 'no-cache'], ['/some/route', 200, 'no-cache'], ['/terms', 200, 'no-cache'],
  ['/privacy/', 200, 'no-cache'], ['/about.html', 200, null], ['/favicon.ico', 200, null], [script, 200, 'public, max-age=31536000, immutable'], ['/assets/missing.js', 404, null]]) {
  const { status: answered, headers } = await fetch(new URL(path, address))
  expect(answered === status, path, `answered ${answered} instead of ${status}`)
  expect(headers.get('cache-control') === cache, path, `Cache-Control is ${headers.get('cache-control')}`)
  // Two owners of one header would show here as a list.
  for (const [name, value] of Object.entries(common)) expect(headers.get(name) === value, path, `${name} is ${headers.get(name)}`)
  const policy = headers.get('content-security-policy') ?? ''
  expect(policy.startsWith("default-src 'none'; script-src 'self'") && policy.endsWith("frame-ancestors 'none'") && !policy.includes(','), path, `Content-Security-Policy is ${policy}`)
  expect(policy.includes(`connect-src 'self' ${core} ${core.replace(/^https:/, 'wss:')};`), path, 'the policy names another Core')
  if (path === '/' && address.startsWith('https:')) console.log('Strict-Transport-Security:', headers.get('strict-transport-security') ?? 'missing')
}
for (const problem of problems) console.error(problem)
if (problems.length) process.exitCode = 1
else console.log('The client sends the expected headers.')
