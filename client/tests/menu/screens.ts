import { expect, type Page } from '@playwright/test'
import type { MenuBackground } from '../../src/menu/backgrounds.ts'
import { answerAsCore, answerAsTurnstile, csrf, signedIn, type Reply } from './core.ts'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const shown = (page: Page, name: string) => expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
const sessions: Reply = { status: 200, body: [
  { id: '1'.repeat(36), current: true, createdAt: '2026-12-29T08:00:00.000Z' }, { id: '2'.repeat(36), current: false, createdAt: '2026-12-20T08:00:00.000Z' }] }

interface Screen { readonly picture: MenuBackground; open(page: Page): Promise<void> }

const anonymous = (path: string, replies: Record<string, Reply>, then: (page: Page) => Promise<void>): Screen => ({ picture: 'authentication', async open(page) {
  await answerAsTurnstile(page)
  await answerAsCore(page, replies)
  await page.goto(path)
  await then(page)
} })
const player = (picture: MenuBackground, me: Reply, then: (page: Page) => Promise<void>): Screen => ({ picture, async open(page) {
  await answerAsCore(page, { me, csrf, sessions, 'request-email-change': { status: 503 } })
  await page.goto('/')
  await shown(page, 'FixturePilot')
  await then(page)
} })
const part = (area: 'Account' | 'Settings', name: string, then?: (page: Page) => Promise<void>) => player('account-settings', signedIn({ emailVerified: false }), async page => {
  await button(page, area).click()
  await page.getByRole('navigation', { name: area, exact: true }).getByRole('button', { name, exact: true }).click()
  await shown(page, name)
  await then?.(page)
})

/** Every page of the menu, and the errors that a player can meet there. */
export const screens: Readonly<Record<string, Screen>> = {
  'sign-in': anonymous('/', {}, page => shown(page, 'Sign in')),
  'sign-in-refused': anonymous('/', {}, async page => {
    await page.getByLabel('Username or email').fill('Someone')
    await page.getByLabel('Password', { exact: true }).fill('not the password')
    await button(page, 'Sign in').click()
    await expect(page.getByText('Unable to sign in.')).toBeVisible()
  }),
  'create-account': anonymous('/', {}, async page => {
    await button(page, 'Create account').click()
    await expect(page.getByText('Check passed')).toBeVisible()
    await expect(button(page, 'Create account')).toBeEnabled()
  }),
  'google-completion': anonymous('/auth/google/return?google=registration', { 'google/pending': { status: 200, body: { pending: true } } }, page => shown(page, 'Finish your account')),
  'google-canceled': anonymous('/auth/google/return?google=canceled', { 'google/pending': { status: 200, body: { pending: false } } }, page => expect(page.getByText('Google sign-in was canceled.')).toBeVisible()),
  'reset-password': anonymous('/', {}, async page => { await button(page, 'Forgot password?').click(); await shown(page, 'Reset your password') }),
  'account-help': anonymous('/', {}, async page => { await button(page, 'Other account help').click(); await page.getByText('Correct your email address').click(); await expect(button(page, 'Correct unverified email')).toBeVisible() }),
  unavailable: anonymous('/', { me: { status: 503 } }, page => expect(page.getByText('The account service is unavailable.')).toBeVisible()),
  lobby: player('lobby', signedIn(), async () => {}),
  'lobby-without-access': player('lobby', signedIn({ emailVerified: false, gameplayAccess: false, verificationDeadline: '2026-12-20T12:00:00.000Z' }), async page => {
    await page.getByText('Send the email again').click()
    await expect(button(page, 'Resend verification email')).toBeVisible()
  }),
  'account-profile': part('Account', 'Profile', async page => {
    await page.getByLabel('New email').fill('next@example.test')
    await button(page, 'Request email change').click()
    await expect(page.getByText('The account service is unavailable. Try again.')).toBeVisible()
  }),
  'account-security': part('Account', 'Security', async page => {
    await page.getByText('Set a first password').click()
    await button(page, 'View sessions').click()
    await expect(button(page, 'Revoke session')).toBeVisible()
  }),
  'account-connected': part('Account', 'Connected accounts'),
  'account-delete': part('Account', 'Delete account'),
  'account-delete-question': part('Account', 'Delete account', async page => { await button(page, 'Delete this account').click(); await expect(page.getByRole('dialog')).toBeVisible() }),
  'settings-graphics': part('Settings', 'Graphics', async page => { await page.getByLabel('World quality').selectOption('Custom') }),
  'settings-audio': part('Settings', 'Audio'),
  'settings-controls': part('Settings', 'Controls'),
  'settings-accessibility': part('Settings', 'Accessibility'),
  'settings-general': part('Settings', 'General'),
  credits: player('account-settings', signedIn(), async page => { await button(page, 'Credits').click(); await shown(page, 'Credits') }),
}

/** Loaded, with fonts, and without the pointer over a control. */
export async function settle(page: Page) {
  await page.evaluate(async () => {
    await document.fonts.ready
    const picture = getComputedStyle(document.querySelector('.menu-page__picture')!).backgroundImage.match(/url\("(.*)"\)/)?.[1]
    if (!picture) return
    const image = new Image()
    image.src = picture
    await image.decode().catch(() => {}) // A missing picture is one of the cases.
  })
  await page.mouse.move(0, 0)
}
