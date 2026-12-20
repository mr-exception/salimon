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
const { createOutbox } = require('../../core/dist/mail/outbox')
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
  const providerFlow = join(directory, 'google-flow.json')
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
      const {readFileSync}=require('node:fs')
      const {createPublicKey,createHash}=require('node:crypto')
      const jwt=require(${JSON.stringify(require.resolve('../../core/node_modules/jsonwebtoken'))})
      const jwtKey=${JSON.stringify(keys.privateKey)}
      const mockJwk={...createPublicKey(jwtKey).export({format:'jwk'}),kid:'fixture-google',use:'sig',alg:'RS256'}
      globalThis.fetch = async (url, options) => {
        if (url === 'https://challenges.cloudflare.com/turnstile/v0/siteverify' && /^fixture-captcha-(seed|browser|oidc|login)$/.test(options.body.get('response'))) {
          return Response.json({success:true,hostname:'127.0.0.1',action:options.body.get('response').endsWith('-login')?'login':options.body.get('response').endsWith('-oidc')?'oidc':'register',challenge_ts:new Date().toISOString()})
        }
        if (url === 'https://www.googleapis.com/oauth2/v3/certs') return Response.json({keys:[mockJwk]})
        if (url === 'https://oauth2.googleapis.com/token') {
          const flow=JSON.parse(readFileSync(${JSON.stringify(providerFlow)},'utf8'))
          const verifier=options.body.get('code_verifier')
          if (options.body.get('code') !== 'fixture-google-code' || options.body.get('redirect_uri') !== ${JSON.stringify(env.GOOGLE_REDIRECT_URI)} ||
              createHash('sha256').update(verifier).digest('base64url') !== flow.challenge) return new Response(null,{status:400})
          return Response.json({id_token:jwt.sign({nonce:flow.nonce,email:'federated@gmail.com',email_verified:true},jwtKey,
            {algorithm:'RS256',keyid:'fixture-google',issuer:'https://accounts.google.com',audience:'fixture-app',subject:flow.subject,expiresIn:60})})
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
      data: { username: 'FixturePilot', email: 'fixture@example.invalid', password, captcha: 'fixture-captcha-seed',
        termsVersion: env.TERMS_VERSION, privacyVersion: env.PRIVACY_POLICY_VERSION } })
    assert.equal(seed.status(), 202)
    await context.route('https://challenges.cloudflare.com/turnstile/**', route => route.fulfill({
      contentType: 'application/javascript',
      body: `let loginRenders=0;
        window.turnstile={
          render(el,opt){
            if(opt.action==='login'){
              loginRenders++;
              const button=document.createElement('button');
              button.type='button';
              button.textContent='Fixture verification';
              button.onclick=()=>loginRenders===2?opt['error-callback']():opt.callback('fixture-captcha-login');
              el.replaceChildren(button);
            } else opt.callback('fixture-captcha-'+(opt.action==='register'?'browser':'oidc'));
            return opt.action;
          },
          remove(id){if(id==='login') document.querySelectorAll('button').forEach(b=>{if(b.textContent==='Fixture verification')b.remove()})},
          reset(){}
        }`,
    }))
    const loginUrl = origin + '/api/v1/auth/login'
    for (let i = 0; i < 5; i++) {
      const wrong = await context.request.post(loginUrl, { headers: { origin },
        data: { identifier: 'FixturePilot', password: 'Wrong fixture password' } })
      assert.equal(wrong.status(), 401)
    }
    async function waitForAccountBackoff() {
      await expect.poll(async () => {
        const row = await mongo.db(database).collection('rate_limits').findOne({ nextEligibleAt: { $gt: new Date() } })
        return !!row
      }).toBe(false)
    }
    await waitForAccountBackoff()
    const page = await context.newPage()
    await page.goto(origin + '/account-preview')
    await page.getByLabel('Username or email').waitFor()
    await page.keyboard.press('Tab')
    await expect(page.getByLabel('Username or email')).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(page.getByLabel('Password', { exact: true })).toBeFocused()
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390)
    await page.getByLabel('Username or email').fill('FixturePilot')
    await page.getByLabel('Password', { exact: true }).fill(password)
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await expect(page.getByText('Unable to sign in. Check your credentials and try again.')).toBeVisible()
    assert.equal((await context.cookies(origin)).length, 0)
    const retry = page.getByRole('button', { name: 'Try with verification' })
    await retry.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeDisabled()
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390)
    if (process.env.CHALLENGE_CAPTURE_PATH) await page.screenshot({ path: process.env.CHALLENGE_CAPTURE_PATH })
    const cancel = page.getByRole('button', { name: 'Cancel verification' })
    await cancel.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByLabel('Password', { exact: true })).toBeFocused()
    await expect(page.getByRole('button', { name: 'Fixture verification' })).toHaveCount(0)
    await retry.click()
    await page.getByRole('button', { name: 'Fixture verification' }).click()
    await expect(page.getByText('Verification is unavailable.')).toBeVisible()
    await page.getByRole('button', { name: 'Retry verification' }).click()
    const widget = page.getByRole('button', { name: 'Fixture verification' })
    await widget.focus()
    await page.keyboard.press('Enter')
    await waitForAccountBackoff()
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
    await page.getByRole('button', { name: 'Create account', exact: true }).click()
    await page.getByLabel('New username').fill('BrowserPilot')
    await page.getByLabel('New account email').fill('browser@example.invalid')
    await page.getByLabel('New account password').fill(password)
    await page.getByRole('checkbox').check()
    await page.getByRole('button', { name: 'Register account' }).click()
    await expect(page.getByText('If registration can be completed, check your email for further instructions.')).toBeVisible()
    assert.equal(await mongo.db(database).collection('accounts').countDocuments({ usernameKey: 'browserpilot' }), 1)

    let verificationLink
    const mailRepository = await openAccountRepository({ mongodbUri: uri, mongodbDatabase: database })
    try {
      const outbox = createOutbox(mailRepository.models, Buffer.from(env.MAIL_PAYLOAD_KEY, 'base64'),
        Buffer.from(env.MAIL_SUPPRESSION_KEY, 'base64'))
      for (let i = 0; i < 10 && !verificationLink; i++) {
        const processed = await outbox.deliverNext({ async send(message) {
          if (message.to === 'browser@example.invalid') {
            verificationLink = message.text.match(/https:[^\s]+verify-email#[^\s]+/)?.[0]
          }
          return 'fixture-delivery'
        } })
        if (!processed) break
      }
    } finally { await mailRepository.close() }
    assert.equal(new URL(verificationLink).origin, origin)
    const verify = await context.newPage()
    await verify.goto(verificationLink)
    await verify.getByRole('button', { name: 'Verify email' }).click()
    await expect.poll(async () => !!(await mongo.db(database).collection('accounts')
      .findOne({ usernameKey: 'browserpilot' })).emailVerifiedAt).toBe(true)
    await verify.close()

    let failure = 'state'
    let subject = 'fixture-subject'
    await context.route('https://accounts.google.com/o/oauth2/v2/auth?**', async route => {
      const input = new URL(route.request().url())
      assert.equal(input.searchParams.get('redirect_uri'), env.GOOGLE_REDIRECT_URI)
      await writeFile(providerFlow, JSON.stringify({ subject, nonce: input.searchParams.get('nonce'), challenge: input.searchParams.get('code_challenge') }))
      const callback = new URL(env.GOOGLE_REDIRECT_URI)
      callback.searchParams.set('state', failure === 'state' ? 'x'.repeat(43) : input.searchParams.get('state'))
      callback.searchParams.set('code', failure === 'exchange' ? 'fixture-denied' : 'fixture-google-code')
      await route.fulfill({ status: 302, headers: { location: callback.href } })
    })
    const openGoogle = async expected => {
      await page.getByRole('button', { name: 'Start Google authorization' }).click()
      const popup = context.waitForEvent('page')
      await page.getByRole('link', { name: 'Open Google in a new tab' }).click()
      const tab = await popup
      await tab.waitForURL(url => url.pathname === '/api/v1/auth/google/callback')
      await expect(tab.locator('body')).toContainText(expected)
      await tab.close()
    }
    await page.getByRole('button', { name: 'Continue with Google', exact: true }).click()
    await openGoogle('400')
    assert.equal(await mongo.db(database).collection('auth_identities').countDocuments({ subject: 'fixture-subject' }), 0)
    await page.getByRole('button', { name: 'Start again', exact: true }).click()
    failure = 'exchange'
    await openGoogle('400')
    await page.getByRole('button', { name: 'Start again', exact: true }).click()
    failure = ''
    await openGoogle('registration')
    await page.getByRole('button', { name: 'Finish Google registration' }).click()
    await page.getByLabel('New username').fill('GooglePilot')
    await page.getByRole('checkbox').check()
    await page.getByRole('button', { name: 'Create Google account' }).click()
    await expect(page.getByText('Account created. Continue with Google to sign in.')).toBeVisible()
    await page.getByRole('button', { name: 'Continue with Google', exact: true }).click()
    await openGoogle('signed-in')
    await page.getByRole('button', { name: 'Check Google sign-in' }).click()
    await expect(page.getByRole('heading', { name: 'GooglePilot' })).toBeVisible()
    assert.equal(await mongo.db(database).collection('auth_identities').countDocuments({ subject: 'fixture-subject' }), 1)
    if (process.env.PREVIEW_CAPTURE_PATH) await page.screenshot({ path: process.env.PREVIEW_CAPTURE_PATH })
    await page.getByRole('button', { name: 'Sign out', exact: true }).click()
    await page.getByLabel('Username or email').fill('FixturePilot')
    await page.getByLabel('Password', { exact: true }).fill(password)
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'FixturePilot' })).toBeVisible()
    subject = 'fixture-linked-subject'
    await page.getByRole('button', { name: 'Link Google', exact: true }).click()
    await openGoogle('link')
    await page.getByRole('button', { name: 'Confirm Google link' }).click()
    await expect(page.getByText('Google linked.', { exact: true })).toBeVisible()
    const owner = await mongo.db(database).collection('accounts').findOne({ usernameKey: 'fixturepilot' })
    assert.equal((await mongo.db(database).collection('auth_identities').findOne({ subject })).accountId, owner._id)
    await page.getByRole('button', { name: 'Unlink Google', exact: true }).click()
    await expect(page.getByText('Google unlinked.', { exact: true })).toBeVisible()
    assert.equal(await mongo.db(database).collection('auth_identities').countDocuments({ subject }), 0)
    const exited = once(child, 'exit')
    child.kill()
    await exited
    await page.reload()
    await expect(page.getByText('The account service is unavailable.')).toBeVisible()
    console.log('Compiled Core browser pass: keyboard and narrow layout, challenged login with cancellation and widget retry, password registration and email verification, Google registration, sign-in, linking and unlinking, invalid callback and provider failure, login, cookie rotation, expired grace, sessions, revocation, recovery and outage')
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
