const assert = require('node:assert/strict')
const { test } = require('node:test')
const { gatewayLimits } = require('../../dist/gameplay-network/gateway')
const { operationBudget, tokenBuckets } = require('../../dist/online/operation-budget')
const { operationWindowMs, operationWindowRenewalMs, operationWindows } = require('../../dist/online/operation-window')

const key = Buffer.alloc(32, 7), name = '3f0c2a52-6a55-4a0e-9c39-0a7c1a3a9d10'

test('a window names new operations of one account, region and protocol, for a while', () => {
  let time = 1_800_000_000_000
  const open = (secret = key, region = 'zone', version = 21) => operationWindows(secret, region, () => time, version)
  const windows = open(), window = windows.issue('anna'), operation = window + ':' + name
  const admission = (id, by = windows, account = 'anna') => by.admission(account, id)
  assert.notEqual(windows.issue('anna'), window)
  assert.match(operation, /^[A-Za-z0-9:_-]{1,128}$/)
  assert.equal(admission(operation), 'new')
  // The same secret finds the same answer after a restart.
  assert.equal(admission(operation, open()), 'new')
  assert.equal(admission(operation, windows, 'bert'), 'invalid')
  assert.equal(admission(operation, open(key, 'elsewhere')), 'invalid')
  assert.equal(admission(operation, open(Buffer.alloc(32, 8))), 'invalid')
  const [version, issued, proof] = window.split(':')
  const later = (parseInt(issued, 36) + 1).toString(36) + issued.slice(issued.indexOf('-'))
  for (const id of [[version, later, proof, name], ['w22', issued, proof, name], [version, issued, proof.slice(1), name], [version, issued, proof],
    [version, issued, proof, ''], [version, issued, proof, name, name], ['w', issued, proof, name]].map(parts => parts.join(':'))) {
    assert.equal(admission(id), id.startsWith('w:') ? 'replay' : 'invalid', id)
  }
  // Another version of the protocol and names from before windows can only ask for what happened.
  assert.equal(admission(operation, open(key, 'zone', 22)), 'replay')
  assert.equal(admission(name), 'replay')

  time += operationWindowMs - 1
  assert.equal(admission(operation), 'new')
  time += 1
  assert.equal(admission(operation), 'replay')
  time -= operationWindowMs + 60_001
  assert.equal(admission(operation), 'replay')
  // Every record outlives the window that could name its operation again.
  assert.ok(operationWindowMs < 86_400_000 / 2 && operationWindowRenewalMs < operationWindowMs / 2)
})

test('new operations, repeated ones and forecasts of an account have budgets that refill', () => {
  let time = 0
  const budget = operationBudget({ operationsPerMinute: 60, operationBurst: 12, forecastsPerMinute: 6 }, () => time)
  const fresh = (account, count, from = 0) => Array.from({ length: count }, (_, index) => budget.operation(account, 'operation-' + (from + index), false)).filter(Boolean).length
  assert.equal(fresh('anna', 20), 12)
  assert.equal(fresh('bert', 1), 1)
  assert.ok(budget.known('anna', 'operation-11') && !budget.known('anna', 'operation-12') && !budget.known('bert', 'operation-11'))
  // Learning what happened does not wait for the budget of new work, but is limited as well.
  assert.equal(Array.from({ length: 20 }, () => budget.operation('anna', 'operation-3', false)).filter(Boolean).length, 12)
  assert.equal(budget.operation('anna', 'from-before-a-restart', true), false)
  time += 1000
  assert.equal(fresh('anna', 5, 100), 1)
  assert.equal(budget.operation('anna', 'from-before-a-restart', true), true)
  time += 60_000
  assert.equal(fresh('anna', 20, 200), 12)
  assert.deepEqual(Array.from({ length: 8 }, () => budget.forecast('anna')), [...Array(6).fill(true), false, false])
  assert.equal(budget.forecast('bert'), true)
  time += 60_000
  assert.equal(budget.forecast('anna'), true)
  time += 5 * 60_000
  assert.equal(budget.known('anna', 'operation-200'), false)
})

test('a budget only remembers accounts that use it', () => {
  let time = 0
  const buckets = tokenBuckets(60, 2, () => time)
  for (let account = 0; account < 1000; account++) buckets.take('account-' + account)
  assert.equal(buckets.size(), 1000)
  time += 61_000
  buckets.take('account-0')
  assert.equal(buckets.size(), 1)
})

test('a deployment gets the default limits and can change each one', () => {
  const limits = { connections: 1, handshakeMs: 1, revalidateMs: 1, ownerRequestMs: 1, inboundBytes: 1, queuedCommands: 1, commandsPerSecond: 1, outboundBytes: 1 }
  const { operationsPerMinute, operationBurst, forecastsPerMinute } = gatewayLimits(limits)
  assert.deepEqual([operationsPerMinute, operationBurst, forecastsPerMinute], [60, 12, 6])
  for (const name of ['operationsPerMinute', 'operationBurst', 'forecastsPerMinute']) {
    assert.equal(gatewayLimits({ ...limits, [name]: 3 })[name], 3)
    assert.equal(gatewayLimits({ ...limits, [name]: 0 }), null)
  }
})
