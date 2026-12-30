import { expect, test } from 'vitest'
import { readState, requestValues, type ListQuestions } from './state'

const questions: ListQuestions = {
  filters: [{ kind: 'text', name: 'search', label: 'Name', maxLength: 5 }, { kind: 'choice', name: 'status', label: 'Status', options: [{ value: 'active', label: 'Active' }] }],
  sorts: [{ column: 'createdAt', descending: true }, { column: 'createdAt', descending: false }, { column: 'name', descending: false }],
}
const read = (query: string) => requestValues(readState(new URLSearchParams(query), questions))

test('a link says exactly what Core is asked', () => {
  expect(read('search=ada&status=active&sort=name&limit=50&cursor=abc')).toEqual({ search: 'ada', status: 'active', sort: 'name', limit: 50, cursor: 'abc' })
})

test('a search decides the sort and waits for a text that Core accepts', () => {
  const searching: ListQuestions = { ...questions, filters: [{ kind: 'text', name: 'search', label: 'Name', pattern: /^\w{3,}$/, sortedBy: 'name' }] }
  const ask = (query: string) => requestValues(readState(new URLSearchParams(query), searching))
  expect(ask('search=ada&sort=createdAt')).toEqual({ search: 'ada', sort: 'name', limit: 25, cursor: undefined })
  expect(ask('search=ad&sort=createdAt')).toEqual({ sort: 'createdAt', limit: 25, cursor: undefined })
})

test('what the list does not offer never reaches Core', () => {
  expect(read('search=toolong&status=root&sort=passwordHash&limit=100000&$where=1')).toEqual({ sort: '-createdAt', limit: 25, cursor: undefined })
  expect(read('sort=-name')).toMatchObject({ sort: '-createdAt' })
})
