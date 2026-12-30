import { createHmac, randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import { core } from './session'

const password = 'synthetic staff password'

async function control(action: string, values: Record<string, string> = {}) {
  const response = await fetch(`http://127.0.0.1:4177/${action}?` + new URLSearchParams(values))
  if (!response.ok) throw Error(await response.text())
  return await response.json() as string
}

/** The authenticator app of a member. */
function codeOf(key: string, steps = 0) {
  const bits = [...key.replaceAll(' ', '')].map(letter => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(letter).toString(2).padStart(5, '0')).join('')
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + steps))
  const digest = createHmac('sha1', Buffer.from(bits.match(/.{8}/g)!.map(byte => parseInt(byte, 2)))).update(counter).digest()
  return String((digest.readUInt32BE(digest[19]! & 15) & 0x7fffffff) % 1_000_000).padStart(6, '0')
}

const heading = (page: Page) => page.getByRole('heading', { level: 1 })
const picture = (page: Page, name: string) => page.screenshot({ path: `test-results/${name}-${test.info().project.name}.png` })

/** Goes through the first setup on the page itself. */
async function enroll(page: Page, role = 'viewer') {
  await control('clear-limits')
  const name = 'test-' + randomUUID().slice(0, 8)
  const enrollment = await control('add', { name, role })
  await page.getByRole('button', { name: 'I have an enrollment code' }).click()
  await page.getByLabel('Enrollment code').fill(enrollment)
  await page.getByLabel('New password', { exact: true }).fill(password)
  await page.getByLabel('New password again').fill(password)
  await page.getByRole('button', { name: 'Next' }).click()
  await expect(heading(page)).toHaveText('Connect your authenticator app')
  const key = await page.locator('code').innerText()
  await page.getByLabel('Code from the app').fill(codeOf(key))
  if (role === 'super-admin') await picture(page, 'authenticator')
  await page.getByRole('button', { name: 'Finish' }).click()
  await expect(heading(page)).toHaveText('Save your recovery codes')
  const codes = await page.getByRole('list', { name: 'Recovery codes' }).getByRole('listitem').allInnerTexts()
  expect(codes).toHaveLength(10)
  return { name, key, codes }
}
/** What the browser tells the page when somebody returns to its tab. */
const comeBack = (page: Page) => page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange', { bubbles: true })) })
const enter = (page: Page) => page.getByRole('button', { name: 'I have saved them' }).click()
async function firstStep(page: Page, name: string, secret = password) {
  await page.getByLabel('Staff name').fill(name)
  await page.getByLabel('Password').fill(secret)
  await page.getByLabel('Password').press('Enter')
}

test('a member sets up access, reloads, signs out and comes back to the same address', async ({ page }) => {
  const answers: string[] = []
  page.on('response', async response => { if (response.url().startsWith(core)) answers.push(await response.text().catch(() => '')) })
  const files: string[] = []
  page.on('request', request => files.push(request.url()))
  await page.goto('/stasis-pods')
  await expect(heading(page)).toHaveText('Sign in')
  await expect(page.getByLabel('Staff name')).toBeFocused()
  await expect(page.getByRole('navigation')).toHaveCount(0)
  // Not even the file of the page is loaded.
  expect(files.filter(url => /not-ready/.test(url))).toEqual([])
  await picture(page, 'sign-in')
  const { name, key, codes } = await enroll(page, 'super-admin')
  // The session exists already. Going to a password manager and back must not take the codes away.
  await comeBack(page)
  await page.waitForTimeout(300)
  await expect(page.getByText(codes[0]!)).toBeVisible()
  await picture(page, 'recovery-codes')
  await enter(page)
  await expect(heading(page)).toHaveText('Stasis Pods')
  await picture(page, 'signed-in')
  await page.reload()
  await expect(heading(page)).toHaveText('Stasis Pods')

  const kept = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.cookie, location.href]))
  expect(kept).toBe(JSON.stringify([{}, {}, '', 'http://127.0.0.1:4174/stasis-pods']))
  const [cookie] = await page.context().cookies(core)
  expect(cookie).toMatchObject({ name: '__Host-salimon-admin', httpOnly: true, secure: true, sameSite: 'Strict' })
  expect(answers.join()).not.toContain(cookie!.value)

  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(heading(page)).toHaveText('Sign in')
  await expect(page.getByText('Your session has ended')).toHaveCount(0)
  expect(await page.context().cookies(core)).toEqual([])
  // The old cookie opens nothing any more, also without the site.
  expect((await fetch(core + '/api/v1/admin/auth/me', { headers: { cookie: `${cookie!.name}=${cookie!.value}` } })).status).toBe(401)

  await firstStep(page, name)
  await expect(heading(page)).toHaveText('Second step')
  await page.getByLabel('Code from the app').fill(codeOf(key))
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('alert')).toContainText('This code was not accepted')
  await picture(page, 'refused')
  await page.getByLabel('Code from the app').fill(codeOf(key, 1))
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(heading(page)).toHaveText('Stasis Pods')
})

test('wrong proofs, a half sign-in and a player open nothing', async ({ page }) => {
  await page.goto('/mail')
  const { name, codes } = await enroll(page)
  await enter(page)
  await page.getByRole('button', { name: 'Sign out' }).click()
  await page.getByRole('button', { name: 'Next' }).click()
  await expect(page.getByText('Fill this in')).toHaveCount(2)
  await firstStep(page, name, 'not the right password')
  await expect(page.getByRole('alert')).toHaveText('Name or password is wrong.')
  await firstStep(page, name)
  await expect(heading(page)).toHaveText('Second step')
  await page.reload()
  await expect(heading(page)).toHaveText('Sign in')
  await expect(page.getByRole('navigation')).toHaveCount(0)
  // Cookies of a player, as a browser would also send them to Core.
  await page.context().addCookies(['access', 'refresh'].map(kind => ({ name: '__Host-salimon-' + kind, value: 'x'.repeat(43), url: 'https://127.0.0.1', secure: true })))
  await page.reload()
  await expect(heading(page)).toHaveText('Sign in')

  await firstStep(page, name)
  await page.getByRole('button', { name: 'Use a recovery code' }).click()
  await expect(page.getByLabel('Recovery code')).toBeFocused()
  await page.getByLabel('Recovery code').fill(codes[3]!)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(heading(page)).toHaveText('Mail')
})

test('a session that ends takes the page away and says so', async ({ page }) => {
  await page.goto('/ships')
  const { name } = await enroll(page, 'operator')
  await enter(page)
  await expect(heading(page)).toHaveText('Ships')
  await comeBack(page)
  await expect(heading(page)).toHaveText('Ships')
  await control('end-sessions', { name })
  await comeBack(page)
  await expect(page.getByText('Your session has ended. Sign in again.')).toBeVisible()
  await expect(page.getByRole('navigation')).toHaveCount(0)
  await control('disable', { name })
  await firstStep(page, name)
  await expect(page.getByRole('alert')).toHaveText('Name or password is wrong.')
})

test('the role decides what is offered, and a lost Core does not sign anybody out', async ({ page }, { project }) => {
  await page.goto('/')
  await enroll(page)
  await enter(page)
  await expect(heading(page)).toHaveText('Dashboard')
  await page.route(core + '/api/v1/admin/auth/logout', route => route.abort())
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page.getByText('You are still signed in.')).toBeVisible()
  await expect(heading(page)).toHaveText('Dashboard')
  await page.unroute(core + '/api/v1/admin/auth/logout')

  // No role lacks a read permission of phase 1, so only here Core's true answer is changed.
  await page.route(core + '/api/v1/admin/auth/me', async route => {
    const response = await route.fetch(), body = await response.json() as { permissions: string[] }
    await route.fulfill({ response, json: { ...body, permissions: body.permissions.filter(one => one !== 'mail.read' && one !== 'system.read') } })
  })
  await page.goto('/mail')
  await expect(page.getByText('Your role does not allow this.')).toBeVisible()
  if (project.name === 'narrow') await page.getByRole('button', { name: 'Open the menu' }).click()
  await expect(page.getByRole('navigation').getByRole('link')).toHaveCount(7)
  await expect(page.getByRole('navigation').getByText('Operations')).toHaveCount(0)
  await page.unroute(core + '/api/v1/admin/auth/me')

  await page.route(core + '/**', route => route.fulfill({ status: 503, headers: { 'access-control-allow-origin': 'http://127.0.0.1:4174', 'access-control-allow-credentials': 'true' } }))
  await page.reload()
  await expect(page.getByText('Core cannot read this right now.')).toBeVisible({ timeout: 10_000 })
  await expect(page.getByLabel('Staff name')).toHaveCount(0)
  await page.unroute(core + '/**')
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(heading(page)).toHaveText('Mail')
})
