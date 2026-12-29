import { expect, test, type Page } from '@playwright/test'
import { menuBackgrounds } from '../src/menu/backgrounds.ts'
import { screens, settle } from './menu/screens.ts'

const desktop = [[1280, 720], [1366, 768], [1920, 1080], [2560, 1440], [3440, 1440], [3840, 2160]] as const
const narrow = [[390, 844], [768, 1024]] as const

/** What is wrong with the layout: text or a control that is cut off, covered, or without a name. */
const defects = (page: Page) => page.evaluate(() => {
  const found: string[] = []
  const root = document.querySelector<HTMLElement>('dialog[open]') ?? document.querySelector<HTMLElement>('.menu-page')!
  if (document.documentElement.scrollWidth > innerWidth || root.scrollWidth > root.clientWidth) found.push('MENU_OVERFLOW')
  for (const element of root.querySelectorAll<HTMLElement>('button, a[href], input, select, summary')) {
    if (!element.checkVisibility()) continue
    const name = element.textContent!.trim() || element.getAttribute('name') || element.closest('label')?.textContent || element.id
    if (!name) found.push('no name: ' + element.outerHTML.slice(0, 80))
    element.scrollIntoView({ block: 'center' })
    const { left, right, top, bottom } = element.getBoundingClientRect()
    if (left < 0 || right > innerWidth + .5 || top < 0 || bottom > innerHeight + .5) { found.push(`cut off: ${name} (${[left, top, right, bottom].map(Math.round).join(' ')})`); continue }
    const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2)
    if (!hit || !element.contains(hit) && !hit.contains(element)) found.push('covered: ' + name)
    if (element.scrollWidth > element.clientWidth + 1 && getComputedStyle(element).display !== 'inline' && !element.matches('input, select')) found.push('text cut off: ' + name)
  }
  root.scrollTo(0, 0)
  if (document.getAnimations().length) found.push('something moves')
  return found
})

test.beforeEach(async ({ page }) => {
  // A real defect, to prove that these checks see one: `npm run test:browser:menu:negative`.
  if (process.env.SALIMON_MENU_MUTATION === 'layout') await page.addInitScript(() => addEventListener('DOMContentLoaded', () => {
    const style = document.createElement('style')
    style.textContent = '.menu-page .menu-page__content { width: 1500px }'
    document.head.append(style)
  }))
})

for (const [name, { picture, open }] of Object.entries(screens)) {
  test(`MENU-1420 ${name} fits every supported window at every scale`, async ({ page }, info) => {
    const pictures: string[] = [], errors: string[] = []
    page.on('request', request => { const { pathname } = new URL(request.url()); if (/\.(webp|png|jpe?g|avif)$/.test(pathname)) pictures.push(pathname) })
    page.on('pageerror', error => errors.push(error.message))
    await open(page)
    const { image } = menuBackgrounds[picture]
    for (const scale of [100, 115, 125]) {
      await page.evaluate(value => document.querySelector('.menu-page')!.setAttribute('data-ui-scale', String(value)), scale)
      for (const [width, height] of [...desktop, ...narrow]) {
        await page.setViewportSize({ width, height })
        expect(await defects(page), `${name} ${width}x${height} ${scale}%`).toEqual([])
        if (scale === 100) { await settle(page); await page.screenshot({ path: info.outputPath(`${name}-${width}x${height}.png`) }) }
      }
    }
    expect(pictures.at(-1)).toBe(image)
    // The way to a page of the account or the settings leads through the lobby.
    expect(new Set(pictures).size).toBeLessThanOrEqual(picture === 'account-settings' ? 2 : 1)
    expect(errors).toEqual([])
  })
}

test('MENU-1420 every page works without its picture', async ({ page }) => {
  await page.route('**/assets/menu/**', route => route.abort())
  for (const [name, { open }] of Object.entries(screens)) {
    await open(page)
    await settle(page)
    expect(await defects(page), name).toEqual([])
    await expect(page.locator('.menu-page')).toHaveCSS('background-color', 'rgb(8, 14, 25)')
    await page.unrouteAll()
    await page.route('**/assets/menu/**', route => route.abort())
  }
})

test('MENU-1420 a change of state is announced, and errors come first', async ({ page }) => {
  for (const [name, text, live] of [
    ['sign-in-refused', 'Unable to sign in.', 'assertive'], ['google-canceled', 'Google sign-in was canceled.', 'polite'], ['unavailable', 'The account service is unavailable.', 'polite'],
    ['lobby-without-access', 'You cannot enter the world yet.', 'polite'], ['account-profile', 'The account service is unavailable. Try again.', 'assertive'],
  ] as const) {
    await screens[name].open(page)
    const status = page.getByRole('status').filter({ hasText: text })
    await expect(status, name).toHaveAttribute('aria-live', live)
    await page.unrouteAll()
  }
})
