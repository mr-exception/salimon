// Run against a client built with VITE_B1_PREVIEW_API_ORIGIN and VITE_ONLINE_API_ORIGIN
// set to https://127.0.0.1:27401, and compiled Core. Requires openssl and the disposable replica used by Core API tests.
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
const mime = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml' }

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
        if (url === 'https://challenges.cloudflare.com/turnstile/v0/siteverify' && /^fixture-captcha-(seed|browser|oidc-\\d+|login)$/.test(options.body.get('response'))) {
          return Response.json({success:true,hostname:'127.0.0.1',action:options.body.get('response').endsWith('-login')?'login':options.body.get('response').includes('-oidc-')?'oidc':'register',challenge_ts:new Date().toISOString()})
        }
        if (url === 'https://www.googleapis.com/oauth2/v3/certs') return Response.json({keys:[mockJwk]})
        if (url === 'https://oauth2.googleapis.com/token') {
          const flow=JSON.parse(readFileSync(${JSON.stringify(providerFlow)},'utf8'))
          const verifier=options.body.get('code_verifier')
          if (options.body.get('code') !== 'fixture-google-code' || options.body.get('redirect_uri') !== ${JSON.stringify(env.GOOGLE_REDIRECT_URI)} ||
              createHash('sha256').update(verifier).digest('base64url') !== flow.challenge) return new Response(null,{status:400})
          return Response.json({id_token:jwt.sign({nonce:flow.nonce,email:flow.email,email_verified:true},jwtKey,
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
        const file = /^\/(assets|branding)\//.test(path) ? resolve(root, '.' + path) : join(root, 'index.html')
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
      body: `let loginRenders=0, googleRenders=Date.now();
        window.turnstile={
          render(el,opt){
            if(opt.action==='login'){
              loginRenders++;
              const button=document.createElement('button');
              button.type='button';
              button.textContent='Fixture verification';
              button.onclick=()=>loginRenders===2?opt['error-callback']():opt.callback('fixture-captcha-login');
              el.replaceChildren(button);
            } else opt.callback('fixture-captcha-'+(opt.action==='register'?'browser':'oidc-'+googleRenders++));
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
    context.setDefaultTimeout(10_000)
    const page = await context.newPage()
    /** Originals at a phone and a desktop size, when asked for. */
    async function capture(name) {
      if (!process.env.CAPTURE_DIR) return
      for (const [label, viewport] of [['phone', { width: 390, height: 844 }], ['desktop', { width: 1280, height: 800 }]]) {
        await page.setViewportSize(viewport)
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), viewport.width)
        await page.screenshot({ path: join(process.env.CAPTURE_DIR, `${name}-${label}.png`) })
      }
      await page.setViewportSize({ width: 390, height: 760 })
    }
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
    const manage = () => page.getByText('Manage account', { exact: true }).click()
    await manage()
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
    await manage()
    await page.getByRole('button', { name: 'View sessions' }).click()
    if (process.env.PREVIEW_CAPTURE_PATH) await page.screenshot({ path: process.env.PREVIEW_CAPTURE_PATH })
    await page.getByRole('button', { name: 'Revoke current session' }).click()
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Forgot password?' }).click()
    await expect(page.getByRole('heading', { name: 'Reset your password' })).toBeFocused()
    await page.getByLabel('Email', { exact: true }).fill('fixture@example.invalid')
    await page.getByRole('button', { name: 'Request password reset' }).click()
    await expect(page.getByText('If the request can be completed, further instructions will be sent.')).toBeVisible()
    await page.getByRole('button', { name: 'Back to sign in' }).click()
    await page.getByRole('button', { name: 'Create account', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Create account' })).toBeFocused()
    await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeVisible()
    await page.getByLabel('Username', { exact: true }).fill('BrowserPilot')
    await page.getByLabel('Email', { exact: true }).fill('browser@example.invalid')
    await page.getByLabel('Password', { exact: true }).fill(password)
    await page.getByRole('checkbox').check()
    await capture('create-account')
    await page.getByRole('button', { name: 'Create account', exact: true }).click()
    await expect(page.getByText('If registration can be completed, check your email for further instructions.')).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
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

    // The provider answers at once. Each step says what it answers with.
    let answer = {}
    let requests = 0
    await context.route('https://accounts.google.com/o/oauth2/v2/auth?**', async route => {
      requests++
      const input = new URL(route.request().url())
      assert.equal(input.searchParams.get('redirect_uri'), env.GOOGLE_REDIRECT_URI)
      await writeFile(providerFlow, JSON.stringify({ subject: answer.subject, email: answer.email,
        nonce: input.searchParams.get('nonce'), challenge: input.searchParams.get('code_challenge') }))
      const callback = new URL(env.GOOGLE_REDIRECT_URI)
      callback.searchParams.set('state', answer.state ?? input.searchParams.get('state'))
      if (answer.error) callback.searchParams.set('error', answer.error)
      else callback.searchParams.set('code', answer.code ?? 'fixture-google-code')
      await route.fulfill({ status: 302, headers: { location: callback.href } })
    })
    const google = page.getByRole('button', { name: 'Continue with Google' })
    const identities = subject => mongo.db(database).collection('auth_identities').countDocuments({ subject })
    // Google sign-ins of this run come from one address, which has an hourly limit.
    const forgetLimits = () => mongo.db(database).collection('rate_limits').deleteMany({})

    async function googleJourney({ home, back, name, player }) {
      const [subject, email] = ['fixture-' + name, name + '@gmail.com']
      /** Answer the next visit to Google, click the button and wait for the page that the browser comes back to. */
      const go = async next => {
        answer = { subject, email, ...next }
        const landed = page.waitForEvent('domcontentloaded', { predicate: () => new URL(page.url()).pathname !== '/api/v1/auth/google/callback' })
        await google.click()
        await landed
      }
      const canceledText = page.getByText('Google sign-in was canceled.')
      const failedText = page.getByText('Google sign-in could not be completed.')
      const completion = page.getByRole('heading', { name: 'Finish your account' })
      await forgetLimits()
      await page.goto(origin + home)
      await expect(google).toBeVisible()
      await capture(name + '-sign-in')

      await go({ error: 'access_denied' })
      await expect(canceledText).toBeVisible()
      assert.equal(page.url(), origin + home)
      if (name === 'game') await capture('google-canceled')
      await go({ state: 'x'.repeat(43) + (name === 'game' ? '.g' : '.p') })
      await expect(canceledText).toHaveCount(0)
      await expect(failedText).toBeVisible()
      await go({ code: 'fixture-denied' })
      await expect(failedText).toBeVisible()
      assert.equal(await identities(subject), 0)

      // A new player lands on the form, and a reload keeps it.
      await go()
      await expect(completion).toBeVisible()
      assert.equal(page.url(), origin + back)
      await page.reload()
      await expect(completion).toBeVisible()
      await expect(page.getByLabel(/password|email/i)).toHaveCount(0)
      await page.getByLabel('Username', { exact: true }).fill('fixturepilot')
      await page.getByRole('button', { name: 'Create account' }).click()
      assert.equal(await identities(subject), 0) // Consent is missing, so the browser holds the form back.
      await page.getByRole('checkbox').check()
      await page.getByRole('button', { name: 'Create account' }).click()
      await expect(page.getByText('Unable to create this account. Try another username.')).toBeVisible()
      await capture(name + '-finish-account')
      const visits = requests
      await page.getByLabel('Username', { exact: true }).fill(player)
      await page.getByRole('button', { name: 'Create account' }).click()
      await expect(page.getByRole('heading', { name: player })).toBeVisible()
      assert.equal(requests, visits)
      assert.equal(page.url(), origin + home)
      assert.equal(await identities(subject), 1)
      await page.reload()
      await expect(page.getByRole('heading', { name: player })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Enter the world' })).toHaveCount(name === 'game' ? 1 : 0)
      await capture(name + '-account')

      await page.getByRole('button', { name: 'Sign out', exact: true }).click()
      await go()
      await expect(page.getByRole('heading', { name: player })).toBeVisible()
      assert.equal(page.url(), origin + home)
      await page.getByRole('button', { name: 'Sign out', exact: true }).click()
      await expect(page.getByRole('heading', { name: 'Sign in' })).toBeFocused()

      // A hint alone proves nothing.
      for (const [hint, text] of [['signed-in', 'could not be completed'], ['registration', 'has expired']]) {
        await page.goto(`${origin}${back}?google=${hint}`)
        await expect(page.getByText(text)).toBeVisible()
        assert.equal(page.url(), origin + home)
      }
      await page.goto(origin + back)
      await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
      await expect(page.locator('.ui-status--error')).toHaveCount(0)
      assert.equal(context.pages().length, 1)
    }
    await googleJourney({ home: '/', back: '/auth/google/return', name: 'game', player: 'GamePilot' })
    await googleJourney({ home: '/account-preview', back: '/account-preview/google/return', name: 'preview', player: 'GooglePilot' })

    // After several attempts Core wants a check. The page asks for it and goes on by itself.
    answer = { error: 'access_denied' }
    for (let i = 0; i < 6; i++) {
      await google.click()
      await expect(page.getByText('Google sign-in was canceled.')).toBeVisible()
      await page.reload()
    }
    answer = { subject: 'fixture-preview', email: 'preview@gmail.com' }
    await google.click()
    await expect(page.getByRole('heading', { name: 'GooglePilot' })).toBeVisible()
    await forgetLimits()
    await page.getByRole('button', { name: 'Sign out', exact: true }).click()
    await page.getByLabel('Username or email').fill('FixturePilot')
    await page.getByLabel('Password', { exact: true }).fill(password)
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'FixturePilot' })).toBeVisible()
    const subject = 'fixture-linked-subject'
    answer = { subject, email: 'linked@gmail.com' }
    await manage()
    await page.getByRole('button', { name: 'Link Google', exact: true }).click()
    await page.getByRole('button', { name: 'Start Google authorization' }).click()
    const popup = context.waitForEvent('page')
    await page.getByRole('link', { name: 'Open Google in a new tab' }).click()
    const tab = await popup
    await tab.waitForURL(url => url.pathname === '/api/v1/auth/google/callback')
    await expect(tab.locator('body')).toContainText('link')
    await tab.close()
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
    console.log('Compiled Core browser pass: keyboard and narrow layout, challenged login with cancellation and widget retry, password registration and email verification, Google registration and sign-in in the same tab from the game and the preview, cancellation, reload, forged hints, provider failure and an automatic check, linking and unlinking, login, cookie rotation, expired grace, sessions, revocation, recovery and outage')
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
