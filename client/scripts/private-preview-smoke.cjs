// Run against a client built with VITE_B1_PREVIEW_API_ORIGIN=https://127.0.0.1:27401
// and compiled Core. Requires openssl and the disposable replica used by Core API tests.
const assert = require('node:assert/strict')
const { execFileSync, spawn } = require('node:child_process')
const { generateKeyPairSync, randomBytes, randomUUID } = require('node:crypto')
const { once } = require('node:events')
const { mkdtemp, writeFile, readFile, rm } = require('node:fs/promises')
const { createServer: httpsServer } = require('node:https')
const { request } = require('node:http')
const { createServer } = require('node:net')
const { join, resolve, extname } = require('node:path')
const { tmpdir } = require('node:os')
const { chromium, expect } = require('@playwright/test')
const { localAuthMongoUri } = require('../../core/test/local-auth-mongo.cjs')
const { openAccountRepository } = require('../../core/dist/accounts/repository')
const { MongoClient } = require('../../core/node_modules/mongodb')

const origin = 'https://127.0.0.1:27401'
const mime = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' }

async function openPort() {
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address()
  await new Promise(resolve => server.close(resolve))
  return port
}

async function main() {
  const directory = await mkdtemp(join(tmpdir(), 'private-preview-'))
  const uri = localAuthMongoUri()
  const database = 'b1_preview_' + randomUUID().replaceAll('-', '')
  const mongo = new MongoClient(uri, { serverSelectionTimeoutMS: 3000 })
  let child, browser, proxy
  try {
    const keys = generateKeyPairSync('rsa', { modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } })
    const port = await openPort()
    const env = { NODE_ENV: 'test', PORT: String(port), API_PUBLIC_URL: origin, CLIENT_PUBLIC_URL: origin, AUTH_ENABLED: 'true',
      AUTH_TRUSTED_PROXY_IPS: '127.0.0.1', MONGODB_URI: uri, MONGODB_DATABASE: database,
      AUTH_JWT_KEY_ID: 'fixture-key', AUTH_JWT_PRIVATE_KEY: keys.privateKey,
      AUTH_JWT_PUBLIC_KEYS: JSON.stringify([['fixture-key', keys.publicKey]]), MAIL_PROVIDER: 'ses',
      GOOGLE_CLIENT_ID: 'fixture-app', GOOGLE_CLIENT_SECRET: 'fixture-secret',
      GOOGLE_REDIRECT_URI: origin + '/api/v1/auth/google/callback', TURNSTILE_SECRET_KEY: 'fixture-turnstile',
      TERMS_VERSION: 'fixture-terms', PRIVACY_POLICY_VERSION: 'fixture-privacy' }
    for (const name of ['AUTH_ABUSE_KEY', 'AUTH_CSRF_KEY', 'AUTH_OIDC_FLOW_KEY', 'MAIL_PAYLOAD_KEY', 'MAIL_SUPPRESSION_KEY']) {
      env[name] = randomBytes(32).toString('base64')
    }
    const repository = await openAccountRepository({ mongodbUri: uri, mongodbDatabase: database })
    try { await repository.applyIndexes() } finally { await repository.close() }
    const preload = join(directory, 'providers.cjs')
    await writeFile(preload, `
      globalThis.fetch = async (url, options) => {
        if (url === 'https://challenges.cloudflare.com/turnstile/v0/siteverify' && options.body.get('response') === 'fixture-captcha') {
          return Response.json({success:true,hostname:'127.0.0.1',action:'register',challenge_ts:new Date().toISOString()})
        }
        if (new URL(url).origin === 'https://api.pwnedpasswords.com') return new Response('A'.repeat(35) + ':0')
        throw Error('Unexpected external fixture request')
      }
    `)
    child = spawn(process.execPath, ['--require', preload, resolve(__dirname, '../../core/dist/main.js')], {
      env, stdio: ['ignore', 'pipe', 'pipe'],
    })
    child.stderr.resume()
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Compiled Core did not start')), 12000)
      child.once('exit', code => { clearTimeout(timer); reject(Error(`Compiled Core exited (${code})`)) })
      child.stdout.on('data', chunk => {
        if (chunk.toString().includes('core.listening')) { clearTimeout(timer); resolve() }
      })
    })
    const certificate = join(directory, 'cert.pem')
    const privateKey = join(directory, 'key.pem')
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=127.0.0.1', '-days', '1',
      '-keyout', privateKey, '-out', certificate], { stdio: 'ignore' })
    const root = resolve(__dirname, '../dist')
    proxy = httpsServer({ cert: await readFile(certificate), key: await readFile(privateKey) }, async (req, res) => {
      const path = new URL(req.url, origin).pathname
      if (path.startsWith('/api/v1/')) {
        const upstream = request({ host: '127.0.0.1', port, path: req.url, method: req.method,
          headers: { ...req.headers, 'x-forwarded-proto': 'https', 'x-forwarded-for': '127.0.0.1' } }, response => {
          res.writeHead(response.statusCode, response.headers)
          response.pipe(res)
        })
        upstream.on('error', () => { res.writeHead(503); res.end() })
        req.pipe(upstream)
        return
      }
      try {
        const file = path.startsWith('/assets/') ? resolve(root, '.' + path) : join(root, 'index.html')
        if (!file.startsWith(root + '/')) { res.writeHead(404); res.end(); return }
        res.setHeader('content-type', mime[extname(file)] ?? 'application/octet-stream')
        res.end(await readFile(file))
      } catch { res.writeHead(404); res.end() }
    })
    proxy.listen(27401, '127.0.0.1')
    await once(proxy, 'listening')

    browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined })
    const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 760 } })
    const password = 'A fixture-only long passphrase'
    const seed = await context.request.post(origin + '/api/v1/auth/register', { headers: { origin },
      data: { username: 'FixturePilot', email: 'fixture@example.invalid', password, captcha: 'fixture-captcha',
        termsVersion: env.TERMS_VERSION, privacyVersion: env.PRIVACY_POLICY_VERSION } })
    assert.equal(seed.status(), 202)
    const page = await context.newPage()
    await page.goto(origin + '/account-preview')
    await page.getByLabel('Username or email').fill('FixturePilot')
    await page.getByLabel('Password', { exact: true }).fill(password)
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'FixturePilot' })).toBeVisible()
    await expect(page.getByText('Your account is eligible for gameplay.')).toBeVisible()
    await page.getByRole('button', { name: 'View sessions' }).click()
    await expect(page.getByRole('button', { name: 'Revoke current session' })).toBeVisible()
    const sessionCookies = await context.cookies(origin)
    assert.equal(sessionCookies.length, 2)
    assert.ok(sessionCookies.every(cookie => cookie.httpOnly && cookie.secure && cookie.sameSite === 'Strict'))
    const access = sessionCookies.find(cookie => cookie.value.split('.').length === 3)
    assert.ok(access)
    await context.clearCookies({ name: access.name })
    await page.reload()
    await expect(page.getByRole('heading', { name: 'FixturePilot' })).toBeVisible()
    assert.equal((await context.cookies(origin)).length, 2)
    await mongo.db(database).collection('accounts').updateOne({ usernameKey: 'fixturepilot' },
      { $set: { verificationDeadline: new Date(Date.now() - 1000) } })
    await page.getByRole('button', { name: 'Check session' }).click()
    await expect(page.getByText('Gameplay access is unavailable for this account.')).toBeVisible()
    await page.getByRole('button', { name: 'View sessions' }).click()
    if (process.env.PREVIEW_CAPTURE_PATH) await page.screenshot({ path: process.env.PREVIEW_CAPTURE_PATH })
    await page.getByRole('button', { name: 'Revoke current session' }).click()
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
    await page.getByRole('combobox').selectOption({ label: 'Request password reset' })
    await page.getByLabel('Email', { exact: true }).fill('fixture@example.invalid')
    await page.getByRole('button', { name: 'Request password reset' }).click()
    await expect(page.getByText('If the request can be completed, further instructions will be sent.')).toBeVisible()
    const exited = once(child, 'exit')
    child.kill()
    await exited
    await page.reload()
    await expect(page.getByText('The account service is unavailable.')).toBeVisible()
    console.log('Compiled Core browser pass: login, HTTP-only cookies, rotation, expired grace, sessions, revocation, recovery request and outage')
  } finally {
    await browser?.close()
    if (proxy?.listening) await new Promise(resolve => proxy.close(resolve))
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit')
      child.kill()
      await exited
    }
    try { await mongo.db(database).dropDatabase() } finally {
      await mongo.close()
      await rm(directory, { recursive: true, force: true })
    }
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
