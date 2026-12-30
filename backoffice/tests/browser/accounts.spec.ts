import { expect, test } from '@playwright/test'
import { core } from './session'
import { enroll, enter, heading, picture } from './staff'

const morgan = '00000001-0000-4000-8000-000000000100'

test('an operator finds an account, its characters and its sessions', async ({ page }) => {
  const asked: string[] = []
  page.on('request', request => { if (request.url().startsWith(core)) asked.push(`${request.method()} ${request.url().slice((core + '/api/v1/admin/').length)}`) })
  await page.goto('/accounts')
  await enroll(page, 'operator')
  await enter(page)
  const rows = page.getByRole('row')
  await expect(rows).toHaveCount(26)
  await expect(rows.nth(1)).toContainText('Leaving')
  await expect(rows.nth(1)).toContainText('Deleted, can come back')
  await expect(rows.nth(3)).toContainText('Not verified')
  await expect(rows.nth(4)).toContainText('m***@example.test')
  await picture(page, 'accounts')
  await page.getByRole('button', { name: 'Next' }).click()
  await expect(rows).toHaveCount(20)

  await page.getByLabel('Username').fill('pi')
  await expect(page.getByLabel('Username')).toHaveAttribute('aria-invalid', 'true')
  await expect(rows).toHaveCount(20)
  await page.getByLabel('Username').fill('PILOT_1')
  await expect(rows).toHaveCount(11)
  await expect(rows.nth(1)).toContainText('Pilot_10')
  expect(asked.at(-1)).toBe('GET accounts?search=PILOT_1&sort=username&limit=25')
  await page.getByRole('combobox', { name: 'Status' }).click()
  await page.getByRole('option', { name: 'Suspended' }).click()
  await expect(page.getByText('No accounts match these filters.')).toBeVisible()

  await page.getByRole('textbox', { name: 'Mail address' }).fill('nobody@example.test')
  await page.getByRole('button', { name: 'Find' }).click()
  await expect(page.getByText('No account has this address.')).toBeVisible()
  await page.getByRole('textbox', { name: 'Mail address' }).fill('Morgan@example.test')
  await page.getByRole('textbox', { name: 'Mail address' }).press('Enter')
  await expect(page).toHaveURL('/accounts/' + morgan)
  await expect(heading(page)).toHaveText('Account')
  expect(asked.join()).not.toMatch(/morgan|nobody/i)

  await expect(page.getByRole('heading', { name: 'Morgan' })).toBeVisible()
  await expect(page.getByText('Google')).toBeVisible()
  await expect(page.getByText('morgan@example.test')).toHaveCount(0)
  await page.getByRole('button', { name: 'Show the whole address' }).click()
  await expect(page.getByText('morgan@example.test')).toBeVisible()
  await expect(rows.nth(1)).toContainText('Alive')
  await expect(rows.nth(2)).toContainText('Starvation')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await picture(page, 'account')

  // Not read before somebody asks for them, because each read is recorded.
  expect(asked.filter(one => one.includes('/sessions'))).toEqual([])
  await page.getByRole('link', { name: 'Sessions of this account' }).click()
  await expect(rows).toHaveCount(3)
  await expect(rows.nth(1)).toContainText('Open')
  await expect(rows.nth(2)).toContainText('Revoked')
  await picture(page, 'account-sessions')
  await page.goBack()
  await expect(page.getByText('m***@example.test')).toBeVisible()
  await expect(page.locator('body')).not.toContainText('must-never-show')
  // Everything but the address search only reads.
  expect(asked.filter(one => !/^(GET|OPTIONS) /.test(one) && !/ auth\//.test(one))).toEqual(['POST accounts/find-by-address', 'POST accounts/find-by-address'])
})

test('a viewer is offered no address, and an unknown account is no error of the site', async ({ page }) => {
  await page.goto('/accounts/' + morgan)
  await enroll(page)
  await enter(page)
  await expect(page.getByText('m***@example.test')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Show the whole address' })).toHaveCount(0)
  // Also when the page is not the one that asks.
  expect(await page.evaluate(url => fetch(url, { credentials: 'include' }).then(({ status }) => status), `${core}/api/v1/admin/accounts/${morgan}/address`)).toBe(403)
  await page.goto('/accounts')
  await expect(page.getByRole('row')).toHaveCount(26)
  await expect(page.getByRole('textbox', { name: 'Mail address' })).toHaveCount(0)
  await page.goto('/accounts/' + morgan.replace('100', '999'))
  await expect(page.getByText('There is no such record.')).toBeVisible()
})
