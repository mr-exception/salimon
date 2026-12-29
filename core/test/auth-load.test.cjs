const assert = require('node:assert/strict')
const { test } = require('node:test')
const { setTimeout: delay } = require('node:timers/promises')
const { Overloaded, overloadCause, workQueue } = require('../dist/admission')
const { authLoadSettings, providerBudget } = require('../dist/auth/load')
const { hashNewPassword, limitPasswordWork, passwordWork, verifyPassword } = require('../dist/auth/password')
const { turnstileValidator } = require('../dist/auth/turnstile')

test('a work queue bounds what runs, what waits and how long, and keeps a place until its work ends', async () => {
  const queue = workQueue({ running: 2, waiting: 1, waitMs: 40 })
  const works = [Promise.withResolvers(), Promise.withResolvers()]
  const started = []
  const running = works.map(({ promise }, index) => queue.run(() => { started.push(index); return promise }))
  const waiting = queue.run(async () => started.push('late'))
  await assert.rejects(queue.run(async () => started.push('refused')), Overloaded)
  await assert.rejects(waiting, { retryAfterS: 1 })
  // Nobody waits any more, but both works still run, so there is still no room.
  assert.deepEqual([queue.load(), started], [{ running: 2, waiting: 0 }, [0, 1]])
  const next = queue.run(async () => 'next')
  works[0].reject(Error('work failed'))
  await assert.rejects(running[0], /work failed/)
  assert.equal(await next, 'next')
  works[1].resolve()
  await running[1]
  assert.deepEqual(queue.load(), { running: 0, waiting: 0 })
})

test('hashing waits for its place only after the screening, and an overload is never a wrong password', async t => {
  t.after(() => limitPasswordWork(passwordWork))
  const password = 'synthetic password fixture', clean = async () => 'A'.repeat(35) + ':0'
  const encoded = await hashNewPassword(password, clean)
  limitPasswordWork({ running: 1, waiting: 1, waitMs: 5000 })
  const screening = Promise.withResolvers()
  const held = [1, 2, 3].map(() => hashNewPassword(password, () => screening.promise))
  assert.equal(await verifyPassword(encoded, password), true)
  screening.resolve(await clean())
  const results = await Promise.allSettled(held)
  assert.deepEqual(results.map(result => result.status), ['fulfilled', 'fulfilled', 'rejected'])
  assert.ok(overloadCause(results[2].reason))
  const checks = await Promise.allSettled([1, 2, 3].map(() => verifyPassword(encoded, password)))
  assert.deepEqual(checks.map(check => check.value ?? overloadCause(check.reason)?.name), [true, true, 'Error'])
  assert.equal(await verifyPassword(encoded, password), true)
})

test('requests to providers share a budget, and a check that did not happen is no answer', async () => {
  const limits = Object.fromEntries(Object.entries(authLoadSettings).map(([name, [, value]]) => [name, value]))
  const external = providerBudget({ ...limits, providerRequests: 1 })
  const answers = []
  const ask = external(() => { const answer = Promise.withResolvers(); answers.push(answer); return answer.promise })
  const asked = [ask(), ask(), ask()]
  await delay(5)
  assert.equal(answers.length, 1)
  await assert.rejects(turnstileValidator(ask, async () => true, 'game.example.test')('token', 'login'), Overloaded)
  for (let index = 0; index < 3; index++) { answers[index].resolve(index); await asked[index]; await delay(1) }
  assert.deepEqual(await Promise.all(asked), [0, 1, 2])
})
