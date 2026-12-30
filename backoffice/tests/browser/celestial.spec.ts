import { expect, test } from '@playwright/test'
import { core } from './session'
import { enroll, enter, heading, picture } from './staff'

test('a viewer goes from the star to its planet and station and to the publication', async ({ page }) => {
  await page.goto('/celestial-bodies')
  await enroll(page)
  await enter(page)
  const rows = page.getByRole('row')
  await expect(rows).toHaveCount(4)
  await picture(page, 'celestial-bodies')
  await page.getByRole('combobox', { name: 'Type' }).click()
  await page.getByRole('option', { name: 'Star' }).click()
  await expect(rows).toHaveCount(2)
  await rows.nth(1).getByRole('link', { name: /star$/ }).click()
  await expect(heading(page)).toHaveText('Celestial body')
  await expect(page.getByRole('heading', { name: 'Orbit' })).toHaveCount(0)
  await page.getByRole('link', { name: 'Bodies that move around it' }).click()
  await expect(rows).toHaveCount(2)
  await rows.nth(1).getByRole('link', { name: /p00$/ }).click()
  await expect(page.getByText('63770005917.56689 m')).toBeVisible()
  await picture(page, 'celestial-body')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.goto('/celestial-bodies/s000007-orbital-1')
  await expect(page.getByText('Not published')).toHaveCount(2)
  await page.goto('/world-publications')
  await expect(rows).toHaveCount(11)
  await picture(page, 'world-publications')

  await page.route(core + '/api/v1/admin/celestial-bodies?*', route => route.fulfill({ status: 503, json: {}, headers: { 'access-control-allow-origin': 'http://127.0.0.1:4174', 'access-control-allow-credentials': 'true' } }))
  await page.goto('/celestial-bodies')
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(rows).toHaveCount(0)
})
