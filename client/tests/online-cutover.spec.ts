import { expect, test } from '@playwright/test'
import { ResourceSession } from '../src/resourceSession.ts'
import { RESOURCE_SAVE_KEY } from '../src/resourceCatalog.ts'
import { createTopDownState } from '../src/topDownRuntime.ts'
import { decodeGameplayCommand } from '../../core/src/gameplay-network/protocol.ts'
import { join, live, ownId } from './online-world/players.ts'

/** A journey that the previous client could continue. */
function localJourney() {
  let raw: string | null = null
  const session = new ResourceSession({ getItem: () => raw, setItem: (_, value) => { raw = value } }, createTopDownState('exterior', true))
  session.survival = { ...session.survival, health: 150 }
  session.checkpoint()
  expect(raw).not.toBeNull()
  return raw!
}

test.afterEach(async ({ browser }) => { for (const context of browser.contexts()) await context.close() })

test('AC-1 every address asks for a sign-in, and a saved local journey opens nothing', async ({ page }, info) => {
  const journey = localJourney()
  await page.addInitScript(([key, save]) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, save)
    localStorage.setItem('salimon:online', '{"signedIn":true,"characterId":"someone"}')
  }, [RESOURCE_SAVE_KEY, journey] as const)
  let sockets = 0
  page.on('websocket', () => { sockets++ })
  for (const path of ['/', '/online', '/?scene=expedition', '/?scene=radar', '/?scene=top-down&view=interior', '/?flightFixture=1&powerFixture=1', '/some/old/link']) {
    await page.goto(path)
    await expect(page.getByRole('button', { name: 'Sign in', exact: true }), path).toBeVisible()
    await expect(page.locator('.top-down-app, .app')).toHaveCount(0)
    await expect(page.getByRole('button', { name: /Continue$|New journey|Enter the world|Export/ })).toHaveCount(0)
  }
  expect(sockets).toBe(0)
  expect(await page.evaluate(key => localStorage.getItem(key), RESOURCE_SAVE_KEY)).toBe(journey)

  await page.goto('/')
  await page.screenshot({ path: info.outputPath('sign-in-1280x720.png') })
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  await page.screenshot({ path: info.outputPath('sign-in-390x844.png') })
  await page.getByRole('link', { name: 'About Salimon' }).click()
  await expect(page.getByText('You need an account to play.')).toBeVisible()
  await page.getByRole('link', { name: 'Play Salimon' }).click()
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
})

test('AC-1 AC-3 a reload keeps the session, and a sign-out ends it at every address', async ({ browser }, info) => {
  const player = await join(browser, 'Reload', { width: 1280, height: 800 })
  const { page } = player
  const id = ownId(player)

  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const settings = page.getByRole('dialog', { name: 'Settings' })
  await settings.getByText('Accessibility', { exact: true }).click()
  await settings.getByLabel('Interface scale').selectOption('125')
  await expect(page.locator('[data-ui-scale]')).toHaveAttribute('data-ui-scale', '125')
  await page.screenshot({ path: info.outputPath('settings-in-the-world.png') })
  const { length } = player.sent
  await page.keyboard.press('w')
  await page.keyboard.press('e')
  expect(player.sent.slice(length).map(text => decodeGameplayCommand(text).intent.kind)).toEqual([])
  await settings.getByLabel('Interface scale').selectOption('100')
  await page.keyboard.press('Escape')
  await expect(settings).toHaveCount(0)

  await page.goto('/?scene=expedition')
  await page.getByRole('button', { name: 'Enter the world' }).click()
  await live(player)
  expect(ownId(player)).toBe(id)
  await expect(page.locator('.top-down-scene')).toHaveAttribute('data-render-ready', 'true')
  await page.keyboard.down('w')
  await page.waitForTimeout(3000)
  await page.keyboard.up('w')
  await page.screenshot({ path: info.outputPath('world-1280x800.png') })

  await page.reload()
  await page.getByRole('button', { name: 'Sign out', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
  const { count } = player.sockets
  for (const path of ['/', '/online', '/?scene=expedition']) {
    await page.goto(path)
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Enter the world' })).toHaveCount(0)
  }
  expect(player.sockets.count).toBe(count)
})
