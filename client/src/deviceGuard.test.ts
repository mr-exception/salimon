import assert from 'node:assert/strict'
import test from 'node:test'
import { countdown, mobileSupportTarget } from './deviceGuard/countdown.ts'
import { isPhoneOrTablet, type DeviceSignals } from './deviceGuard/device.ts'

const chrome = (system: string, mobile = '') => `Mozilla/5.0 (${system}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 ${mobile}Safari/537.36`
const safari = (system: string, mobile = '') => `Mozilla/5.0 (${system}) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 ${mobile}Safari/605.1.15`
const mac = safari('Macintosh; Intel Mac OS X 10_15_7'), linux = chrome('X11; Linux x86_64'), windows = chrome('Windows NT 10.0; Win64; x64')
const touch = { maxTouchPoints: 5, touchFirst: true }, laptop = { maxTouchPoints: 10, touchFirst: false }, mouse = { maxTouchPoints: 0, touchFirst: false }

const devices: [string, DeviceSignals][] = [
  ['Android phone', { userAgent: chrome('Linux; Android 10; K', 'Mobile '), mobile: true, ...touch }],
  ['Android phone that asks for desktop sites, but keeps its hint', { userAgent: linux, mobile: true, ...touch }],
  ['Android tablet', { userAgent: chrome('Linux; Android 10; K'), mobile: false, ...touch }],
  ['Android tablet with a mouse', { userAgent: chrome('Linux; Android 10; K'), mobile: false, ...laptop }],
  ['Android tablet in the desktop mode that Chrome has by default', { userAgent: linux, mobile: false, ...touch }],
  ['Firefox on Android', { userAgent: 'Mozilla/5.0 (Android 16; Mobile; rv:150.0) Gecko/150.0 Firefox/150.0', ...touch }],
  ['HarmonyOS tablet', { userAgent: chrome('Tablet; OpenHarmony 5.0'), ...touch }],
  ['iPhone', { userAgent: safari('iPhone; CPU iPhone OS 18_7 like Mac OS X', 'Mobile/15E148 '), ...touch }],
  ['old iPad', { userAgent: safari('iPad; CPU OS 12_5 like Mac OS X', 'Mobile/15E148 '), ...touch }],
  ['iPad that says it is a Mac', { userAgent: mac, ...touch }],
]
const computers: [string, DeviceSignals][] = [
  ['Mac', { userAgent: mac, ...mouse }],
  ['Mac with a touchscreen', { userAgent: mac, ...laptop }],
  ['Windows', { userAgent: windows, mobile: false, ...mouse }],
  ['Windows laptop with a touchscreen', { userAgent: windows, mobile: false, ...laptop }],
  ['Windows hybrid without its keyboard', { userAgent: windows, mobile: false, ...touch }],
  ['Linux', { userAgent: linux, mobile: false, ...mouse }],
  ['Linux laptop with a touchscreen', { userAgent: 'Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:150.0) Gecko/20100101 Firefox/150.0', ...laptop }],
  ['Chromebook or Googlebook', { userAgent: chrome('X11; CrOS x86_64 14541.0.0'), mobile: false, ...touch }],
  ['unknown browser', { userAgent: '', maxTouchPoints: 0, touchFirst: false }],
]

test('phones and tablets are recognized, also when they claim to be a computer', () => {
  for (const [name, signals] of devices) assert.equal(isPhoneOrTablet(signals), true, name)
})

test('computers can play, with a touchscreen and when the device is unclear', () => {
  for (const [name, signals] of computers) assert.equal(isPhoneOrTablet(signals), false, name)
})

const target = Date.parse(mobileSupportTarget)
const read = (now: number) => { const { days, hours, minutes, seconds, ended } = countdown(now); return [days, hours, minutes, seconds, ended].join(' ') }

test('the countdown reads the fixed instant, whatever zone a clock is written in', () => {
  assert.equal(target, Date.UTC(2027, 5, 12, 12))
  assert.equal(target, Date.parse('2027-06-12T13:00:00+01:00'))
  assert.equal(read(Date.parse('2026-12-30T07:39:15Z')), '164 04 20 45 false')
  assert.equal(read(Date.parse('2026-12-30T16:39:15+09:00')), '164 04 20 45 false')
  assert.equal(read(Date.parse('2027-03-28T01:00:00Z')), '76 11 00 00 false')
  assert.equal(read(Date.parse('2027-06-11T12:00:01Z')), '00 23 59 59 false')
  assert.equal(read(Date.parse('2024-06-12T12:00:00Z')), '1095 00 00 00 false')
})

test('the countdown ends exactly at the target and never goes below zero', () => {
  assert.equal(read(target - 1000), '00 00 00 01 false')
  assert.equal(read(target - 1), '00 00 00 01 false')
  assert.equal(read(target), '00 00 00 00 true')
  assert.equal(read(target + 1e10), '00 00 00 00 true')
})

test('the next reading is due when the second changes', () => {
  assert.equal(countdown(target - 5000).next, 1000)
  assert.equal(countdown(target - 4250).next, 250)
})
