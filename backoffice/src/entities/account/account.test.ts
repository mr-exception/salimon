import { expect, test } from 'vitest'
import { accountStates, type Account } from '.'

const now = Date.parse('2026-12-30T00:00:00Z'), past = '2026-12-29T00:00:00Z', future = '2026-12-31T00:00:00Z'
const verified: Account = { id: 'a', username: 'Ada', status: 'active', createdAt: past, address: 'a***@example.test', emailVerifiedAt: past, verificationDeadline: null, deletionDeadline: null, providers: [] }
const states = (values: Partial<Account>) => accountStates({ ...verified, ...values }, now).map(([text]) => text)

test('the state of an account tells apart what the stored status does not', () => {
  expect(states({})).toEqual(['Active'])
  expect(states({ emailVerifiedAt: null, verificationDeadline: future })).toEqual(['Not verified'])
  expect(states({ emailVerifiedAt: null, verificationDeadline: past })).toEqual(['Verification expired'])
  expect(states({ status: 'suspended', emailVerifiedAt: null, verificationDeadline: past })).toEqual(['Suspended', 'Verification expired'])
  expect(states({ status: 'deleted', deletionDeadline: future })).toEqual(['Deleted, can come back'])
  expect(states({ status: 'deleted', deletionDeadline: past })).toEqual(['Deleted, removal due'])
})
