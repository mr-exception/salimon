// `npm run test:browser:accounts` builds Core and the client with fixture settings and runs this. Requires openssl and the disposable replica used by Core API tests.
const assert = require('node:assert/strict')
const { execFileSync, spawn } = require('node:child_process')
const { generateKeyPairSync, randomBytes, randomUUID } = require('node:crypto')
const { once } = require('node:events')
const { mkdir, mkdtemp, writeFile, readFile, rm } = require('node:fs/promises')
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
const mime = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml', '.webp': 'image/webp' }

async function openPort() {
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address()
  await new Promise(resolve => server.close(resolve))
  return port
}

async function main() {
  if (process.env.CAPTURE_DIR) await mkdir(process.env.CAPTURE_DIR, { recursive: true })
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
      // One address plays all the players of a long journey here, and much faster than people do.
      AUTH_REQUESTS_PER_CLIENT_PER_MINUTE: '1000',
      AUTH_TRUSTED_PROXY_IPS: '127.0.0.1', MONGODB_URI: uri, MONGODB_DATABASE: database,
      AUTH_JWT_KEY_ID: 'fixture-key', AUTH_JWT_PRIVATE_KEY: keys.privateKey,
      AUTH_JWT_PUBLIC_KEYS: JSON.stringify([['fixture-key', keys.publicKey]]), MAIL_PROVIDER: 'ses',
      GOOGLE_CLIENT_ID: 'fixture-app', GOOGLE_CLIENT_SECRET: 'fixture-secret',
      GOOGLE_REDIRECT_URI: origin + '/api/v1/auth/google/callback', TURNSTILE_SECRET_KEY: 'fixture-turnstile',
      TERMS_VERSION: 'private-1', PRIVACY_POLICY_VERSION: 'private-1' }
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
    const coreLog = []
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => coreLog.push(String(chunk)))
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
    const { securityHeaders } = await import('./security-headers.ts')
    const headers = securityHeaders({ coreOrigins: [origin], turnstile: true, reportOnly: process.env.CLIENT_CSP_MODE === 'report-only' })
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
        // The same rules as `docker/nginx.conf`.
        const policy = /^\/(terms|privacy)\/?$/.exec(path)
        const file = /^\/(assets|branding)\//.test(path) ? resolve(root, '.' + path) : join(root, policy ? policy[1] + '.html' : 'index.html')
        if (!file.startsWith(root + '/')) { res.writeHead(404); res.end(); return }
        for (const [name, value] of headers) res.setHeader(name, value)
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
    // Everything that a player could share or that stays behind: addresses, console and storage.
    const seen = []
    page.on('framenavigated', frame => seen.push(frame.url()))
    page.on('console', message => seen.push(message.text()))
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
    /** Follow both links of the open form. Each policy opens in its own tab and shows the version that Core will record. */
    async function readPolicies() {
      for (const [link, path, title, version] of [['terms', '/terms', 'Terms of Service', env.TERMS_VERSION],
        ['privacy policy', '/privacy', 'Privacy Policy', env.PRIVACY_POLICY_VERSION]]) {
        const opened = context.waitForEvent('page')
        await page.getByRole('link', { name: link, exact: true }).click()
        const policy = await opened
        await policy.waitForLoadState()
        assert.equal(policy.url(), origin + path)
        await expect(policy.getByRole('heading', { level: 1 })).toHaveText(title)
        await expect(policy.locator('[data-policy-version]')).toHaveText(version)
        await policy.close()
      }
    }
    async function expectConsent(usernameKey) {
      const account = await mongo.db(database).collection('accounts').findOne({ usernameKey })
      assert.deepEqual([account?.termsVersion, account?.privacyVersion], [env.TERMS_VERSION, env.PRIVACY_POLICY_VERSION])
    }
    // Anybody can read a policy directly. The page neither runs the game nor asks Core for anything.
    for (const [path, title, other] of [['/terms', 'Terms of Service', 'Privacy Policy'], ['/privacy/', 'Privacy Policy', 'Terms of Service']]) {
      const asked = []
      const record = sent => asked.push(sent.url())
      page.on('request', record)
      for (const open of [() => page.goto(origin + path), () => page.reload()]) {
        await open()
        await expect(page.getByRole('heading', { level: 1 })).toHaveText(title)
      }
      page.off('request', record)
      assert.ok(asked.every(url => !url.includes('/api/') && !url.endsWith('.js')), asked.join(' '))
      await expect(page.locator('form, #root')).toHaveCount(0)
      await page.keyboard.press('Tab')
      await expect(page.getByRole('link', { name: 'Salimon', exact: true })).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(page.getByRole('link', { name: other }).first()).toBeFocused()
      await capture('policy' + path.replaceAll('/', '-').replace(/-$/, ''))
    }
    await page.getByRole('link', { name: 'Back to sign in' }).first().click()
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
    assert.equal((await context.cookies(origin)).length, 0)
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
    // The fixture fails its second widget, so the first one has to be there before it is canceled.
    await page.getByRole('button', { name: 'Fixture verification' }).waitFor()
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
    const openPart = name => page.getByRole('navigation', { name: 'Account' }).getByRole('button', { name, exact: true }).click()
    await openPart('Security')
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
    // An unverified account is over at its deadline, although no sweep has removed it yet.
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
    await page.reload()
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
    await mongo.db(database).collection('accounts').updateOne({ usernameKey: 'fixturepilot' }, { $set: { emailVerifiedAt: new Date() } })
    await page.reload()
    await expect(page.getByRole('heading', { name: 'FixturePilot' })).toBeVisible()
    await openPart('Security')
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
    await readPolicies()
    await page.getByLabel('Username', { exact: true }).fill('BrowserPilot')
    await page.getByLabel('Email', { exact: true }).fill('browser@example.invalid')
    await page.getByLabel('Password', { exact: true }).fill(password)
    await page.getByRole('checkbox').check()
    await capture('create-account')
    await page.getByRole('button', { name: 'Create account', exact: true }).click()
    await expect(page.getByText('If registration can be completed, check your email for further instructions.')).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
    await expectConsent('browserpilot')

    const outboxOf = repository => createOutbox(repository.models, Buffer.from(env.MAIL_PAYLOAD_KEY, 'base64'), Buffer.from(env.MAIL_SUPPRESSION_KEY, 'base64'))
    /** Send what is queued and return the newest link of this kind to this address. */
    async function mailedLink(kind, to) {
      const mailRepository = await openAccountRepository({ mongodbUri: uri, mongodbDatabase: database })
      let link
      try {
        while (await outboxOf(mailRepository).deliverNext({ async send(message) {
          if (message.to === to) link = message.text.match(new RegExp(`https:[^\\s]+${kind}#[^\\s]+`))?.[0] ?? link
          return 'fixture-delivery'
        } }));
      } finally { await mailRepository.close() }
      assert.equal(new URL(link).origin, origin)
      return link
    }
    // The mail is read on another device, where nobody is signed in yet. The link alone does nothing there.
    const verificationLink = await mailedLink('verify-email', 'browser@example.invalid')
    const verified = async () => !!(await mongo.db(database).collection('accounts').findOne({ usernameKey: 'browserpilot' })).emailVerifiedAt
    const device = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 760 } })
    device.setDefaultTimeout(10_000)
    const verify = await device.newPage()
    await verify.goto(verificationLink)
    assert.equal(new URL(verify.url()).hash, '')
    await verify.getByRole('button', { name: 'Verify email' }).click()
    await expect(verify.getByRole('status')).toContainText('You are not signed in')
    assert.equal(await verified(), false)
    if (process.env.CAPTURE_DIR) await verify.screenshot({ path: join(process.env.CAPTURE_DIR, 'verify-email.png') })
    const opened = device.waitForEvent('page')
    await verify.getByRole('link', { name: 'Open Salimon to sign in' }).click()
    const signIn = await opened
    await signIn.getByLabel('Username or email').fill('BrowserPilot')
    await signIn.getByLabel('Password', { exact: true }).fill(password)
    await signIn.getByRole('button', { name: 'Sign in', exact: true }).click()
    await expect(signIn.getByRole('heading', { name: 'BrowserPilot' })).toBeVisible()
    await expect(signIn.getByText('Verify your email to keep your account.')).toBeVisible()
    await verify.getByRole('button', { name: 'Verify email' }).click()
    await expect(verify.getByRole('status')).toHaveText('Your Salimon email has been verified.')
    assert.equal(await verified(), true)
    await signIn.reload()
    await expect(signIn.getByRole('heading', { name: 'BrowserPilot' })).toBeVisible()
    await expect(signIn.getByText('Verify your email to keep your account.')).toHaveCount(0)

    // Someone took an address that is not theirs. Its owner frees it and starts over.
    const register = async username => {
      await mongo.db(database).collection('rate_limits').deleteMany({})
      const answer = await device.request.post(origin + '/api/v1/auth/register', { headers: { origin }, data: { username, email: 'owned@example.invalid', password,
        captcha: 'fixture-captcha-seed', termsVersion: env.TERMS_VERSION, privacyVersion: env.PRIVACY_POLICY_VERSION } })
      assert.equal(answer.status(), 202)
      return mongo.db(database).collection('accounts').findOne({ usernameKey: username.toLowerCase() })
    }
    const squatter = await register('SquatterPilot')
    assert.equal(await register('OwnerPilot'), null)
    await verify.goto(await mailedLink('reclaim-email', 'owned@example.invalid'))
    if (process.env.CAPTURE_DIR) await verify.screenshot({ path: join(process.env.CAPTURE_DIR, 'reclaim-email.png') })
    await verify.getByRole('button', { name: 'End that account and free my address' }).click()
    await expect(verify.getByRole('status')).toContainText('Your address is free.')
    assert.equal(await mongo.db(database).collection('accounts').findOne({ _id: squatter._id }), null)
    assert.ok(await register('OwnerPilot'))
    await device.close()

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
      await readPolicies()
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
      await expectConsent(player.toLowerCase())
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

    const accounts = filter => mongo.db(database).collection('accounts').countDocuments(filter)
    const visit = async next => {
      answer = next
      const landed = page.waitForEvent('domcontentloaded', { predicate: () => new URL(page.url()).pathname !== '/api/v1/auth/google/callback' })
      await google.click()
      await landed
    }
    const submit = page.getByRole('button', { name: 'Create account' })
    const finish = page.getByRole('heading', { name: 'Finish your account' })
    const signInHeading = page.getByRole('heading', { name: 'Sign in' })
    await forgetLimits()
    await page.goto(origin + '/')

    // A matching address neither opens nor links the account that has it.
    const total = await accounts({})
    await visit({ subject: 'fixture-collision', email: 'game@gmail.com' })
    await page.getByLabel('Username', { exact: true }).fill('CollisionPilot')
    await page.getByRole('checkbox').check()
    await submit.click()
    await expect(page.getByText('sign in to it and link Google there')).toBeVisible()
    assert.equal(await accounts({}), total)
    assert.equal(await identities('fixture-collision'), 0)

    // The way back out of the form, by button and by the browser.
    await page.getByRole('button', { name: 'Cancel and return to sign in' }).click()
    await expect(signInHeading).toBeFocused()
    assert.equal(page.url(), origin + '/')
    await visit({ subject: 'fixture-twice', email: 'twice@gmail.com' })
    await expect(finish).toBeVisible()
    await page.goBack()
    await expect(signInHeading).toBeVisible()
    await expect(google).toBeEnabled()
    await page.goForward()
    await expect(finish).toBeVisible()

    // Two clicks make one account, and its session is the only one.
    await page.getByLabel('Username', { exact: true }).fill('TwicePilot')
    await page.getByRole('checkbox').check()
    await submit.dblclick()
    await expect(page.getByRole('heading', { name: 'TwicePilot' })).toBeVisible()
    const twice = await mongo.db(database).collection('accounts').findOne({ usernameKey: 'twicepilot' })
    assert.equal(await identities('fixture-twice'), 1)
    assert.equal(await mongo.db(database).collection('sessions').countDocuments({ accountId: twice._id }), 1)
    const cookies = await context.cookies(origin)
    assert.ok(cookies.every(cookie => cookie.httpOnly && cookie.secure && cookie.name.startsWith('__Host-')))
    await page.getByRole('button', { name: 'Sign out', exact: true }).click()
    await expect(signInHeading).toBeFocused()

    // An account that cannot sign in gets the same words as any other failure.
    for (const status of ['suspended', 'deleted']) {
      await mongo.db(database).collection('accounts').updateOne({ _id: twice._id }, { $set: { status } })
      await visit({ subject: 'fixture-twice', email: 'twice@gmail.com' })
      await expect(page.getByText('Google sign-in could not be completed.')).toBeVisible()
      await page.reload()
    }
    await forgetLimits()

    // Core is away while the browser returns, and answers again later.
    await page.route('**/api/v1/auth/google/pending', route => route.fulfill({ status: 503 }))
    await visit({ subject: 'fixture-late', email: 'late@gmail.com' })
    await expect(page.getByText('The account service is unavailable.')).toBeVisible()
    await page.unroute('**/api/v1/auth/google/pending')
    await page.getByRole('button', { name: 'Try again' }).click()
    await expect(finish).toBeVisible()

    // The time to choose a username runs out.
    await mongo.db(database).collection('oidc_flows').updateMany({ kind: 'complete-registration' }, { $set: { expiresAt: new Date(Date.now() - 1000) } })
    await page.getByLabel('Username', { exact: true }).fill('LatePilot')
    await page.getByRole('checkbox').check()
    await submit.click()
    await expect(page.getByText('Your registration with Google has expired.')).toBeVisible()
    assert.equal(await accounts({ usernameKey: 'latepilot' }), 0)

    // Another browser that gets hold of the callback address ends up at the sign-in.
    const started = await context.request.post(origin + '/api/v1/auth/google', { headers: { origin }, data: { returnTo: 'game' } })
    const { searchParams } = new URL((await started.json()).authorizationUrl)
    const callback = `${env.GOOGLE_REDIRECT_URI}?state=${searchParams.get('state')}&code=fixture-google-code`
    const stranger = await browser.newContext({ ignoreHTTPSErrors: true })
    const strange = await stranger.newPage()
    await strange.goto(callback)
    await expect(strange.getByText('Google sign-in could not be completed.')).toBeVisible()
    assert.equal(strange.url(), origin + '/')
    assert.equal((await stranger.cookies()).length, 0)
    await stranger.close()

    // A client from before the same-tab return still gets its JSON.
    const older = await context.request.post(origin + '/api/v1/auth/google', { headers: { origin }, data: { captcha: '' } })
    const old = new URL((await older.json()).authorizationUrl).searchParams
    await writeFile(providerFlow, JSON.stringify({ subject: 'fixture-older', email: 'older@gmail.com', nonce: old.get('nonce'), challenge: old.get('code_challenge') }))
    const reply = await context.request.get(`${env.GOOGLE_REDIRECT_URI}?state=${old.get('state')}&code=fixture-google-code`)
    assert.deepEqual(await reply.json(), { outcome: 'registration' })
    const completed = await context.request.post(origin + '/api/v1/auth/complete-registration', { headers: { origin },
      data: { username: 'OlderPilot', termsVersion: env.TERMS_VERSION, privacyVersion: env.PRIVACY_POLICY_VERSION } })
    assert.deepEqual([completed.status(), await completed.json()], [201, { outcome: 'registered' }])
    await context.clearCookies()
    await forgetLimits()
    await page.goto(origin + '/account-preview')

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
    await openPart('Connected accounts')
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

    // The rest of the account area against Core: a new address, a new password, every session, and deletion.
    const fixture = () => mongo.db(database).collection('accounts').findOne({ usernameKey: 'fixturepilot' })
    const signInAgain = async secret => {
      await forgetLimits()
      await page.getByLabel('Username or email').fill('FixturePilot')
      await page.getByLabel('Password', { exact: true }).fill(secret)
      await page.getByRole('button', { name: 'Sign in', exact: true }).click()
      await expect(page.getByRole('heading', { name: 'FixturePilot' })).toBeVisible()
    }
    await openPart('Profile')
    const mails = () => mongo.db(database).collection('mail_outbox').countDocuments({})
    const mailsBefore = await mails()
    await page.getByLabel('New email').fill('moved@example.invalid')
    await page.getByRole('button', { name: 'Request email change' }).click()
    await expect(page.getByText('If the request can be completed, further instructions will be sent.')).toBeVisible()
    await expect.poll(mails).toBeGreaterThan(mailsBefore)
    await openPart('Security')
    const nextPassword = 'Another fixture-only passphrase'
    await page.getByLabel('Current password').fill('Not the current passphrase')
    await page.getByLabel('New password').first().fill(nextPassword)
    await page.getByRole('button', { name: 'Change password' }).click()
    await expect(page.getByText('Unable to complete the request.')).toBeVisible()
    await page.getByLabel('Current password').fill(password)
    await page.getByLabel('New password').first().fill(nextPassword)
    await page.getByRole('button', { name: 'Change password' }).click()
    await expect(page.getByText('Your password is changed.')).toBeVisible()
    await page.getByRole('button', { name: 'Sign out all sessions' }).click()
    await expect(page.getByText('You are signed out everywhere.')).toBeVisible()
    assert.equal(await mongo.db(database).collection('sessions').countDocuments({ accountId: owner._id, revokedAt: null }), 0)
    await signInAgain(nextPassword)
    await openPart('Delete account')
    await page.getByRole('button', { name: 'Delete this account' }).click()
    const deletion = page.getByRole('dialog', { name: 'Delete your account?' })
    await deletion.getByRole('checkbox').check()
    await deletion.getByRole('button', { name: 'Keep my account' }).click()
    assert.equal((await fixture()).status, 'active')
    await page.getByRole('button', { name: 'Delete this account' }).click()
    await deletion.getByRole('checkbox').check()
    await deletion.getByRole('button', { name: 'Delete account' }).click()
    await expect(page.getByText('Your account is deleted.')).toBeVisible()
    assert.equal((await fixture()).status, 'deleted')
    // Accounts alone create no character, and nothing private is left where a player or an operator could read it.
    assert.equal(await mongo.db(database).collection('characters').countDocuments(), 0)
    const stored = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.cookie]))
    const secrets = [/fixture-google-code/, /[\w-]{43}/, /@gmail\.com/, /federated|fixture-(game|preview|twice|collision|late)/, /(Game|Google|Twice)Pilot/i]
    if (process.env.CLIENT_CSP_MODE !== 'report-only') assert.deepEqual(seen.filter(text => /content security policy/i.test(text)), [], 'the browser blocked something that the pages need')
    else for (const text of seen) if (/content security policy/i.test(text)) console.log('CSP report', text)
    const addresses = seen.filter(text => !text.startsWith(env.GOOGLE_REDIRECT_URI))
    assert.ok(addresses.some(text => text.endsWith('?google=registration')))
    for (const secret of secrets) {
      for (const [place, text] of [['client', addresses.join('\n')], ['storage', stored], ['Core log', coreLog.join('')]]) {
        assert.ok(!secret.test(text), `${place} holds ${secret}`)
      }
    }
    const exited = once(child, 'exit')
    child.kill()
    await exited
    await page.reload()
    await expect(page.getByText('The account service is unavailable.')).toBeVisible()
    console.log('Compiled Core browser pass: both policy pages alone and from each registration form, the recorded consent, keyboard and narrow layout, challenged login with cancellation and widget retry, password registration and email verification, Google registration and sign-in in the same tab from the game and the preview, cancellation, reload, forged hints, provider failure and an automatic check, a matching address, double submission, browser history, unavailable accounts, an outage on return, expiry, a foreign browser, the older JSON client, no private data in addresses, storage and logs, linking and unlinking, email change, password change, signing out everywhere, deletion with a way back, login, cookie rotation, expired grace, sessions, revocation, recovery and outage')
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
