import { expect, test } from '@playwright/test'
import { core } from './session'
import { enroll, enter, picture } from './staff'

test('a viewer sees what works, and the page follows it by itself', async ({ page }) => {
  await page.goto('/system')
  await enroll(page)
  await enter(page)
  const value = (label: string) => page.getByText(label, { exact: true }).locator('xpath=following-sibling::dd').first()
  await expect(value('Game world')).toHaveText('Healthy')
  await expect(value('Mail worker')).toHaveText('Has a problem')
  await expect(value('Mail events')).toHaveText('Unknown')
  await expect(value('Last saved')).toHaveText('2.4 s ago')
  await picture(page, 'system')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)

  await page.clock.install()
  const first = page.waitForResponse(response => response.url().endsWith('/system/health') && response.request().method() === 'GET')
  await page.reload()
  const answer = await (await first).json()
  await expect(value('Game world')).toHaveText('Healthy')
  const asked: (string | undefined)[] = []
  await page.route(core + '/api/v1/admin/system/health', async route => {
    if (route.request().method() !== 'GET') return route.continue()
    asked.push(route.request().headers()['x-background'])
    await route.fulfill({ json: { ...answer, simulation: { status: 'unavailable', regions: [] } }, headers: { 'access-control-allow-origin': 'http://127.0.0.1:4174', 'access-control-allow-credentials': 'true' } })
  })
  await page.clock.runFor(31_000)
  await expect(value('Game world')).toHaveText('Does not work')
  await page.getByRole('button', { name: 'Refresh' }).click()
  // Only what somebody asks for makes the session last longer.
  await expect.poll(() => asked).toEqual(['1', undefined])
})

test('a viewer reads the mail queue without any address', async ({ page }) => {
  await page.goto('/mail')
  await enroll(page)
  await enter(page)
  const rows = page.getByRole('row')
  await expect(rows).toHaveCount(26)
  await expect(rows.nth(1)).toContainText('blocked after a bounce')
  await expect(rows.nth(2)).toContainText('Tries again')
  await picture(page, 'mail')
  await page.getByRole('combobox', { name: 'Status' }).click()
  await page.getByRole('option', { name: 'Failed' }).click()
  await expect(rows).toHaveCount(2)
  await expect(page.locator('body')).not.toContainText(/must-never-show|@/)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})
