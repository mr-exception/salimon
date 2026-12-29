import { test, expect } from '@playwright/test'
import { mkdir, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'

test('shared components retain semantics, keyboard isolation and modal focus', async ({ page }) => {
  await page.goto('/tests/ui.html')
  const planet = page.getByRole('main', { name: 'planet context' })
  await expect(planet.getByRole('meter', { name: 'Health' })).toHaveAttribute('aria-valuetext', '160 / 200 HP')
  await expect(planet.getByRole('progressbar', { name: 'Scan' })).toHaveAttribute('value', '3')
  await expect(planet.getByRole('button', { name: 'Inspect settings' })).toBeVisible()
  const blocked = planet.getByRole('button', { name: 'Take off' })
  await blocked.focus()
  await expect(blocked).toHaveAccessibleDescription('Grounded: takeoff unavailable')
  await page.keyboard.press('Enter')
  await planet.getByRole('button', { name: 'Saving' }).click({ force: true })
  await expect(planet.locator('output')).toHaveText('0')
  await planet.getByRole('textbox', { name: 'Instrument label' }).fill('W input')
  await page.keyboard.press('w')
  await expect.poll(() => page.evaluate(() => (window as unknown as {shortcutCount:number}).shortcutCount)).toBe(0)
  const opener = planet.getByRole('button', { name: 'Inspect equipment' })
  await opener.click()
  const dialog = page.getByRole('dialog', { name: 'Equipment review' })
  await expect(dialog).toBeFocused()
  await page.keyboard.press('w')
  await page.keyboard.press('Shift+Tab')
  await expect(dialog.getByRole('button', { name: 'Close Equipment review' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(dialog.getByRole('textbox')).toBeFocused()
  await page.keyboard.press('w')
  await expect.poll(() => page.evaluate(() => (window as unknown as {shortcutCount:number}).shortcutCount)).toBe(0)
  await page.keyboard.press('Escape')
  await expect(dialog).not.toBeVisible()
  await expect(opener).toBeFocused()
  await opener.click()
  await dialog.getByRole('button', { name: 'Close Equipment review' }).click()
  await expect(opener).toBeFocused()
})

for (const width of [960, 1280, 1920]) test(`repeatable light/dark state references at ${width}`, async ({ page }, testInfo) => {
  await page.setViewportSize({ width, height: width === 960 ? 600 : width === 1280 ? 720 : 1080 })
  await page.goto('/tests/ui.html')
  await page.evaluate(() => document.fonts.ready)
  const directory = testInfo.outputPath('captures')
  await mkdir(directory, { recursive: true })
  const hashes: Record<string, string> = {}
  for (const context of ['planet', 'space']) {
    const region = page.getByRole('main', { name: `${context} context` })
    const primary = region.getByRole('button', { name: 'Inspect equipment' })
    await primary.hover()
    const hover = await primary.evaluate(el => getComputedStyle(el).getPropertyValue('--ui-fill'))
    expect(hover).toBe('rgb(9, 20, 28)')
    await page.keyboard.press('Tab')
    await primary.focus()
    expect(await primary.evaluate(el => getComputedStyle(el).outlineWidth)).toBe('2px')
    expect(await primary.evaluate(el => getComputedStyle(el).transitionDuration)).toBe('0s, 0s')
    if (width === 960 && context === 'planet') {
      const original = await primary.screenshot()
      await primary.evaluate(el => { el.style.setProperty('--ui-fill', '#ff0000') })
      expect((await primary.screenshot()).equals(original)).toBe(false)
      await primary.evaluate(el => { el.style.removeProperty('--ui-fill') })
    }
    const first = await region.screenshot({ animations: 'disabled' })
    const repeat = await region.screenshot({ animations: 'disabled' })
    expect(repeat.equals(first)).toBe(true)
    const path = `${directory}/${context}-${width}.png`
    await writeFile(path, first)
    hashes[path] = createHash('sha256').update(first).digest('hex')
    await testInfo.attach(`${context}-${width}`, { body: first, contentType: 'image/png' })
    await primary.click()
    const dialog = page.getByRole('dialog', { name: 'Equipment review' })
    const box = await dialog.boundingBox()
    expect(box!.x).toBeGreaterThanOrEqual(0)
    expect(box!.y).toBeGreaterThanOrEqual(0)
    const dialogImage = await dialog.screenshot()
    expect((await dialog.screenshot()).equals(dialogImage)).toBe(true)
    await writeFile(`${directory}/dialog-${context}-${width}.png`, dialogImage)
    hashes[`${directory}/dialog-${context}-${width}.png`] = createHash('sha256').update(dialogImage).digest('hex')
    await page.keyboard.press('Escape')
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await writeFile(`${directory}/hashes-${width}.json`, JSON.stringify(hashes, null, 2) + '\n')
})

test('nested dialogs close topmost, consume repeat Escape and safely restore the origin', async ({ page }) => {
  await page.goto('/tests/ui.html')
  const planet = page.getByRole('main', { name:'planet context' })
  const origin = planet.getByRole('button', { name:'Inspect equipment' })
  await origin.click()
  const parent = page.getByRole('dialog', { name:'Equipment review', exact:true })
  const nestedOrigin = parent.getByRole('button', { name:'Inspect nested details' })
  await nestedOrigin.click()
  await expect(page.getByRole('dialog', { name:'Nested details' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog', { name:'Nested details' })).toBeHidden()
  await expect(parent).toBeVisible(); await expect(nestedOrigin).toBeFocused()
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key:'Escape', code:'Escape', repeat:true, bubbles:true, cancelable:true })))
  await expect(parent).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(parent).toBeHidden(); await expect(origin).toBeFocused()
  expect(await page.evaluate(() => (window as unknown as {shortcutCount:number}).shortcutCount)).toBe(0)
})

const outlineWidth = (el: Element) => getComputedStyle(el).outlineWidth

test('a wide panel keeps its title, way out and feedback in view, and only its content scrolls', async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 600 })
  await page.goto('/tests/ui-panels.html')
  const opener = page.getByRole('button', { name: 'Open two columns' })
  await opener.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Sample device' }), content = dialog.locator('.ui-dialog-content')
  await expect(dialog).toBeFocused()
  await dialog.getByRole('combobox', { name: 'Shown outcome' }).selectOption('error')
  const feedback = dialog.getByRole('status', { name: 'Server feedback' })
  await expect(feedback).toHaveText('Error: The server refused. Nothing changed.')
  await expect(feedback).toHaveAttribute('aria-live', 'assertive')
  await dialog.getByRole('button', { name: 'Upgrade' }).focus()
  expect(await content.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
  for (const kept of [feedback, dialog.getByRole('heading', { name: 'Sample device' }), dialog.getByRole('button', { name: 'Close Sample device' })]) await expect(kept).toBeInViewport({ ratio: 1 })

  // Blocked controls stay reachable, say why, and do nothing.
  const blocked = dialog.getByRole('button', { name: 'Offer' })
  await blocked.press('Enter')
  await expect(blocked).toHaveAccessibleDescription('A code has 8 letters and digits.')
  await dialog.getByRole('button', { name: 'Saving' }).press('Enter')
  await expect(dialog.locator('output')).toHaveText('0')
  await dialog.getByRole('button', { name: 'Enter the device' }).press('Enter')
  await expect(dialog.locator('output')).toHaveText('1')

  // The way out is the first control and the last content control wraps to it.
  const way = dialog.getByRole('button', { name: 'Close Sample device' })
  await way.focus()
  await page.keyboard.press('Shift+Tab')
  await expect(dialog.getByRole('button', { name: 'Upgrade' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(way).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(dialog).toBeHidden(); await expect(opener).toBeFocused()
})

test('chamfers are painted: corners react to the pointer and no focus ring is cut off', async ({ page }) => {
  await page.goto('/tests/ui-panels.html')
  await page.getByRole('button', { name: 'Open two columns' }).press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Sample device' })
  const controls = dialog.locator('button, select')
  for (let i = 0; i < await controls.count(); i++) {
    const control = controls.nth(i)
    await control.focus()
    await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab')
    await expect(control).toBeFocused()
    expect(await control.evaluate(outlineWidth)).toBe('2px')
    // The ring needs 5px around the control inside every box that clips.
    expect(await control.evaluate(el => {
      const box = el.getBoundingClientRect()
      for (let parent = el.parentElement; parent && parent.tagName !== 'MAIN'; parent = parent.parentElement) {
        const style = getComputedStyle(parent), around = parent.getBoundingClientRect()
        if (style.clipPath !== 'none') return 'clip-path'
        if (style.overflow !== 'visible' && (box.x - 5 < around.x || box.right + 5 > around.right || box.y - 5 < around.y || box.bottom + 5 > around.bottom)) return parent.className
      }
      return 'free'
    })).toBe('free')
  }
  const main = dialog.getByRole('button', { name: 'Enter the device' })
  await main.scrollIntoViewIfNeeded()
  expect(await main.evaluate(el => { const { x, y } = el.getBoundingClientRect(); return document.elementFromPoint(x + 3, y + 3) === el })).toBe(true)
})

test('columns, tabs and panels fit every desktop size and interface scale', async ({ page }) => {
  for (const [width, height] of [[960, 600], [1280, 720], [1920, 1080], [420, 800]] as const) for (const scale of [100, 125]) {
    await page.setViewportSize({ width, height })
    for (const [opener, name] of [['Open two columns', 'Sample device'], ['Open paired panes', 'Sample storage'], ['Open short decision', 'Give up the device?']] as const) {
      await page.goto(`/tests/ui-panels.html?scene=space&scale=${scale}`)
      await page.getByRole('button', { name: opener }).press('Enter')
      const dialog = page.getByRole('dialog', { name }), where = `${name} ${width} at ${scale}`
      const fit = await dialog.evaluate(el => {
        const { x, y, right, bottom } = el.getBoundingClientRect()
        return { inside: x >= 0 && y >= 0 && right <= innerWidth && bottom <= innerHeight,
          sideways: [el, ...el.querySelectorAll('*')].filter(node => ['auto', 'hidden', 'scroll'].includes(getComputedStyle(node).overflowX) && node.scrollWidth > node.clientWidth).length,
          columns: new Set([...el.querySelectorAll('.ui-column')].map(column => column.getBoundingClientRect().x)).size }
      })
      expect(fit.inside, where).toBe(true)
      expect(fit.sideways, where).toBe(0)
      if (name === 'Sample device') expect(fit.columns, where).toBe(width >= 960 && !(width === 960 && scale === 125) ? 2 : 1)
    }
  }
})

test('narrow paired panes switch by keyboard, and a critical decision is announced', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 800 })
  await page.goto('/tests/ui-panels.html')
  await page.getByRole('button', { name: 'Open paired panes' }).press('Enter')
  const tabs = page.getByRole('tab')
  await expect(page.getByRole('tabpanel', { name: 'Sample storage' })).toBeVisible()
  await tabs.first().focus()
  for (const [key, index] of [['ArrowRight', 1], ['ArrowRight', 0], ['ArrowLeft', 1], ['Home', 0], ['End', 1]] as const) {
    await page.keyboard.press(key)
    await expect(tabs.nth(index)).toBeFocused()
    await expect(tabs.nth(index)).toHaveAttribute('aria-selected', 'true')
  }
  await expect(page.getByRole('tabpanel', { name: 'Your Inventory' })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Open short decision' }).press('Enter')
  await expect(page.getByRole('dialog').getByText('Warning: Without it you cannot rest safely.')).toHaveAttribute('aria-live', 'assertive')
})

test('the industrial look moves briefly, and not at all with reduced motion', async ({ page }) => {
  await page.goto('/tests/ui-panels.html')
  await page.getByRole('button', { name: 'Open two columns' }).press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Sample device' })
  const times = () => dialog.evaluate(el => [getComputedStyle(el).animationName, getComputedStyle(el).animationDuration, getComputedStyle(el.querySelector('.ui-button')!).transitionDuration])
  expect(await times()).toEqual(['none', '0s', '0s, 0s'])
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  expect(await times()).toEqual(['ui-dialog-enter', '0.18s', '0.12s, 0.09s'])
})
