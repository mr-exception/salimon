import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { expect, test, type Page } from '@playwright/test'
import { securityHeaders } from '../../scripts/security-headers.ts'
import { codeOf, enter, heading, password } from '../browser/staff'

const site = 'https://backoffice.salimon.localhost:8443', core = 'https://core.salimon.localhost:8443', play = 'https://play.salimon.localhost:8443'
const stack = (...args: string[]) => execFileSync('docker', ['compose', '--env-file', '/dev/null', '-p', 'salimon-packaged', '-f', fileURLToPath(new URL('compose.yml', import.meta.url)), ...args], { encoding: 'utf8' })

/** What a page learns when its script asks Core with the cookies of the browser. */
const ask = (page: Page, path: string, init: RequestInit = {}) => page.evaluate(async ([url, options]) => {
  try {
    const response = await fetch(url, { credentials: 'include', ...options })
    return response.status
  } catch { return 'blocked' }
}, [core + '/api/v1/admin/' + path, init] as const)

test('the image serves the site without root, with its headers and the right caching', async ({ page }) => {
  expect(Number(stack('exec', '-T', 'backoffice', 'id', '-u'))).toBeGreaterThan(0)
  const wanted = securityHeaders(core)
  const open = async (path: string) => {
    const response = (await page.goto(site + path))!
    const headers = await response.headersArray()
    for (const [name, value] of wanted) expect(headers.filter(header => header.name.toLowerCase() === name.toLowerCase()).map(header => header.value), path + ' ' + name).toEqual([value])
    return { status: response.status(), cache: headers.filter(header => header.name.toLowerCase() === 'cache-control').map(header => header.value).join(), text: await response.text() }
  }
  const index = await open('/')
  expect(index).toMatchObject({ status: 200, cache: 'no-cache' })
  // Addresses of the site, also with an ID that looks like a file.
  for (const path of ['/accounts', '/ships/ship%3Arun.js']) expect(await open(path)).toEqual(index)
  const script = /\/assets\/[^"]+\.js/.exec(index.text)![0]
  const built = await open(script)
  expect(built).toMatchObject({ status: 200, cache: 'public, max-age=31536000, immutable' })
  expect(built.text).toContain(core)
  const missing = await open('/assets/missing.js')
  expect(missing).toMatchObject({ status: 404, cache: '' })
  expect(missing.text).not.toContain('id="root"')
  expect((await open('/health')).text).toBe('ok\n')
})

test('a member signs in, reads accounts from Core, and nobody else can', async ({ page, context }) => {
  const problems: string[] = []
  page.on('console', message => { if (message.type() === 'error' && !/401/.test(message.text())) problems.push(message.text()) })
  page.on('pageerror', error => problems.push(String(error)))
  stack('exec', '-T', 'mongo', 'mongosh', '--quiet', 'salimon_packaged', '--eval', `db.accounts.insertOne({ _id: '00000001-0000-4000-8000-000000000001', username: 'Packaged', usernameKey: 'packaged',
    emailKey: 'packaged@example.test', createdAt: new Date(), verificationDeadline: new Date(), emailVerifiedAt: new Date(), termsVersion: '1', privacyVersion: '1', status: 'active' })`)

  await page.goto(site + '/accounts')
  await expect(heading(page)).toHaveText('Sign in')
  expect(await ask(page, 'accounts')).toBe(401)

  const enrollment = /shown only now: (\S+)/.exec(stack('exec', '-T', 'core', 'node', 'dist/admin/staff.js', 'add', 'ada', 'super-admin'))![1]!
  await page.getByRole('button', { name: 'I have an enrollment code' }).click()
  await page.getByLabel('Enrollment code').fill(enrollment)
  await page.getByLabel('New password', { exact: true }).fill(password)
  await page.getByLabel('New password again').fill(password)
  await page.getByRole('button', { name: 'Next' }).click()
  await page.getByLabel('Code from the app').fill(codeOf(await page.locator('code').innerText()))
  await page.getByRole('button', { name: 'Finish' }).click()
  await enter(page)
  await expect(heading(page)).toHaveText('Accounts')
  await expect(page.getByRole('link', { name: 'Packaged' })).toBeVisible()
  await page.goto(site + '/')
  await expect(heading(page)).toHaveText('Dashboard')
  await expect(page.locator('.recharts-surface').first()).toBeVisible()
  await page.screenshot({ path: 'test-results/packaged-dashboard.png' })
  // Also covers everything that the policy of the browser refused.
  expect(problems).toEqual([])

  const [cookie] = await context.cookies(core)
  expect(cookie).toMatchObject({ name: '__Host-salimon-admin', httpOnly: true, secure: true, sameSite: 'Strict' })
  // The cookie alone changes nothing.
  expect(await ask(page, 'auth/logout', { method: 'POST' })).toBe(403)

  // Another site of the same domain has the cookie sent along, and still neither reads nor changes anything.
  const other = await context.newPage()
  await other.goto(play)
  expect(await ask(other, 'accounts')).toBe('blocked')
  await ask(other, 'auth/logout', { method: 'POST', mode: 'no-cors' })
  expect(await ask(page, 'accounts')).toBe(200)

  // The control: the page signs out itself, and then the cookie is worth nothing.
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(heading(page)).toHaveText('Sign in')
  expect(await ask(page, 'accounts')).toBe(401)
})
