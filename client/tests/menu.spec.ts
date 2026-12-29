import { expect, test, type Page } from '@playwright/test'
import { menuBackgrounds, type MenuBackground } from '../src/menu/backgrounds.ts'
import { textContrast } from './menu/contrast.ts'
import { answerAsCore, answerAsTurnstile, api, csrf, signedIn, type Reply } from './menu/core.ts'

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
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeFocused()
  await page.getByRole('button', { name: 'Back', exact: true }).press('Enter')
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

test('LOBBY-1417 a restored session opens the lobby, and only a click enters the world', async ({ page }, info) => {
  await answerAsCore(page, { me: signedIn(), csrf })
  const images = pictures(page)
  let sockets = 0
  await page.routeWebSocket(/.*/, socket => { sockets++; void socket.close() })
  await page.goto('/')
  await expect(heading(page, 'FixturePilot')).toBeVisible()
  const menu = page.getByRole('navigation', { name: 'Main menu' })
  expect(await menu.getByRole('button').or(menu.getByRole('link')).allTextContents()).toEqual(['Enter the world', 'Account', 'Settings', 'Credits', 'About Salimon', 'Sign out'])
  await expect(page.locator('input, form')).toHaveCount(0)
  for (const [width, height] of [[390, 844], [1920, 1080], [1280, 720]]) {
    await page.setViewportSize({ width, height })
    expect(await fits(page)).toBe(true)
    await page.screenshot({ path: info.outputPath(`lobby-${width}x${height}.png`) })
  }
  for (const text of await menu.getByRole('button').or(menu.getByRole('link')).or(heading(page, 'FixturePilot')).all()) expect(await textContrast(page, text)).toBeGreaterThanOrEqual(4.5)
  expect([...new Set(images)]).toEqual([menuBackgrounds.lobby.image])
  expect(sockets).toBe(0)

  await button(page, 'Account').press('Enter')
  await expect(heading(page, 'FixturePilot')).toBeFocused()
  await expect(button(page, 'Enter the world')).toHaveCount(0)
  await button(page, 'Back to main menu').press('Enter')
  await expect(button(page, 'Account')).toBeFocused()

  await button(page, 'Enter the world').click()
  await expect(page.locator('.online-notice')).toBeVisible()
  await expect.poll(() => sockets).toBeGreaterThan(0)
  await expect(page.locator('.menu-page')).toHaveCount(0)
  await page.locator('.online-notice').getByRole('button', { name: 'Main menu' }).click()
  await expect(heading(page, 'FixturePilot')).toBeFocused()
  await expect(button(page, 'Enter the world')).toBeEnabled()
})

test('LOBBY-1417 an account without access learns why, and enters once Core allows it', async ({ page }, info) => {
  let me = signedIn({ emailVerified: false, gameplayAccess: false, verificationDeadline: '2026-12-20T12:00:00.000Z' })
  const asked = await answerAsCore(page, { me: () => me, csrf, 'resend-verification': { status: 202 } })
  await page.goto('/')
  await expect(page.getByText('You cannot enter the world yet.')).toBeVisible()
  await expect(page.getByText('Your email is not verified')).toBeVisible()
  await expect(button(page, 'Enter the world')).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('ineligible-1280x720.png') })
  await page.getByText('Send the email again').click()
  await page.getByRole('textbox', { name: 'Email' }).fill('someone@example.test')
  await button(page, 'Resend verification email').click()
  await expect(page.getByText('If the request can be completed, further instructions will be sent.')).toBeVisible()
  expect(asked).toContain('POST resend-verification')
  await page.setViewportSize({ width: 1920, height: 1080 })
  await page.screenshot({ path: info.outputPath('ineligible-1920x1080.png') })
  me = signedIn({ emailVerified: false })
  await button(page, 'Check again').click()
  await expect(page.getByText('You can play without it until')).toBeVisible()
  await expect(button(page, 'Enter the world')).toBeVisible()
})

test('LOBBY-1417 signing out, an ended session and an outage leave the lobby', async ({ page }) => {
  let me = signedIn(), logout: Reply = { status: 503 }
  await answerAsCore(page, { me: () => me, csrf: () => me.status === 401 ? { status: 401 } : csrf, logout: () => { if (logout.status === 204) me = { status: 401 }; return logout } })
  await page.routeWebSocket(/.*/, socket => { void socket.close() })
  await page.goto('/')
  await button(page, 'Sign out').click()
  await expect(page.getByText('The account service is unavailable.')).toBeVisible()
  await button(page, 'Try again').click()
  await expect(heading(page, 'FixturePilot')).toBeFocused()
  logout = { status: 204 }
  await button(page, 'Sign out').click()
  await expect(heading(page, 'Sign in')).toBeFocused()
  await expect(button(page, 'Enter the world')).toHaveCount(0)

  me = signedIn()
  await page.reload()
  await button(page, 'Enter the world').click()
  await expect(page.locator('.online-notice')).toBeVisible()
  me = { status: 401 }
  await expect(page.locator('.online-notice')).toContainText('Signed out')
  await page.locator('.online-notice').getByRole('button', { name: 'Main menu' }).click()
  await expect(heading(page, 'Sign in')).toBeVisible()
})

const parts = ['Profile', 'Security', 'Connected accounts', 'Delete account']
const part = (page: Page, name: string) => page.getByRole('navigation', { name: 'Account', exact: true }).getByRole('button', { name, exact: true }).click()
const rows = [{ id: '1'.repeat(36), current: true, createdAt: '2026-12-29T08:00:00.000Z' }, { id: '2'.repeat(36), current: false, createdAt: '2026-12-20T08:00:00.000Z' }]

test('ACCOUNT-1418 the account has four parts that fit at every scale and show nothing that Core did not say', async ({ page }, info) => {
  await answerAsCore(page, { me: signedIn({ emailVerified: false }), csrf, sessions: { status: 200, body: rows } })
  const images = pictures(page)
  await page.goto('/')
  await button(page, 'Account').click()
  await expect(heading(page, 'FixturePilot')).toBeFocused()
  expect(await page.getByRole('navigation', { name: 'Account', exact: true }).getByRole('button').allTextContents()).toEqual(parts)
  await expect(page.getByRole('combobox')).toHaveCount(0)
  for (const name of parts) {
    await part(page, name)
    await expect(button(page, name).first()).toHaveAttribute('aria-current', 'true')
    await expect(heading(page, name)).toBeVisible()
    if (name === 'Security') { await button(page, 'View sessions').click(); await expect(button(page, 'Revoke current session')).toBeVisible() }
    for (const scale of ['100', '125']) {
      await page.evaluate(value => document.querySelector('.menu-page')!.setAttribute('data-ui-scale', value), scale)
      for (const [width, height] of [[390, 844], [1920, 1080], [1280, 720]]) {
        await page.setViewportSize({ width, height })
        expect(await fits(page), `${name} ${width}x${height} ${scale}%`).toBe(true)
        await page.screenshot({ path: info.outputPath(`${name.toLowerCase().replaceAll(' ', '-')}-${width}x${height}-${scale}.png`) })
      }
    }
    for (const text of await page.locator('.menu-sections :is(p, small, h3, h4, label, .ui-button)').filter({ visible: true }).all()) expect(await textContrast(page, text), (await text.textContent())!).toBeGreaterThanOrEqual(4.5)
  }
  await part(page, 'Profile')
  await expect(page.getByText('Not verified')).toBeVisible()
  await expect(page.getByText('@')).toHaveCount(0)
  expect([...new Set(images)]).toEqual([menuBackgrounds.lobby.image, menuBackgrounds['account-settings'].image])
})

test('ACCOUNT-1418 every request reports what Core answered and keeps no password', async ({ page }) => {
  await answerAsTurnstile(page)
  const replies: Record<string, Reply> = { me: signedIn(), csrf, sessions: { status: 200, body: rows }, 'request-email-change': { status: 202 }, 'change-password': { status: 400 },
    'set-password': { status: 204 }, google: { status: 503 }, 'google/link': { status: 400 } }
  const live = Object.fromEntries(['me', 'csrf', 'sessions', 'request-email-change', 'change-password', 'set-password', 'google/link', 'google/link/complete', `sessions/${rows[1].id}`].map(name => [name, () => replies[name] ?? { status: 204 }]))
  const asked = await answerAsCore(page, live)
  await page.goto('/account-preview')
  await expect(page.getByText('Your account is eligible for gameplay.')).toBeVisible()
  await expect(button(page, 'Back to main menu')).toHaveCount(0)

  await page.getByLabel('New email').fill('next@example.test')
  await button(page, 'Request email change').click()
  await expect(page.getByText('If the request can be completed, further instructions will be sent.')).toBeVisible()
  await expect(page.getByLabel('New email')).toHaveValue('')

  await part(page, 'Security')
  const change = async () => {
    await page.getByLabel('Current password').fill('the current passphrase')
    await page.getByLabel('New password').first().fill('a new long passphrase')
    await button(page, 'Change password').click()
  }
  await page.getByLabel('Current password').fill('the current passphrase')
  await page.getByLabel('New password').first().pressSequentially('short')
  await button(page, 'Change password').click()
  expect(asked).not.toContain('POST change-password')
  await change()
  await expect(page.getByText('Error: Unable to complete the request.')).toBeVisible()
  await expect(page.getByLabel('Current password')).toHaveValue('')
  await expect(page.getByLabel('New password').first()).toHaveValue('')
  replies['change-password'] = { status: 204 }
  await change()
  await expect(page.getByText('Your password is changed.')).toBeVisible()
  await page.getByText('Set a first password').click()
  await page.getByLabel('New password').last().fill('a first long passphrase')
  await button(page, 'Set password').click()
  await expect(page.getByText('Your password is set.')).toBeVisible()

  await button(page, 'View sessions').click()
  replies.sessions = { status: 200, body: [rows[0]] }
  await button(page, 'Revoke session').click()
  await expect(page.getByText('The session is signed out.')).toBeVisible()
  await expect(button(page, 'Revoke session')).toHaveCount(0)
  replies.sessions = { status: 503 }
  await button(page, 'View sessions').click()
  await expect(page.getByText('Error: The account service is unavailable. Try again.')).toBeVisible()

  await part(page, 'Connected accounts')
  await button(page, 'Unlink Google').click()
  await expect(page.getByText('Error: Unable to complete the request.')).toBeVisible()
  replies['google/link'] = { status: 200, body: { authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth?state=fixture' } }
  await button(page, 'Link Google').click()
  await button(page, 'Start Google authorization').click()
  await expect(page.getByRole('link', { name: 'Open Google in a new tab' })).toHaveAttribute('href', /^https:\/\/accounts\.google\.com\//)
  await button(page, 'Confirm Google link').click()
  await expect(page.getByText('Google linked.')).toBeVisible()
  expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0])
})

test('ACCOUNT-1418 deletion needs a deliberate step and a confirmation, and ends at the sign-in', async ({ page }, info) => {
  let remove: Reply = { status: 503 }
  const asked = await answerAsCore(page, { me: signedIn(), csrf, 'delete-account': () => remove })
  await page.goto('/')
  await button(page, 'Account').click()
  await part(page, 'Delete account')
  await button(page, 'Delete this account').press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Delete your account?' })
  await expect(dialog.getByRole('button', { name: 'Keep my account' })).toBeFocused()
  await page.screenshot({ path: info.outputPath('delete-confirmation.png') })
  await dialog.getByRole('button', { name: 'Delete account' }).click()
  await dialog.getByRole('button', { name: 'Keep my account' }).click()
  await expect(button(page, 'Delete this account')).toBeFocused()
  await button(page, 'Delete this account').click()
  await dialog.getByRole('checkbox').check()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  expect(asked).not.toContain('POST delete-account')

  await button(page, 'Delete this account').click()
  await expect(dialog.getByRole('checkbox')).not.toBeChecked()
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: 'Delete account' }).click()
  await expect(dialog.getByText('The account service is unavailable. Try again.')).toBeVisible()
  remove = { status: 200, body: {} }
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: 'Delete account' }).click()
  await expect(page.getByText('Your account is deleted.')).toBeVisible()
  await expect(heading(page, 'Sign in')).toBeFocused()
})

for (const [name, open, act] of [
  ['revoking this session', 'Security', async (page: Page) => { await button(page, 'View sessions').click(); await button(page, 'Revoke current session').click() }],
  ['signing out everywhere', 'Security', async (page: Page) => button(page, 'Sign out all sessions').click()],
  ['a session that ended meanwhile', 'Profile', async (page: Page) => { await page.getByLabel('New email').fill('a@example.test'); await button(page, 'Request email change').click() }],
] as const) test(`ACCOUNT-1418 ${name} leads to the sign-in`, async ({ page }) => {
  await answerAsCore(page, { me: signedIn(), csrf, sessions: { status: 200, body: rows }, ['sessions/' + rows[0].id]: { status: 204 }, 'logout-all': { status: 204 } })
  await page.goto('/')
  await button(page, 'Account').click()
  await part(page, open)
  await act(page)
  await expect(heading(page, 'Sign in')).toBeFocused()
  await expect(page.getByText(/You are signed out|Your session has ended/)).toBeVisible()
})

const setting = (page: Page, name: string) => page.getByRole('navigation', { name: 'Settings', exact: true }).getByRole('button', { name, exact: true }).click()

test('SETTINGS-1419 every setting works before the sign-in, stays after a reload and applies at once', async ({ page }, info) => {
  await answerAsCore(page)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const images = pictures(page)
  await page.goto('/')
  await button(page, 'Settings').click()
  expect(await page.getByRole('navigation', { name: 'Settings', exact: true }).getByRole('button').allTextContents()).toEqual(['Graphics', 'Audio', 'Controls', 'Accessibility', 'General'])
  // What only the local game has is not offered.
  await expect(page.getByLabel(/camera/i)).toHaveCount(0)
  await page.getByLabel('World quality').selectOption('Custom')
  for (const range of await page.getByRole('slider').all()) { await range.focus(); await page.keyboard.press('Home') }
  await page.getByLabel('World lighting').selectOption('reduced')
  await page.getByLabel('World shadows').selectOption('contact')
  await page.getByLabel('Resolution cap').selectOption('1.5')
  await page.getByLabel('Interface motion').selectOption('reduced')
  await expect(page.locator('.menu-page')).toHaveAttribute('data-interface-motion', 'reduced')
  await setting(page, 'Audio')
  for (const range of await page.getByRole('slider').all()) { await range.focus(); await page.keyboard.press('End'); await page.keyboard.press('ArrowLeft') }
  await page.getByLabel('Mono positional audio').check()
  await setting(page, 'Controls')
  await expect(page.getByText('W A S D')).toBeVisible()
  await setting(page, 'Accessibility')
  await expect(page.getByLabel(/cockpit/i)).toHaveCount(0)
  await page.getByLabel('Interface scale').selectOption('125')
  await page.getByLabel('Reduce motion').check()
  await expect(page.locator('.menu-page')).toHaveAttribute('data-ui-scale', '125')
  await expect(page.locator('.menu-page')).toHaveAttribute('data-interface-motion', 'off')
  await setting(page, 'General')
  await page.getByLabel('Show first-use guidance').uncheck()
  await page.getByLabel('Show surface shortcut hints').uncheck()
  const read = async () => {
    const values: Record<string, unknown> = {}
    for (const name of ['Graphics', 'Audio', 'Accessibility', 'General']) {
      await setting(page, name)
      values[name] = await page.locator('.player-settings :is(select, input)').evaluateAll(fields => fields.map(field => (field as HTMLInputElement).type === 'checkbox' ? (field as HTMLInputElement).checked : (field as HTMLInputElement).value))
    }
    return values
  }
  const chosen = await read()
  expect(chosen).toMatchObject({ Accessibility: ['125', true], General: [false, false] })
  await button(page, 'Back').click()
  await expect(button(page, 'Settings')).toBeFocused()
  await expect(heading(page, 'Sign in')).toBeVisible()
  await page.reload()
  await button(page, 'Settings').click()
  expect(await read()).toEqual(chosen)
  expect([...new Set(images)].sort()).toEqual([menuBackgrounds['account-settings'].image, menuBackgrounds.authentication.image])
  await page.screenshot({ path: info.outputPath('after-reload-125.png') })
})

test('SETTINGS-1419 settings and credits fit at every scale and are readable', async ({ page }, info) => {
  await answerAsCore(page, { me: signedIn(), csrf })
  await page.goto('/')
  await button(page, 'Settings').click()
  for (const name of ['Graphics', 'Audio', 'Controls', 'Accessibility', 'General', 'Credits']) {
    if (name === 'Credits') { await button(page, 'Back to main menu').click(); await expect(button(page, 'Settings')).toBeFocused(); await button(page, 'Credits').click(); await expect(heading(page, 'Credits')).toBeFocused() } else await setting(page, name)
    if (name === 'Graphics') await page.getByLabel('World quality').selectOption('Custom')
    for (const scale of ['100', '125']) {
      await page.evaluate(value => document.querySelector('.menu-page')!.setAttribute('data-ui-scale', value), scale)
      for (const [width, height] of [[390, 844], [1920, 1080], [1280, 720]]) {
        await page.setViewportSize({ width, height })
        expect(await fits(page), `${name} ${width}x${height} ${scale}%`).toBe(true)
        await page.screenshot({ path: info.outputPath(`${name.toLowerCase()}-${width}x${height}-${scale}.png`) })
      }
    }
    for (const text of await page.locator('.ui-panel :is(p, label, output, h2, h3, a)').filter({ visible: true }).all()) expect(await textContrast(page, text), (await text.textContent())!).toBeGreaterThanOrEqual(4.5)
  }
  await expect(page.getByRole('link', { name: 'Source code and contributors' })).toHaveAttribute('href', 'https://github.com/mr-exception/salimon')
  await expect(page.getByRole('link', { name: 'About Salimon' })).toHaveAttribute('href', '/about.html')
  await button(page, 'Back to main menu').press('Enter')
  await expect(button(page, 'Credits')).toBeFocused()
  await expect(button(page, 'Enter the world')).toBeVisible()
})

test('SETTINGS-1419 the settings answer to the keyboard alone, also before Core does', async ({ page }) => {
  let answer!: (reply: Reply) => void
  await answerAsCore(page, { me: () => new Promise<Reply>(resolve => { answer = resolve }) })
  await page.goto('/')
  await expect(page.getByText('Checking session…')).toBeVisible()
  await button(page, 'Settings').press('Enter')
  await expect(heading(page, 'Settings')).toBeFocused()
  for (const name of ['Graphics', 'Audio', 'Controls', 'Accessibility']) { await page.keyboard.press('Tab'); await expect(button(page, name)).toBeFocused() }
  await page.keyboard.press('Enter')
  await expect(button(page, 'Accessibility')).toHaveAttribute('aria-current', 'true')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  await expect(page.getByLabel('Interface scale')).toBeFocused()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Space')
  await expect(page.getByLabel('Reduce motion')).toBeChecked()
  answer(signedIn())
  await expect(button(page, 'Back to main menu')).toBeVisible() // The page stays open while the session arrives.
  await expect(page.getByLabel('Reduce motion')).toBeFocused()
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

test('BRAND-1433 every window shows the approved logo and heading font without a broken file', async ({ page }) => {
  const broken: string[] = []
  page.on('requestfailed', request => broken.push(request.url()))
  page.on('response', response => { if (response.status() >= 400 && !response.url().startsWith(api)) broken.push(response.url()) })
  await answerAsCore(page)
  for (const [width, height, file] of [[1280, 720, 'logo-wide.svg'], [1920, 1080, 'logo.svg'], [390, 844, 'logo.svg']] as const) {
    await page.setViewportSize({ width, height })
    await page.goto('/')
    await expect(page).toHaveTitle('Salimon: Echoes of Absenat')
    const logo = page.getByRole('heading', { level: 1 }).getByRole('img', { name: 'Salimon: Echoes of Absenat', exact: true })
    await expect(logo).toBeVisible()
    const seen = await logo.evaluate(async (element: HTMLImageElement) => {
      await element.decode()
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 8
      const context = canvas.getContext('2d')!
      context.drawImage(element, 0, 0, element.naturalWidth, element.naturalHeight, 0, 0, 400, 400)
      return { file: element.currentSrc, corner: context.getImageData(0, 0, 1, 1).data[3], width: element.width }
    })
    expect(seen.file).toContain('/branding/' + file)
    expect(seen.corner, 'no background').toBe(0)
    expect(seen.width).toBeGreaterThanOrEqual(340)
    expect(await page.evaluate(async () => { await document.fonts.ready; return document.fonts.check('600 24px Orbitron') })).toBe(true)
  }
  const icons = page.locator('link[rel="icon"], link[rel="apple-touch-icon"]')
  await expect(icons).toHaveCount(3)
  for (const href of await icons.evaluateAll(links => links.map(link => (link as HTMLLinkElement).href))) {
    // Playwright answers the page's own requests for /favicon.ico itself.
    const file = await page.request.get(href)
    const data = `data:${file.headers()['content-type']};base64,${(await file.body()).toString('base64')}`
    const [width, height] = await page.evaluate(async url => { const image = new Image(); image.src = url; await image.decode(); return [image.naturalWidth, image.naturalHeight] }, data)
    expect(width, href).toBeGreaterThanOrEqual(48)
    expect(height, href).toBe(width)
  }
  expect(broken).toEqual([])
})

test('BRAND-1433 the logo stands over the middle of the sign-in box in every window', async ({ page }) => {
  await answerAsCore(page)
  for (const [width, height] of [[1280, 720], [1366, 768], [1920, 1080], [768, 1024], [390, 844]] as const) {
    await page.setViewportSize({ width, height })
    await page.goto('/')
    await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible()
    const [logo, box] = await Promise.all([page.locator('.logo img'), page.locator('.account-authentication')].map(async part => (await part.boundingBox())!))
    expect(Math.abs(logo.x + logo.width / 2 - box.x - box.width / 2), `${width}x${height}`).toBeLessThanOrEqual(1)
    expect(logo.width).toBeLessThanOrEqual(box.width)
  }
})
