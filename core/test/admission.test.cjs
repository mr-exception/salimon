const assert = require('node:assert/strict')
const { test } = require('node:test')
const { clientAddress, clientKeys, windowedCounter, workSlots } = require('../dist/admission')
const { admissionDefaults, gatewayLimits } = require('../dist/gameplay-network/gateway')
const example = require('../gameplay-settings.example.json')

const request = (remoteAddress, forwarded) => ({ socket: { remoteAddress }, headers: { 'x-forwarded-for': forwarded } })
const trust = (address, hop) => hop === 0 && address === '10.0.0.2'

test('only the trusted ingress can name a client, in the entry that it wrote', () => {
  assert.equal(clientAddress(request('10.0.0.2', '198.51.100.4, 192.0.2.1'), trust), '192.0.2.1')
  assert.equal(clientAddress(request('10.0.0.2'), trust), '10.0.0.2')
  assert.equal(clientAddress(request('192.0.2.8', '198.51.100.4'), trust), '192.0.2.8')
})

test('client keys hide the address, join an IPv6 network and change with the secret', () => {
  const key = clientKeys(Buffer.alloc(32, 1))
  assert.equal(key('192.0.2.1'), key('::ffff:192.0.2.1'))
  assert.notEqual(key('192.0.2.1'), key('192.0.2.2'))
  assert.equal(key('2001:db8:0:1::5'), key('2001:DB8::1:ffff:0:0:9'))
  assert.notEqual(key('2001:db8:0:1::5'), key('2001:db8:0:2::5'))
  assert.equal(key('::1'), key('0:0:0:0:0:0:0:2'))
  assert.doesNotMatch(key('192.0.2.1'), /192/)
  assert.notEqual(key('192.0.2.1'), clientKeys()('192.0.2.1'))
})

test('a windowed counter names the wait, forgets old keys and never grows past its bound', () => {
  let now = 0
  const counter = windowedCounter(2, 1000, 3, () => now)
  assert.deepEqual([counter.take('a'), counter.take('a')], [0, 0])
  now = 400
  assert.equal(counter.take('a'), 600)
  for (const key of ['b', 'c', 'd', 'e']) counter.take(key)
  assert.equal(counter.size(), 3)
  now = 1400
  assert.equal(counter.take('f'), 0)
  assert.equal(counter.size(), 1)
})

test('work slots are bounded in total and per key, and a release counts once', () => {
  const slots = workSlots(2, 1)
  const release = slots.take('a')
  assert.equal(slots.take('a'), 'key')
  const other = slots.take('b')
  assert.equal(slots.take('c'), 'total')
  release(); release()
  assert.equal(slots.used(), 1)
  assert.equal(typeof slots.take('c'), 'function')
  other()
  assert.equal(slots.used(), 1)
})

test('settings from before the admission limits get the defaults, which the example shows', () => {
  const old = Object.fromEntries(Object.entries(example.transport).filter(([name]) => !(name in admissionDefaults)))
  assert.deepEqual(gatewayLimits(old), example.transport)
  assert.equal(gatewayLimits({ ...old, handshakesPerClient: 9 }), null)
  assert.equal(gatewayLimits({ ...old, heartbeatTimeoutMs: 30_000 }), null)
})
