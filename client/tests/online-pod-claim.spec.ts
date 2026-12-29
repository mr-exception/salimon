import { expect, test } from '@playwright/test'
import type { Point2 } from '../../core/src/movement/scout-geometry.ts'
import { canonical, freshWorld, join, live, ownId, time, travel, type Player } from './online-world/players.ts'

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

test('an owner without a pod gives the one in its Scout to a friend, and the sleeper in it dies only after both agreed', async ({ browser }, info) => {
  const size = { width: 1280, height: 800 }
  const [host, sleeper, friend] = await Promise.all(['Host', 'Sleeper', 'Friend'].map(name => join(browser, name, size)))
  const [x, y] = canonical(host!, ownId(host!)), berth: Point2 = [x - 1.2, y - 14 + .5]
  await travel(sleeper!, berth)
  await sleeper!.page.getByRole('button', { name: 'Open Stasis pod' }).click()
  await press(sleeper!, 'Enter and take this pod')
  await expect(feedback(sleeper!)).toHaveText('You are in the pod. It is yours now.')
  await press(sleeper!, 'Prepare to log out')
  await press(sleeper!, 'Log out now')
  await expect(sleeper!.page.locator('.online-notice')).toContainText('You logged out safely')

  const transfer = friend!.page.getByRole('dialog', { name: 'Stasis transfer', exact: true }), choose = (name: string) => transfer.getByRole('button', { name }).click()
  await friend!.page.getByRole('button', { name: 'Stasis transfer' }).click()
  await choose('Create a code')
  const code = (await transfer.locator('.transfer-code strong').textContent())!
  await travel(host!, berth)
  expect(host!.view().self!.podId).toBeUndefined()
  await host!.page.getByRole('button', { name: 'Open Stasis pod' }).click()
  const offer = async () => {
    await pod(host!).getByLabel('Transfer code').fill(code)
    await press(host!, 'Offer this pod')
    await expect(pod(host!)).toContainText('Another character sleeps in this pod')
  }
  // The friend rejects the first offer. That changes nothing, and the code still works.
  await offer()
  await host!.page.screenshot({ path: info.outputPath('assign-warning-1280x800.png') })
  await choose('Reject')
  await expect(transfer.getByLabel('Server feedback')).toHaveText('You rejected the offer.')
  // The second one runs out, and both sides see that without trying anything. Closing the panel does not hide an open one.
  await offer()
  await press(host!, 'Close Stasis pod')
  await host!.page.getByRole('button', { name: 'Open Stasis pod' }).click()
  await expect(pod(host!).getByRole('button', { name: 'Let the sleeping character die' })).toBeVisible()
  await choose('Read the offer')
  await choose('Accept the offer')
  await expect(transfer.getByRole('button', { name: 'Move now and leave everything behind' })).toBeVisible()
  await time(host!, { advanceS: 61 })
  await expect(transfer.getByRole('button', { name: 'Move now and leave everything behind' })).toHaveCount(0)
  await expect(transfer).toContainText('The offer has ended. You did not move.')
  await expect(pod(host!)).toContainText('Your offer has ended')
  await expect(pod(host!).getByRole('button', { name: 'Let the sleeping character die' })).toHaveCount(0)
  await host!.page.screenshot({ path: info.outputPath('offer-ended-host-1280x800.png') })
  await friend!.page.screenshot({ path: info.outputPath('offer-ended-friend-1280x800.png') })
  await offer()
  await choose('Read the offer')
  await choose('Accept the offer')
  // One approval is not enough.
  await choose('Move now and leave everything behind')
  await expect(transfer.getByLabel('Server feedback')).toHaveText(/You did not move/)
  await press(host!, 'Let the sleeping character die')
  await expect(feedback(host!)).toHaveText(/You confirmed the death/)
  await choose('Move now and leave everything behind')
  await expect(transfer.getByLabel('Server feedback')).toHaveText('You moved. This pod is yours now.')
  // The offers told the host neither who the others are nor where they were.
  expect(JSON.stringify(host!.results.filter(({ kind }) => kind === 'pending' || kind === 'confirmed'))).not.toMatch(/position|Sleeper|Friend/)
  await sleeper!.page.getByRole('button', { name: 'Enter again' }).click()
  await expect(sleeper!.page.locator('.online-notice')).toContainText('Your character has died')
})

test('a traveler ends the assignment of the pod of someone awake, and of someone asleep only after a warning', async ({ browser }, info) => {
  const size = { width: 1280, height: 800 }
  const [host, guest] = await Promise.all(['Host', 'Guest'].map(name => join(browser, name, size)))
  const [x, y] = canonical(host!, ownId(host!)), berth: Point2 = [x - 1.2, y - 14 + .5], own = guest!.view().self!.podId
  await travel(guest!, berth)
  await guest!.page.getByRole('button', { name: 'Open Stasis pod' }).click()
  await press(guest!, 'End the assignment')
  await expect(feedback(guest!)).toHaveText('The pod belongs to nobody now.')
  await expect(host!.page.getByText('You have no pod. If you leave the world, your character dies for good.')).toBeVisible()
  await expect(pod(guest!).getByRole('button', { name: 'End the assignment' })).toHaveCount(0)
  await press(guest!, 'Close Stasis pod')
  await travel(guest!, [x + 3, y - 1])

  await travel(host!, berth)
  await host!.page.getByRole('button', { name: 'Open Stasis pod' }).click()
  await press(host!, 'Enter and take this pod')
  await press(host!, 'Prepare to log out')
  await press(host!, 'Log out now')
  await expect(host!.page.locator('.online-notice')).toContainText('You logged out safely')
  await travel(guest!, berth)
  await guest!.page.getByRole('button', { name: 'Open Stasis pod' }).click()
  await press(guest!, 'End the assignment')
  await expect(pod(guest!)).toContainText('that character dies for good')
  await pod(guest!).getByRole('button', { name: 'End it and let the character die' }).scrollIntoViewIfNeeded()
  await guest!.page.screenshot({ path: info.outputPath('unassign-warning-1280x800.png') })
  await press(guest!, 'Leave the assignment alone')
  await press(guest!, 'End the assignment')
  await press(guest!, 'End it and let the character die')
  await expect(feedback(guest!)).toHaveText('The pod belongs to nobody now.')
  expect(guest!.view().self!.podId).toBe(own)
  await press(guest!, 'Close Stasis pod')
  await host!.page.getByRole('button', { name: 'Enter again' }).click()
  await expect(host!.page.locator('.online-notice')).toContainText('Another traveler ended its right to the pod')
})
