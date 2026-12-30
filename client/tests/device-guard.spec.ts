import { devices, expect, test, type Browser, type BrowserContextOptions, type Page } from '@playwright/test'
import { mobileSupportTarget } from '../src/deviceGuard/countdown.ts'
import { menuBackgrounds } from '../src/menu/backgrounds.ts'
import { textContrast } from './menu/contrast.ts'
import { answerAsCore } from './menu/core.ts'

const { userAgent: desktopSafari } = devices['Desktop Safari']
const linux = devices['Desktop Chrome'].userAgent.replace(/\(.*?\)/, '(X11; Linux x86_64)')
const phonesAndTablets: Record<string, BrowserContextOptions> = {
  'android-phone': devices['Pixel 7'],
  iphone: devices['iPhone 15'],
  'small-iphone': devices['iPhone SE'],
  'android-tablet': devices['Galaxy Tab S4'],
  'android-tablet-as-desktop': { ...devices['Galaxy Tab S4'], userAgent: linux },
  ipad: devices['iPad (gen 7)'],
  'ipad-as-mac': { ...devices['iPad Pro 11'], userAgent: desktopSafari },
}
const start = Date.parse('2026-12-30T07:39:15Z')

/** A page of its own, with everything that it asks for. */
async function visit(browser: Browser, baseURL: string, options: BrowserContextOptions) {
  const context = await browser.newContext({ baseURL, ...options })
  const page = await context.newPage()
  const asked: string[] = [], errors: string[] = []
  page.on('request', request => asked.push(request.url()))
  page.on('websocket', socket => asked.push(socket.url()))
  page.on('pageerror', error => errors.push(error.message))
  return { context, page, asked, errors }
}
const guard = (page: Page) => page.getByRole('heading', { name: 'Your journey awaits.', level: 1 })
const timer = (page: Page) => page.getByRole('timer', { name: 'Time until mobile support' })
const reading = (page: Page) => timer(page).locator('strong').allTextContents()

/** Nothing sticks out of the window, and no text is cut off or lies over another. */
async function fits(page: Page, name: string) {
  const problems = await page.evaluate(() => {
    const found: string[] = []
    if (document.documentElement.scrollWidth > innerWidth) found.push('the page is too wide')
    const parts = [...document.querySelectorAll('.device-guard :is(img, svg, h1, h2, p, .device-guard__countdown > div)')].map(node => ({ node, box: node.getBoundingClientRect() }))
    for (const [i, { node, box }] of parts.entries()) {
      const label = node.textContent || node.nodeName
      if (box.left < 0 || box.right > innerWidth || box.top + scrollY < 0) found.push(`${label} is outside`)
      if (node.scrollWidth > node.clientWidth + 1 && node instanceof HTMLElement) found.push(`${label} is cut off`)
      for (const other of parts.slice(i + 1)) if (box.left < other.box.right - 1 && other.box.left < box.right - 1 && box.top < other.box.bottom - 1 && other.box.top < box.bottom - 1) found.push(`${label} covers ${other.node.textContent}`)
    }
    return found
  })
  expect(problems, name).toEqual([])
}

for (const [name, device] of Object.entries(phonesAndTablets)) {
  test(`GUARD-1478 ${name} gets the welcome page in both directions and nothing of the game`, async ({ browser, baseURL }, info) => {
    const { context, page, asked, errors } = await visit(browser, baseURL!, { ...device, reducedMotion: 'reduce' })
    const { width, height } = device.viewport!
    for (const path of ['/', '/online', '/?scene=expedition', '/auth/google/return?google=registration']) {
      await page.goto(path)
      await expect(guard(page), path).toBeVisible()
    }
    for (const [direction, viewport] of [['portrait', { width: Math.min(width, height), height: Math.max(width, height) }], ['landscape', { width: Math.max(width, height), height: Math.min(width, height) }]] as const) {
      await page.setViewportSize(viewport)
      for (const load of ['turned', 'loaded']) {
        if (load === 'loaded') await page.goto('/')
        await expect(guard(page)).toBeVisible()
        await page.waitForLoadState('networkidle')
        await fits(page, `${name} ${direction} ${load}`)
      }
      await page.screenshot({ path: info.outputPath(`${name}-${direction}.png`), fullPage: true })
    }
    await expect(page.locator('form, input, button, a, canvas, .menu-page')).toHaveCount(0)
    expect(asked.filter(url => new URL(url).origin !== baseURL)).toEqual([])
    expect(asked.filter(url => /Game|OnlinePlay|\/assets\/art\//.test(url))).toEqual([])
    expect([...new Set(asked.map(url => new URL(url).pathname).filter(path => path.startsWith('/assets/menu/')))]).toEqual([menuBackgrounds.authentication.image])
    expect(await page.evaluate(() => [localStorage.length, sessionStorage.length, document.cookie])).toEqual([0, 0, ''])
    expect(errors).toEqual([])
    await context.close()
  })
}

const computers: Record<string, BrowserContextOptions> = {
  compact: { viewport: { width: 960, height: 600 } },
  usual: { viewport: { width: 1280, height: 720 } },
  large: { viewport: { width: 1920, height: 1080 } },
  'narrow window': { viewport: { width: 390, height: 844 } },
  'laptop with a touchscreen': { viewport: { width: 1280, height: 800 }, hasTouch: true, userAgent: linux },
  'touch Mac': { viewport: { width: 1280, height: 800 }, hasTouch: true, userAgent: desktopSafari },
  'Windows laptop with a touchscreen': { viewport: { width: 1280, height: 800 }, hasTouch: true, userAgent: devices['Desktop Chrome'].userAgent },
}
for (const [name, options] of Object.entries(computers)) {
  test(`GUARD-1478 a computer still gets the sign-in: ${name}`, async ({ browser, baseURL }) => {
    const { context, page, asked } = await visit(browser, baseURL!, options)
    await answerAsCore(page)
    await page.goto('/')
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
    await expect(guard(page)).toHaveCount(0)
    expect(asked.filter(url => url.includes('DeviceGuard'))).toEqual([])
    await context.close()
  })
}

test('GUARD-1478 the public pages and the account preview stay open on a phone', async ({ browser, baseURL }) => {
  const { context, page } = await visit(browser, baseURL!, devices['iPhone 15'])
  await answerAsCore(page)
  for (const [path, heading] of [['/about.html', 'Salimon: Echoes of Absenat'], ['/terms.html', /Terms/], ['/privacy.html', /Privacy/], ['/account-preview', 'Sign in']] as const) {
    await page.goto(path)
    await expect(page.getByRole('heading', { name: heading }).first(), path).toBeVisible()
    await expect(guard(page)).toHaveCount(0)
  }
  await context.close()
})

test('GUARD-1478 the countdown follows the clock through a reload and a sleeping tab, in every timezone', async ({ browser, baseURL }) => {
  for (const timezoneId of ['UTC', 'Pacific/Kiritimati', 'America/Los_Angeles']) {
    const { context, page } = await visit(browser, baseURL!, { ...devices['iPhone 15'], timezoneId })
    await page.clock.install({ time: start })
    await page.goto('/')
    await page.clock.pauseAt(start + 60_000)
    await expect.poll(() => reading(page), timezoneId).toEqual(['164', '04', '19', '45'])
    await expect(page.getByText('12 June 2027, 12:00 UTC')).toBeVisible()
    await page.clock.runFor(1000)
    await expect.poll(() => reading(page)).toEqual(['164', '04', '19', '44'])
    await page.clock.runFor(45_000)
    await expect.poll(() => reading(page)).toEqual(['164', '04', '18', '59'])
    // A sleeping tab runs no timers. Coming back reads the clock at once.
    await page.clock.setSystemTime(start + 86_400_000)
    expect(await reading(page)).toEqual(['164', '04', '18', '59'])
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await expect.poll(() => reading(page)).toEqual(['163', '04', '20', '45'])
    await page.reload()
    await expect.poll(() => reading(page)).toEqual(['163', '04', '20', '45'])
    await context.close()
  }
})

test('GUARD-1478 at the target the countdown gives way to a neutral status, and the game stays closed', async ({ browser, baseURL }, info) => {
  const target = Date.parse(mobileSupportTarget)
  const { context, page, asked } = await visit(browser, baseURL!, devices['iPhone 15'])
  await page.clock.install({ time: target - 60_000 })
  await page.goto('/')
  await page.clock.pauseAt(target - 1000)
  await expect.poll(() => reading(page)).toEqual(['00', '00', '00', '01'])
  await page.clock.runFor(999)
  expect(await reading(page)).toEqual(['00', '00', '00', '01'])
  await page.clock.runFor(1)
  const ended = page.getByRole('heading', { name: 'Mobile support launch update pending' })
  await expect(ended).toBeVisible()
  await expect(timer(page)).toHaveCount(0)
  await page.clock.runFor(100_000)
  await page.reload()
  await expect(ended).toBeVisible()
  await expect(guard(page)).toBeVisible()
  await expect(page.getByText('Mobile support is coming')).toHaveCount(0)
  await fits(page, 'ended')
  await page.screenshot({ path: info.outputPath('ended.png'), fullPage: true })
  expect(asked.filter(url => new URL(url).origin !== baseURL)).toEqual([])
  await context.close()
})

test('GUARD-1478 the page stays readable on its picture, without it, and with large text', async ({ browser, baseURL }, info) => {
  for (const missing of [false, true]) {
    const { context, page } = await visit(browser, baseURL!, devices['iPhone 15'])
    if (missing) await page.route('**/assets/menu/**', route => route.fulfill({ status: 404 }))
    await page.goto('/')
    await page.waitForLoadState('networkidle')
    await expect(page.getByRole('img', { name: 'Salimon: Echoes of Absenat' })).toBeVisible()
    await expect(page.locator('.device-guard')).toHaveCSS('background-color', 'rgb(8, 14, 25)')
    for (const text of await page.locator('.device-guard :is(h1, h2, p, strong, span)').all()) {
      expect(await textContrast(page, text), (await text.textContent())!).toBeGreaterThanOrEqual(4.5)
    }
    expect(await page.evaluate(() => document.getAnimations().length)).toBe(0)
    if (missing) await page.screenshot({ path: info.outputPath('missing-picture.png'), fullPage: true })
    await context.close()
  }
  const { context, page } = await visit(browser, baseURL!, { ...devices['iPhone SE'] })
  await page.goto('/')
  await expect(guard(page)).toBeVisible()
  for (const [size, columns] of [['100%', 4], ['150%', 2], ['200%', 2]] as const) {
    await page.evaluate(value => { document.documentElement.style.fontSize = value }, size)
    expect(await page.evaluate(() => getComputedStyle(document.querySelector('.device-guard__countdown')!).gridTemplateColumns.split(' ').length), size).toBe(columns)
    await fits(page, `text ${size}`)
    await page.screenshot({ path: info.outputPath(`text-${size.slice(0, -1)}.png`), fullPage: true })
  }
  await context.close()
})
