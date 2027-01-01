import { expect, test } from '@playwright/test'
import { core } from './session'
import { enroll, enter, picture } from './staff'

test('the dashboard has the numbers of the records and opens their lists', async ({ page }) => {
  await page.goto('/')
  await enroll(page)
  await enter(page)
  const card = (name: string) => page.getByRole('region', { name, exact: true })
  await expect(card('Players in the game')).toContainText('1Live')
  await expect(card('Accounts')).toContainText('Active42Never verified1Suspended1Deleted1')
  await expect(card('Characters')).toContainText('Alive31Dead1')
  await expect(card('Health')).toContainText('Mail worker')
  await expect(card('Starting sites')).toContainText('At most 13 left3 of 16 published sites are reserved.')
  // The accounts of this test are 40 days old.
  await expect(card('New accounts in the last 30 days')).toContainText('0 in whole days')
  await page.getByRole('button', { name: '90 days' }).click()
  const chart = card('New accounts in the last 90 days')
  await expect(chart).toContainText('44 in whole days')
  await expect(page).toHaveURL('/?days=90')
  await chart.scrollIntoViewIfNeeded()
  await expect(chart.locator('.recharts-bar-rectangle path').first()).toBeVisible()
  await page.screenshot({ path: `test-results/dashboard-${test.info().project.name}.png`, fullPage: true })
  await chart.getByText('Show the numbers').click()
  const counted = await chart.getByRole('row').getByRole('cell').allInnerTexts()
  expect(counted.filter((_, at) => at % 2).reduce((sum, text) => sum + Number(text), 0)).toBe(44)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await card('Accounts').getByRole('link', { name: 'Suspended' }).click()
  await expect(page.getByRole('row')).toHaveCount(2)
  await expect(page.getByRole('row').nth(1)).toContainText('Blocked')
})

test('a figure without a source says so, and one that is not allowed is not there', async ({ page }) => {
  await page.route(core + '/api/v1/admin/dashboard?*', async route => {
    if (route.request().method() !== 'GET') return route.continue()
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...await response.json(), connected: { state: 'unavailable' }, accounts: null, registrations: { state: 'unavailable' },
      startingSites: { state: 'known', source: 'durable', observedAt: new Date().toISOString(), value: { published: 16, reserved: 16, unreserved: 0, planets: [{ id: 'planet-1', published: 16, reserved: 16, unreserved: 0 }], more: false } } } })
  })
  await page.goto('/')
  await enroll(page)
  await enter(page)
  await expect(page.getByRole('region', { name: 'Players in the game' })).toContainText('Not available right now')
  await expect(page.getByRole('region', { name: /New accounts/ })).toContainText('Not available right now')
  await expect(page.getByRole('region', { name: 'Starting sites' }).getByRole('alert')).toContainText('Nobody can begin a new run')
  await expect(page.getByRole('region', { name: 'Accounts', exact: true })).toHaveCount(0)
  await picture(page, 'dashboard-outage')
})
