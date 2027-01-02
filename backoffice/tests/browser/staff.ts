import { createHmac, randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'

export const password = 'synthetic staff password'

export async function control(action: string, values: Record<string, string> = {}) {
  const response = await fetch(`http://127.0.0.1:4177/${action}?` + new URLSearchParams(values))
  if (!response.ok) throw Error(await response.text())
  return await response.json() as string
}

/** The authenticator app of a member. */
export function codeOf(key: string, steps = 0) {
  const bits = [...key.replaceAll(' ', '')].map(letter => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(letter).toString(2).padStart(5, '0')).join('')
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + steps))
  const digest = createHmac('sha1', Buffer.from(bits.match(/.{8}/g)!.map(byte => parseInt(byte, 2)))).update(counter).digest()
  return String((digest.readUInt32BE(digest[19]! & 15) & 0x7fffffff) % 1_000_000).padStart(6, '0')
}

export const heading = (page: Page) => page.getByRole('heading', { level: 1 })
export const picture = (page: Page, name: string) => page.screenshot({ path: `test-results/${name}-${test.info().project.name}.png` })

/** Goes through the first setup on the page itself. */
export async function enroll(page: Page, role = 'viewer') {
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
  const used = codeOf(key)
  await page.getByLabel('Code from the app').fill(used)
  if (role === 'super-admin') await picture(page, 'authenticator')
  await page.getByRole('button', { name: 'Finish' }).click()
  await expect(heading(page)).toHaveText('Save your recovery codes')
  const codes = await page.getByRole('list', { name: 'Recovery codes' }).getByRole('listitem').allInnerTexts()
  expect(codes).toHaveLength(10)
  return { name, key, used, codes }
}
/** What the browser tells the page when somebody returns to its tab. */
export const comeBack = (page: Page) => page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange', { bubbles: true })) })
export const enter = (page: Page) => page.getByRole('button', { name: 'I have saved them' }).click()
export async function firstStep(page: Page, name: string, secret = password) {
  await page.getByLabel('Staff name').fill(name)
  await page.getByLabel('Password').fill(secret)
  await page.getByLabel('Password').press('Enter')
}
