import { globSync, readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { core, session } from './session'

test.beforeEach(({ page }) => page.route(core + '/**', route => route.fulfill({ json: session, headers: { 'access-control-allow-origin': 'http://127.0.0.1:4174', 'access-control-allow-credentials': 'true' } })))

test('every section opens from the menu, by its address and after a reload', async ({ page }, { project }) => {
  const failures: string[] = []
  page.on('pageerror', error => failures.push(String(error)))
  page.on('console', message => { if (message.type() === 'error') failures.push(message.text()) })
  const requests: string[] = []
  page.on('request', request => { if (new URL(request.url()).origin !== 'http://127.0.0.1:4174') requests.push(request.url()) })
  await page.goto('/')
  const menu = page.getByRole('navigation', { name: 'Main' })
  const openMenu = async () => { if (project.name === 'narrow') await page.getByRole('button', { name: 'Open the menu' }).click() }
  await openMenu()
  await expect(menu.getByRole('link')).toHaveText(['Dashboard', 'Accounts', 'Characters', 'Ships', 'Inventories', 'Stasis Pods', 'Celestial bodies', 'Universe', 'System health', 'Mail', 'Audit log'])
  await menu.getByRole('link', { name: 'Stasis Pods' }).click()
  await expect(page).toHaveURL('/stasis-pods')
  const heading = page.getByRole('heading', { level: 1 })
  await expect(heading).toHaveText('Stasis Pods')
  await expect(heading).toBeFocused()
  await expect(page).toHaveTitle('Stasis Pods · Salimon Backoffice')
  if (project.name === 'narrow') await expect(menu).toBeHidden()
  await page.reload()
  await expect(heading).toHaveText('Stasis Pods')
  await openMenu()
  await expect(menu.locator('[aria-current=page]')).toHaveText('Stasis Pods')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: `test-results/shell-${project.name}.png` })
  expect(failures).toEqual([])
  expect(requests).toContain(core + '/api/v1/admin/auth/me')
  expect(requests.filter(url => !url.startsWith(core + '/api/v1/admin/'))).toEqual([])
})

test('the keyboard reaches the content, the menu and an unknown address', async ({ page }, { project }) => {
  await page.goto('/nothing/here')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Page not found')
  const skip = page.getByRole('link', { name: 'Skip to content' })
  await skip.focus()
  await expect(skip).toBeInViewport()
  await page.keyboard.press('Enter')
  await expect(page.locator('main')).toBeFocused()
  if (project.name === 'narrow') {
    const button = page.getByRole('button', { name: 'Open the menu' })
    await button.press('Enter')
    await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('navigation', { name: 'Main' })).toBeHidden()
    await expect(button).toBeFocused()
  }
  await page.goto('/')
  if (project.name === 'narrow') await page.getByRole('button', { name: 'Open the menu' }).click()
  const mail = page.getByRole('link', { name: 'Mail' })
  await mail.focus()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Tab')
  expect(await mail.evaluate(link => getComputedStyle(link).outlineStyle)).toBe('solid')
  await page.screenshot({ path: `test-results/focus-${project.name}.png` })
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL('/mail')
})

test('a page that cannot load leaves the menu and can be tried again', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Dashboard')
  await page.route(/\/assets\/not-found/, route => route.abort())
  await page.evaluate(() => { history.pushState(null, '', '/gone'); dispatchEvent(new PopStateEvent('popstate')) })
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('This page has a problem')
  await expect(page.getByText('Salimon Backoffice', { exact: true })).toBeVisible()
  await page.unroute(/\/assets\/not-found/)
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Page not found')
})

test('the built files hold the address of Core and no other variable', ({}, { project }) => {
  test.skip(project.name !== 'desktop', 'The files do not depend on the window')
  const files = globSync('dist/**/*.{js,html,css}').map(file => readFileSync(file, 'utf8')).join('')
  expect(files).toContain(core)
  expect(files).not.toContain('must-not-be-built-in')
  // The example records of the tests stay in the tests.
  expect(files).not.toMatch(/fixture|Start of the name/i)
  expect(globSync('dist/**/*.map')).toEqual([])
})
