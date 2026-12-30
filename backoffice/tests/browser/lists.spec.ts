import { expect, test, type Page, type Route } from '@playwright/test'

test.use({ baseURL: 'http://127.0.0.1:4175' })

const day = 86_400_000
const all = Array.from({ length: 60 }, (_, index) => ({
  id: `thing-${String(index).padStart(3, '0')}`, name: index === 1 ? null : `${index % 2 ? 'Bea' : 'Ada'} ${index}`, status: index % 3 ? 'active' : 'ended',
  createdAt: new Date(Date.parse('2026-12-30T09:00:00Z') - index * day).toISOString(),
  mass: index === 0 ? { state: 'known', value: 12_500, source: 'live', observedAt: '2026-12-30T09:00:00Z' } : { state: index === 1 ? 'unknown' : 'unavailable' },
  passwordHash: 'must-never-show',
}))
const headers = { 'access-control-allow-origin': 'http://127.0.0.1:4175', 'access-control-allow-credentials': 'true', 'access-control-expose-headers': 'Retry-After, X-Request-Id' }
const answer = (route: Route, body: unknown, status = 200, more = {}) => route.fulfill({ status, json: body, headers: { ...headers, ...more } })

/** Answers as Core is specified to: it filters, sorts and divides. Returns what it was asked. */
async function core(page: Page, before: (query: URLSearchParams, route: Route) => Promise<unknown> | undefined = () => undefined) {
  const asked: string[] = []
  await page.route('https://core.example.test/**', async route => {
    const url = new URL(route.request().url())
    const id = url.pathname.split('/things/')[1]
    if (id) return answer(route, all.find(thing => thing.id === id) ?? {}, all.some(thing => thing.id === id) ? 200 : 404)
    asked.push(url.search)
    const handled = before(url.searchParams, route)
    if (handled) return handled
    const { search = '', status, sort, limit, cursor = '0' } = Object.fromEntries(url.searchParams)
    const found = all.filter(thing => (thing.name ?? '').startsWith(search) && (!status || thing.status === status))
    if (sort === 'createdAt') found.reverse()
    const end = Number(cursor) + Number(limit)
    return answer(route, { items: found.slice(Number(cursor), end), nextCursor: end < found.length ? String(end) : null })
  })
  return asked
}
const rows = (page: Page) => page.getByRole('row')

test('pages, sorts and filters on the server, and a link brings it back', async ({ page }, { project }) => {
  const asked = await core(page)
  await page.goto('/')
  await expect(rows(page)).toHaveCount(26)
  expect(asked).toEqual(['?sort=-createdAt&limit=25'])
  await expect(page.getByRole('columnheader', { name: 'Created' })).toHaveAttribute('aria-sort', 'descending')
  await expect(page.getByRole('row').nth(1)).toContainText('12,500 g')
  await expect(page.getByRole('row').nth(1)).toContainText('Live, 2026-12-30 09:00:00 UTC')
  await expect(page.getByRole('row').nth(2)).toContainText('Unknown')
  await expect(page.getByRole('row').nth(3)).toContainText('Not available right now')
  await expect(page.locator('body')).not.toContainText('must-never-show')
  await page.screenshot({ path: `test-results/list-${project.name}.png` })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)

  await page.getByRole('button', { name: 'Next' }).click()
  await expect(page).toHaveURL(/cursor=25/)
  await expect(rows(page).nth(1)).toContainText('thing-025')
  await page.getByRole('button', { name: 'Next' }).click()
  await expect(rows(page)).toHaveCount(11)
  await expect(page.getByRole('button', { name: 'Next' })).toBeDisabled()
  await page.getByRole('button', { name: 'Previous' }).click()
  await expect(rows(page).nth(1)).toContainText('thing-025')

  // Another question starts at its first page.
  await page.getByRole('combobox', { name: 'Status' }).click()
  await page.getByRole('option', { name: 'Ended' }).click()
  await expect(page).not.toHaveURL(/cursor/)
  await expect(rows(page)).toHaveCount(21)
  await page.getByRole('button', { name: 'Created' }).press('Enter')
  await expect(rows(page).nth(1)).toContainText('thing-057')
  await expect(page).toHaveURL('/?status=ended&sort=createdAt')
  await page.reload()
  await expect(rows(page).nth(1)).toContainText('thing-057')
  await expect(page.getByRole('columnheader', { name: 'Created' })).toHaveAttribute('aria-sort', 'ascending')
  expect(asked.at(-1)).toBe('?status=ended&sort=createdAt&limit=25')
  await page.goBack()
  await expect(rows(page).nth(1)).toContainText('thing-000')
})

test('typing asks once, starts at the first page, and a late answer to an old question changes nothing', async ({ page }) => {
  let release = () => {}
  const failed: string[] = []
  page.on('requestfailed', request => failed.push(new URL(request.url()).search))
  const asked = await core(page, query => query.get('search') === 'A' ? new Promise<void>(resolve => { release = resolve }) : undefined)
  await page.goto('/?cursor=25')
  await expect(rows(page).nth(1)).toContainText('thing-025')
  const search = page.getByRole('searchbox', { name: 'Name' })
  await search.fill('A')
  await expect.poll(() => asked.at(-1)).toBe('?search=A&sort=-createdAt&limit=25')
  await expect(page.getByRole('region', { name: 'Table of things' })).toHaveAttribute('aria-busy', 'true')
  await search.fill('')
  await search.pressSequentially('Bea 5', { delay: 20 })
  await expect(rows(page)).toHaveCount(7)
  await expect.poll(() => failed).toEqual(['?search=A&sort=-createdAt&limit=25'])
  release()
  await expect(rows(page)).toHaveCount(7)
  expect(asked.filter(query => query.includes('search=')).length).toBe(2)
  await search.fill('Zoe')
  await expect(page.getByText('No things match these filters.')).toBeVisible()
  await page.getByRole('button', { name: 'Clear filters' }).click()
  await expect(search).toHaveValue('')
  await expect(rows(page)).toHaveCount(26)
})

test('each failure has its own words, and only some can be tried again', async ({ page }) => {
  let status = 403
  await core(page, (_, route) => status === 200 ? undefined : answer(route, { message: 'mongodb://secret' }, status, { 'x-request-id': 'r-77' }))
  const alert = page.getByRole('alert')
  await page.goto('/')
  await expect(alert).toContainText('Your role does not allow this.')
  await expect(alert).toContainText('Request r-77')
  await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(0)
  status = 503
  await page.reload()
  await expect(alert).toContainText('Core cannot read this right now.', { timeout: 10_000 })
  await expect(page.locator('body')).not.toContainText('mongodb')
  status = 200
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(rows(page)).toHaveCount(26)
  status = 400
  await page.goto('/?cursor=broken')
  await expect(alert).toContainText('Core did not accept this request.')
  status = 200
  await page.getByRole('button', { name: 'Go to the first page' }).click()
  await expect(rows(page)).toHaveCount(26)
})

test('a record opens from the keyboard, copies its ID and refreshes', async ({ page, context }, { project }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await core(page)
  await page.goto('/?search=Ada')
  const link = page.getByRole('link', { name: 'thing thing-000' })
  await link.focus()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'Copy thing thing-000' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByText('Copied').first()).toBeAttached()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('thing-000')
  await link.press('Enter')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Thing')
  await expect(page.getByRole('definition').filter({ hasText: '12,500 g' })).toBeVisible()
  await expect(page.locator('body')).not.toContainText('must-never-show')
  await page.screenshot({ path: `test-results/detail-${project.name}.png` })
  await page.unrouteAll()
  await page.route('https://core.example.test/**', route => answer(route, {}, 404))
  await page.getByRole('button', { name: 'Refresh' }).click()
  await expect(page.getByRole('alert')).toContainText('There is no such record.')
  await expect(page.getByText('12,500 g')).toHaveCount(0)
})
