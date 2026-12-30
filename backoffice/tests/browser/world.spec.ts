import { expect, test } from '@playwright/test'
import { core } from './session'
import { enroll, enter, heading, picture } from './staff'

test('a viewer follows an account to its character and its ship', async ({ page }) => {
  await page.goto('/accounts/00000001-0000-4000-8000-000000000100')
  await enroll(page)
  await enter(page)
  await page.getByRole('link', { name: 'character run:second' }).click()
  await expect(heading(page)).toHaveText('Character')
  const value = (label: string) => page.getByText(label, { exact: true }).locator('xpath=following-sibling::dd')
  await expect(value('Presence')).toContainText('In the game')
  await expect(value('Presence')).toContainText('Live, ')
  await expect(value('Place')).toContainText('0.9, 0, -3.6 m')
  await expect(value('Fed')).toContainText('25 %')
  await picture(page, 'character')
  await page.getByRole('link', { name: 'ship ship:run:second' }).click()
  await expect(heading(page)).toHaveText('Ship')
  await expect(value('Motion')).toContainText('In orbit, 5,000 m/s')
  // All digits, also those that a rounded number would lose.
  await expect(value('Place')).toContainText('6471000.123456789, -1e-7, 42 m')
  // The world of this test tells nothing about the systems, so they are the stored ones and say so.
  await expect(value('Core')).toContainText('100 %, normal. No upgrades')
  await expect(value('Core')).toContainText('Stored, ')
  await picture(page, 'ship')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)

  // What Core answers while no world runs.
  await page.route(core + '/api/v1/admin/ships/*', async route => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...await response.json(), place: { state: 'unavailable' }, motion: { state: 'unavailable' }, door: { state: 'unavailable' } } })
  })
  await page.getByRole('button', { name: 'Refresh' }).click()
  await expect(value('Motion')).toHaveText('Not available right now')
  await expect(value('Core')).toContainText('Stored, ')
})

test('the lists tell the living from the dead and the lost', async ({ page }) => {
  await page.goto('/characters')
  await enroll(page)
  await enter(page)
  const rows = page.getByRole('row')
  await expect(rows).toHaveCount(26)
  await expect(rows.nth(1)).toContainText('Starvation')
  await expect(rows.nth(2)).toContainText('In the game')
  await expect(rows.nth(3)).toContainText('Not in the game')
  await picture(page, 'characters')
  await page.getByRole('button', { name: 'Next' }).click()
  await expect(rows).toHaveCount(8)
  await page.getByLabel('ID', { exact: true }).fill('run:sec')
  await expect(rows).toHaveCount(2)

  await page.goto('/ships')
  await expect(rows).toHaveCount(26)
  await picture(page, 'ships')
  await page.getByRole('combobox', { name: 'Status' }).click()
  await page.getByRole('option', { name: 'Lost' }).click()
  await expect(rows).toHaveCount(2)
  await page.getByRole('link', { name: 'ship ship:run:first' }).click()
  await expect(page.getByRole('heading', { name: 'Wreck' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Systems' })).toHaveCount(0)
  await page.getByRole('link', { name: 'character run:first' }).click()
  await expect(page.getByText('Last place')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Condition' })).toHaveCount(0)
  await page.goto('/ships/none')
  await expect(page.getByText('There is no such record.')).toBeVisible()
})
