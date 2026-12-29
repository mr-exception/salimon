import { expect, test, type Page } from '@playwright/test'
import { menuBackgrounds, type MenuBackground } from '../src/menu/backgrounds.ts'
import { textContrast } from './menu/contrast.ts'
import { answerAsCore } from './menu/core.ts'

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
  expect(reached).toEqual(['identifier', 'password', 'Sign in', 'Forgot password?', 'Continue with Google', 'Other account help', 'Settings', 'Credits', 'About Salimon'])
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
