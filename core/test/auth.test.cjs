const test = require('node:test')
const assert = require('node:assert/strict')
const { createHash, generateKeyPairSync } = require('node:crypto')
const { hashNewPassword, verifyPassword, pwnedPasswordsRange } = require('../dist/auth/password')
const { accessTokens } = require('../dist/auth/access-token')
const { turnstileSiteverify, turnstileValidator } = require('../dist/auth/turnstile')

test('Unicode bounds, salted Argon2id, padded prefix-only screening and fail-closed provider errors', async () => {
  const password = '🔭'.repeat(14) + ' '
  const digest = createHash('sha1').update(password).digest('hex').toUpperCase()
  const range = pwnedPasswordsRange(async (url, options) => {
    assert.equal(url, 'https://api.pwnedpasswords.com/range/' + digest.slice(0, 5))
    assert.equal(options.headers['Add-Padding'], 'true')
    return new Response(digest.slice(5) + ':0')
  })
  const encoded = await hashNewPassword(password, range)
  assert.match(encoded, /^\$argon2id\$/)
  assert.notEqual(await hashNewPassword(password, range), encoded)
  assert.equal(await verifyPassword(encoded, password), true)
  assert.equal(await verifyPassword(encoded, password.trim()), false)
  const clean = async () => 'A'.repeat(35) + ':0'
  await hashNewPassword('💡'.repeat(128), clean)
  await assert.rejects(hashNewPassword('a'.repeat(14), clean), /policy/)
  await assert.rejects(hashNewPassword('a'.repeat(129), clean), /policy/)
  await assert.rejects(hashNewPassword(password, async () => digest.slice(5) + ':42'), /policy/)
  await assert.rejects(hashNewPassword(password, async () => { throw new Error('provider details') }), {
    message: 'Password screening unavailable',
  })
})

test('access tokens use the current key, accept retired verification keys and enforce issuer and audience', () => {
  const generate = () => generateKeyPairSync('rsa', {
    modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  })
  const old = generate()
  const next = generate()
  const issuer = 'https://issuer.example.test'
  const audience = 'fixture'
  const publicKeys = new Map([['old', old.publicKey], ['next', next.publicKey]])
  const initial = accessTokens({ issuer, audience, activeKeyId: 'old', privateKey: old.privateKey, publicKeys })
  const options = { issuer, audience, activeKeyId: 'next', privateKey: next.privateKey, publicKeys }
  const rotated = accessTokens(options)
  const previous = initial.sign('account-id', 'session-id')
  const { expiresAt, ...claims } = rotated.verify(previous)
  assert.deepEqual(claims, { accountId: 'account-id', sessionId: 'session-id' })
  assert.ok(Math.abs(expiresAt - Date.now() - 6 * 3_600_000) < 5000)
  assert.equal(accessTokens({ ...options, publicKeys: new Map([['next', next.publicKey]]) }).verify(previous), null)
  assert.equal(accessTokens({ ...options, audience: 'wrong' }).verify(previous), null)
  assert.equal(accessTokens({ ...options, issuer: issuer + '/wrong' }).verify(previous), null)
  assert.throws(() => accessTokens({ ...options, privateKey: old.privateKey }))
})

test('Turnstile adapter and validator reject provider failure, timestamps and wrong binding', async () => {
  const now = new Date('2026-12-09T00:00:00Z')
  const expected = { success: true, hostname: 'fixture.example.test', action: 'register', challenge_ts: now.toISOString() }
  let response = expected
  const provider = turnstileSiteverify('test-fixture', async (url, options) => {
    assert.equal(url, 'https://challenges.cloudflare.com/turnstile/v0/siteverify')
    assert.equal(options.body.get('response'), 'synthetic-captcha')
    return Response.json(response)
  })
  const validate = turnstileValidator(provider, async () => true, expected.hostname, { now: () => now })
  assert.equal(await validate('synthetic-captcha', 'register'), true)
  assert.equal(await validate('synthetic-captcha', 'login'), false)
  response = { ...expected, hostname: 'other.example.test' }
  assert.equal(await validate('synthetic-captcha', 'register'), false)
  response = { ...expected, challenge_ts: new Date(+now - 300000).toISOString() }
  assert.equal(await validate('synthetic-captcha', 'register'), false)
  const offline = turnstileValidator(async () => { throw new Error('provider unavailable') }, async () => true, expected.hostname)
  assert.equal(await offline('synthetic-captcha', 'register'), false)
})
