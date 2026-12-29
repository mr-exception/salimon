import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { deployedHeaders, nginxHeaders, securityHeaders } from './security-headers.ts'

const core = 'https://core.example.test'
const policyOf = (headers: ReturnType<typeof securityHeaders>) => Object.fromEntries(new Map(headers).get('Content-Security-Policy')!
  .split('; ').map(directive => [directive.split(' ')[0]!, directive.split(' ').slice(1)]))

test('the policy names exactly the sources that this build needs', () => {
  const policy = policyOf(deployedHeaders({ VITE_ONLINE_API_ORIGIN: core + '/', VITE_B1_PREVIEW_API_ORIGIN: core, VITE_B1_TURNSTILE_SITE_KEY: 'key' }))
  assert.deepEqual(policy['connect-src'], ["'self'", core, 'wss://core.example.test'])
  assert.deepEqual(policy['script-src'], ["'self'", 'https://challenges.cloudflare.com'])
  assert.deepEqual(policy['frame-src'], ['https://challenges.cloudflare.com'])
  assert.deepEqual([policy['default-src'], policy['frame-ancestors'], policy['base-uri']], [["'none'"], ["'none'"], ["'none'"]])
  const sources = Object.values(policy).flat()
  for (const source of sources) assert.doesNotMatch(source, /unsafe|\*|^https:$|^wss:$|data:|google/)
  // A build without the widget allows no foreign code at all.
  const plain = policyOf(deployedHeaders({ VITE_ONLINE_API_ORIGIN: core }))
  assert.deepEqual([plain['script-src'], plain['frame-src']], [["'self'"], undefined])
})

test('only an exact HTTPS origin reaches the policy', () => {
  for (const origin of ['http://core.example.test', core + '/path', core + '; script-src *', core + ' https://evil.example', 'https://*.example.test', 'https://core"x', '*', ' ' + core]) {
    assert.throws(() => deployedHeaders({ VITE_ONLINE_API_ORIGIN: origin }), /exact HTTPS origin/, origin)
  }
  assert.throws(() => deployedHeaders({}), /exact HTTPS origin/)
  assert.throws(() => deployedHeaders({ VITE_ONLINE_API_ORIGIN: core, CLIENT_CSP_MODE: 'off' }), /CLIENT_CSP_MODE/)
})

test('a trial only reports, and the other headers stay', () => {
  const trial = new Map(deployedHeaders({ VITE_ONLINE_API_ORIGIN: core, CLIENT_CSP_MODE: 'report-only' }))
  assert.equal(trial.has('Content-Security-Policy'), false)
  assert.equal(trial.has('Content-Security-Policy-Report-Only'), true)
  assert.equal(trial.get('X-Frame-Options'), 'DENY')
})

test('every Nginx location that adds a header repeats the common ones', () => {
  const lines = nginxHeaders(deployedHeaders({ VITE_ONLINE_API_ORIGIN: core })).trim().split('\n')
  assert.equal(lines.length, 5)
  for (const line of lines) assert.match(line, /^add_header [A-Za-z-]+ "[^"$]+" always;$/)
  const conf = readFileSync(new URL('../../docker/nginx.conf', import.meta.url), 'utf8'), include = 'include /etc/nginx/security-headers.conf;'
  assert.ok(conf.slice(0, conf.indexOf('location /')).includes(include))
  // Nginx drops the inherited headers wherever a location has one of its own.
  for (const [block] of conf.matchAll(/location [^{]*\{[^}]*\}/g)) if (block.includes('add_header')) assert.ok(block.includes(include), block)
  assert.doesNotMatch(conf, /Strict-Transport-Security/)
})
