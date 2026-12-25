import { expect, test } from '@playwright/test'
import type { Point2 } from '../../core/src/movement/scout-geometry.ts'
import { canonical, freshWorld, join, live, ownId, travel, type Player } from './online-world/players.ts'

const pod = ({ page }: Player) => page.getByRole('dialog', { name: 'Stasis pod', exact: true })
const press = (player: Player, name: string) => pod(player).getByRole('button', { name, exact: true }).click()
const feedback = (player: Player) => pod(player).getByLabel('Server feedback')

test.beforeEach(freshWorld)
test.afterEach(async ({ browser }) => { for (const context of browser.contexts()) await context.close() })

test('a traveler takes the pod of a sleeping character after a warning, and loses it to someone who is awake', async ({ browser }, info) => {
  const [host, guest] = await Promise.all([join(browser, 'Host', { width: 1280, height: 800 }), join(browser, 'Guest', { width: 1280, height: 800 })])
  // A new character stands 14 m behind its own Scout.
  const [x, y] = canonical(host, ownId(host)), berth: Point2 = [x - 1.2, y - 14 + .5]
  await travel(host, berth)
  await host.page.getByRole('button', { name: 'Open Stasis pod' }).click()
  await press(host, 'Enter the pod')
  await expect(feedback(host)).toHaveText('You are in the pod.')
  await press(host, 'Prepare to log out')
  await press(host, 'Log out now')
  await expect(host.page.locator('.online-notice')).toContainText('You logged out safely')

  await travel(guest, berth)
  const [before, id] = [guest.view().self!.podId, ownId(guest)], sleeper = ownId(host)
  await guest.page.getByRole('button', { name: 'Open Stasis pod' }).click()
  await press(guest, 'Enter and take this pod')
  await expect(pod(guest)).toContainText('that character dies for good')
  await guest.page.screenshot({ path: info.outputPath('claim-warning-1280x800.png') })
  await press(guest, 'Leave the pod alone')
  await expect(feedback(guest)).toHaveText('You left the pod alone.')
  expect(guest.view().self!.podId).toBe(before)
  await press(guest, 'Enter and take this pod')
  await press(guest, 'Take the pod and let the character die')
  await expect(feedback(guest)).toHaveText('You are in the pod. It is yours now.')
  expect(guest.view().self!.podId).not.toBe(before)
  expect(guest.view().characters.get(id)!.posture).toBe('in-pod')
  // Logging out stays a separate decision.
  await expect(pod(guest).getByRole('button', { name: 'Prepare to log out' })).toBeVisible()
  await press(guest, 'Close Stasis pod')

  await host.page.getByRole('button', { name: 'Enter again' }).click()
  await expect(host.page.locator('.online-notice')).toContainText('Another traveler took the pod that it slept in')
  await host.page.screenshot({ path: info.outputPath('pod-taken-1280x800.png') })
  await host.page.getByRole('button', { name: 'Create character' }).click()
  await live(host)
  expect(ownId(host)).not.toBe(sleeper)

  // The guest steps out, and the new character takes the pod from it without a warning, because nobody dies.
  await travel(guest, [berth[0] + 1.2, berth[1] + 13])
  await travel(host, berth)
  await host.page.getByRole('button', { name: 'Open Stasis pod' }).click()
  await press(host, 'Enter and take this pod')
  await expect(feedback(host)).toHaveText('You are in the pod. It is yours now.')
  await expect(guest.page.getByText('You have no pod. If you leave the world, your character dies for good.')).toBeVisible()
  await guest.page.screenshot({ path: info.outputPath('pod-lost-1280x800.png') })
  await guest.page.getByRole('button', { name: 'Leave world' }).click()
  await expect(guest.page.getByRole('dialog', { name: 'Leave the world?' })).toContainText('You have no pod. Your character dies for good if you leave.')
})
