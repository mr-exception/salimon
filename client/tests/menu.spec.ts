import { expect, test, type Page } from '@playwright/test'
import { menuBackgrounds, type MenuBackground } from '../src/menu/backgrounds.ts'
import { textContrast } from './menu/contrast.ts'
import { answerAsCore, answerAsTurnstile, csrf, signedIn, type Reply } from './menu/core.ts'

const names = Object.keys(menuBackgrounds) as MenuBackground[]

/** The pictures that a page asks for from now on. */
function pictures(page: Page) {
  const asked: string[] = []
  page.on('request', request => { const { pathname } = new URL(request.url()); if (pathname.startsWith('/assets/menu/')) asked.push(pathname) })
  return asked
}
const fits = (page: Page) => page.evaluate(() => {
  const menu = document.querySelector('.menu-page')!
  return document.documentElement.scrollWidth <= innerWidth && menu.scrollWidth <= menu.clientWidth
})

for (const name of names) {
  test(`MENU-1415 the ${name} page shows only its approved picture and stays readable`, async ({ page }, info) => {
    const asked = pictures(page)
    for (const [width, height] of [[1280, 720], [1920, 1080], [3440, 1440], [390, 844]]) {
      await page.setViewportSize({ width, height })
      await page.goto(`/tests/menu.html?background=${name}`)
      await page.waitForLoadState('networkidle')
      const { image, position } = menuBackgrounds[name]
      const picture = page.locator('.menu-page__picture')
      await expect(picture).toHaveCSS('background-image', new RegExp(`${image}"\\)$`))
      await expect(picture).toHaveCSS('background-size', 'cover')
      await expect(picture).toHaveCSS('background-position', position)
      expect(await fits(page), `${width}x${height}`).toBe(true)
      for (const text of [page.getByText('A plain status.'), page.getByText('Error: Something failed.'), page.getByText('Text with'),
        page.getByRole('link', { name: 'a link' }), page.getByRole('button', { name: 'Primary' }), page.getByRole('button', { name: 'Danger' }),
        page.getByRole('button', { name: 'Open dialog' }), page.getByRole('button', { name: 'Disabled' }),
        page.getByText('Not available here.'), page.getByRole('link', { name: 'About' })]) {
        expect(await textContrast(page, text), `${await text.textContent()} at ${width}x${height}`).toBeGreaterThanOrEqual(4.5)
      }
      await page.screenshot({ path: info.outputPath(`${name}-${width}x${height}.png`) })
    }
    expect(new Set(asked)).toEqual(new Set([menuBackgrounds[name].image]))
  })
}

test('MENU-1415 the start page works from the keyboard on its picture', async ({ page }, info) => {
  await answerAsCore(page)
  const asked = pictures(page)
  await page.goto('/')
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
  await page.waitForLoadState('networkidle')
  expect(asked).toEqual([menuBackgrounds.authentication.image])
  await page.getByLabel('Username or email').focus()
  const reached: string[] = []
  for (let i = 0; i < 12; i++) {
    const { name, visible } = await page.evaluate(() => {
      const active = document.activeElement as HTMLElement, box = active.getBoundingClientRect()
      return { name: active.textContent || active.getAttribute('name') || '', visible: getComputedStyle(active).outlineStyle !== 'none' && box.top >= 0 && box.bottom <= innerHeight }
    })
    reached.push(name)
    expect(visible, name).toBe(true)
    if (name === 'About Salimon') break
    await page.keyboard.press('Tab')
  }
  expect(reached).toEqual(['identifier', 'password', 'Sign in', 'Forgot password?', 'Other account help', 'Continue with Google', 'Create account', 'Settings', 'Credits', 'About Salimon'])
  await page.getByRole('button', { name: 'Settings', exact: true }).press('Enter')
  await expect(page.getByRole('dialog', { name: 'Settings' }).getByRole('heading')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: 'Settings', exact: true })).toBeFocused()
  await page.screenshot({ path: info.outputPath('start.png') })
})

test('MENU-1415 a missing picture leaves a dark page with every control', async ({ page }, info) => {
  await answerAsCore(page)
  await page.route('**/assets/menu/**', route => route.fulfill({ status: 404 }))
  await page.goto('/')
  const signIn = page.getByRole('button', { name: 'Sign in', exact: true })
  await expect(signIn).toBeVisible()
  await expect(page.locator('.menu-page')).toHaveCSS('background-color', 'rgb(8, 14, 25)')
  for (const text of [signIn, page.getByRole('heading', { name: 'Sign in' }), page.getByRole('button', { name: 'Forgot password?' }), page.getByRole('link', { name: 'About Salimon' })]) {
    expect(await textContrast(page, text)).toBeGreaterThanOrEqual(4.5)
  }
  await page.getByRole('button', { name: 'Credits', exact: true }).click()
  await expect(page.getByRole('link', { name: 'Source code and contributors' })).toBeVisible()
  await page.screenshot({ path: info.outputPath('missing-picture.png') })
})

test('MENU-1415 nothing on the page moves by itself, with or without reduced motion', async ({ page }) => {
  await answerAsCore(page)
  for (const reducedMotion of ['reduce', 'no-preference'] as const) {
    await page.emulateMedia({ reducedMotion })
    await page.goto('/')
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
    expect(await page.evaluate(() => document.getAnimations().length)).toBe(0)
    await expect(page.locator('canvas')).toHaveCount(0)
  }
})

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const heading = (page: Page, name: string) => page.getByRole('heading', { name, exact: true })

for (const [path, home] of [['/', 'game'], ['/account-preview', 'preview']]) {
  test(`AUTH-1416 every screen of the ${home} sign-in fits, and only the open one keeps what was typed`, async ({ page }, info) => {
    await answerAsTurnstile(page)
    const asked = await answerAsCore(page, { register: { status: 503 }, 'forgot-password': { status: 202 }, 'correct-unverified-email': { status: 400 } })
    const images = pictures(page)
    await page.goto(path)
    async function capture(name: string) {
      for (const [width, height] of [[390, 844], [1920, 1080], [1280, 720]]) {
        await page.setViewportSize({ width, height })
        expect(await fits(page), `${name} at ${width}x${height}`).toBe(true)
        await page.screenshot({ path: info.outputPath(`${name}-${width}x${height}.png`) })
      }
      // An anonymous player gets nothing of a signed-in account and no way into the world.
      await expect(page.getByRole('button', { name: /Enter the world|Sign out|sessions|Delete|Link Google|Change password/ })).toHaveCount(0)
      await expect(page.getByText('Manage account')).toHaveCount(0)
    }
    await expect(heading(page, 'Sign in')).toBeVisible()
    await capture('sign-in')
    // The whole sign-in is on the smallest supported desktop window without scrolling.
    expect((await button(page, 'Create account').boundingBox())!.y).toBeLessThan(676)
    await page.getByLabel('Username or email').fill('Someone')
    await page.getByLabel('Password', { exact: true }).fill('typed before')
    await button(page, 'Sign in').click()
    await expect(page.getByText('Unable to sign in.')).toBeVisible()
    await expect(page.getByLabel('Password', { exact: true })).toHaveValue('')
    await capture('sign-in-refused')

    await button(page, 'Create account').click()
    await expect(heading(page, 'Create account')).toBeFocused()
    await expect(button(page, 'Continue with Google')).toHaveCount(1)
    await page.getByLabel('Username').fill('NewPilot')
    await page.getByLabel('Email').fill('new@example.test')
    await page.getByLabel('Password').fill('a long fixture passphrase')
    await button(page, 'Create account').click()
    expect(asked).not.toContain('POST register') // The browser holds the form back without consent.
    await page.getByRole('checkbox').check()
    await button(page, 'Create account').click()
    await expect(page.getByText('The account service is unavailable. Try again.')).toBeVisible()
    await expect(page.getByLabel('Username')).toHaveValue('NewPilot')
    await expect(page.getByLabel('Password')).toHaveValue('')
    await capture('create-account-outage')
    await button(page, 'Back to sign in').click()
    await button(page, 'Create account').click()
    await expect(page.getByLabel('Username')).toHaveValue('')
    await button(page, 'Back to sign in').click()

    await button(page, 'Forgot password?').click()
    await expect(heading(page, 'Reset your password')).toBeFocused()
    await page.getByLabel('Email').fill('someone@example.test')
    await page.keyboard.press('Enter')
    await expect(page.getByText('If the request can be completed, further instructions will be sent.')).toBeVisible()
    await capture('reset-password')
    await button(page, 'Back to sign in').click()

    await button(page, 'Other account help').click()
    await expect(heading(page, 'Account help')).toBeFocused()
    await page.getByText('Correct your email address').press('Enter')
    await page.getByRole('textbox', { name: 'Email', exact: true }).fill('old@example.test')
    await page.getByLabel('New email').fill('new@example.test')
    await page.getByLabel('Password').fill('a long fixture passphrase')
    await button(page, 'Correct unverified email').click()
    await expect(page.getByText('Error: Unable to complete the request.')).toBeVisible()
    await expect(page.getByLabel('Password')).toHaveValue('')
    await capture('account-help')
    await page.getByText('Reactivate your account').click()
    await expect(button(page, 'Correct unverified email')).toBeHidden()
    await button(page, 'Back to sign in').click()
    await expect(heading(page, 'Sign in')).toBeFocused()
    expect(new Set(images)).toEqual(new Set([menuBackgrounds.authentication.image]))
    expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe(path)
    expect(await page.evaluate(() => [localStorage.length, sessionStorage.length, document.cookie])).toEqual([0, 0, ''])
  })
}

test('AUTH-1416 a new Google player finishes with a name and consent, and lands signed in', async ({ page }, info) => {
  let me: Reply = { status: 401, body: {} }
  let answer!: (reply: Reply) => void
  const asked = await answerAsCore(page, { me: () => me, 'google/pending': { status: 200, body: { pending: true } }, csrf: { status: 401 },
    'complete-registration': () => new Promise<Reply>(resolve => { answer = resolve }) })
  const images = pictures(page)
  await page.goto('/auth/google/return?google=registration')
  await expect(heading(page, 'Finish your account')).toBeVisible()
  expect(new URL(page.url()).search).toBe('')
  await expect(page.getByLabel(/password|email/i)).toHaveCount(0)
  await page.getByLabel('Username').fill('NewPilot')
  await page.getByRole('checkbox').check()
  await page.screenshot({ path: info.outputPath('google-completion.png') })
  await button(page, 'Create account').dblclick()
  await expect(page.getByRole('button', { name: 'Create account' })).toHaveAttribute('aria-busy', 'true')
  await page.screenshot({ path: info.outputPath('google-completion-pending.png') })
  me = signedIn({ username: 'NewPilot' })
  answer({ status: 201, body: {} })
  await expect(heading(page, 'NewPilot')).toBeFocused()
  await expect(page.getByRole('textbox')).toHaveCount(0)
  expect(asked.filter(name => name === 'POST complete-registration')).toHaveLength(1)
  expect(new URL(page.url()).pathname).toBe('/')
  expect([...new Set(images)]).toEqual([menuBackgrounds.authentication.image, menuBackgrounds.lobby.image])
})

test('AUTH-1416 the page waits for Core without a picture, and an outage offers another try', async ({ page }, info) => {
  let answer!: (reply: Reply) => void
  let me: Reply | (() => Promise<Reply>) = () => new Promise<Reply>(resolve => { answer = resolve })
  await answerAsCore(page, { me: () => typeof me === 'function' ? me() : me, csrf })
  const images = pictures(page)
  await page.goto('/')
  await expect(page.getByText('Checking session…')).toBeVisible()
  await expect(button(page, 'Settings')).toBeVisible()
  expect(images).toEqual([])
  await page.screenshot({ path: info.outputPath('checking.png') })
  answer({ status: 503 })
  await expect(page.getByText('The account service is unavailable.')).toBeVisible()
  await expect(button(page, 'Sign in')).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('unavailable.png') })
  me = signedIn()
  await button(page, 'Try again').click()
  await expect(heading(page, 'FixturePilot')).toBeFocused()
})

test('AUTH-1416 a check that does not load can be tried again and holds back the form', async ({ page }) => {
  await answerAsTurnstile(page, false)
  const asked = await answerAsCore(page)
  await page.goto('/')
  await button(page, 'Create account').click()
  await expect(page.getByText('The check is unavailable.')).toBeVisible()
  await expect(button(page, 'Create account')).toBeDisabled()
  await page.unrouteAll()
  await answerAsTurnstile(page)
  await button(page, 'Retry the check').click()
  await expect(page.getByText('Check passed')).toBeVisible()
  await expect(button(page, 'Create account')).toBeEnabled()
  expect(asked).not.toContain('POST register')
})
