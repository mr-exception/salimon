const assert = require('node:assert/strict')
const { test } = require('node:test')
const { resetRequestQueue } = require('../dist/passwords/reset-queue')

test('reset ingress bounds outstanding work and drops waiting requests at shutdown', async () => {
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  const processed = []
  const queue = resetRequestQueue(async address => {
    processed.push(address)
    entered.resolve()
    await release.promise
  }, () => assert.fail('Unexpected worker failure'))

  assert.equal(queue.submit('first@example.test'), true)
  await entered.promise
  for (let i = 0; i < 31; i++) assert.equal(queue.submit(`queued${i}@example.test`), true)
  assert.equal(queue.submit('overflow@example.test'), false)
  let closed = false
  const closing = queue.close().then(() => { closed = true })
  try {
    assert.equal(queue.submit('after-close@example.test'), false)
    await Promise.resolve()
    assert.equal(closed, false)
  } finally { release.resolve() }
  await closing
  assert.deepEqual(processed, ['first@example.test'])
})

test('reset ingress handles a failed job and keeps processing', async () => {
  const processed = []
  let failures = 0
  const queue = resetRequestQueue(async address => {
    processed.push(address)
    if (processed.length === 1) throw new Error('synthetic failure')
  }, () => { failures++ })
  queue.submit('first@example.test')
  queue.submit('second@example.test')
  await queue.idle()
  assert.equal(failures, 1)
  assert.deepEqual(processed, ['first@example.test', 'second@example.test'])
})
