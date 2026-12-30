import { expect, test } from 'vitest'
import { parseCoreOrigin } from './core-origin'

test('accepts an HTTPS origin and a local Core', () => {
  expect(parseCoreOrigin('https://core.example.test/')).toBe('https://core.example.test')
  expect(parseCoreOrigin('http://localhost:3000')).toBe('http://localhost:3000')
})

test.each([undefined, '', 'core.example.test', 'http://core.example.test', 'https://core.example.test/api', 'https://user:key@core.example.test', 'https://core.example.test?key=1'])(
  'refuses %s', value => { expect(() => parseCoreOrigin(value)).toThrow('VITE_CORE_ORIGIN') })
