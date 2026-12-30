import { expect, test } from '@playwright/test'
import type { Point2 } from '../../core/src/movement/scout-geometry.ts'
import { canonical, carried, freshWorld, gather, join, live, ownId, server, travel, type Player } from './online-world/players.ts'

const dialog = ({ page }: Player, name = 'Trade') => page.getByRole('dialog', { name, exact: true })
const press = (player: Player, name: string) => dialog(player).getByRole('button', { name, exact: true }).click()
const answer = (player: Player) => dialog(player).getByLabel('Server feedback')
const side = (player: Player, name: 'You give' | 'You get') => dialog(player).getByRole('region', { name })
const travelers = (player: Player) => dialog(player).getByRole('list', { name: 'Travelers' }).getByRole('listitem')
const self = (player: Player) => player.view().self!
const gear = (player: Player) => (self(player).cargo!.gear ?? []).map(({ id }) => id)

test.beforeEach(freshWorld)
test.afterEach(async ({ browser }) => { for (const context of browser.contexts()) await context.close() })

test('two players trade items and a spacesuit, one gives a present, and a third one learns nothing', async ({ browser }, info) => {
  const [anna, ben, carl] = await Promise.all([join(browser, 'Anna', { width: 1280, height: 800 }), join(browser, 'Ben', { width: 900, height: 600 }), join(browser, 'Carl', { width: 1280, height: 800 })])
  const [x, y] = canonical(anna, ownId(anna)), inBay = ([left, back]: Point2): Point2 => [x + left, y - 14 + back]
  await Promise.all([gather(anna, 'mineral', 'Banded mineral', 3), gather(ben, 'biomass', 'Plate biomass', 2)])
  // Gear changes inside a Scout, so they meet in Anna's.
  await travel(carl, inBay([0, 3.2]))
  await travel(anna, inBay([.7, 4.2]))
  await travel(ben, inBay([-.7, 4.2]))
  await anna.page.keyboard.press('i')
  await dialog(anna, 'Equipment').getByRole('button', { name: /^Worn: Basic spacesuit/ }).click()
  await dialog(anna, 'Equipment').getByRole('button', { name: 'Take off' }).click()
  await expect(dialog(anna, 'Equipment').getByLabel('Server feedback')).toHaveText(/moved to your inventory/)
  await dialog(anna, 'Equipment').getByRole('button', { name: 'Close Equipment' }).click()
  const suit = self(anna).cargo!.gear!.map(({ id }) => id), mineral = carried(anna, 'mineral'), biomass = carried(ben, 'biomass')

  // Both others are in reach, and the direction tells who is who.
  await anna.page.getByRole('button', { name: 'Trade', exact: true }).click()
  await expect(travelers(anna)).toHaveCount(2)
  const asking = travelers(anna).filter({ hasText: '← left' })
  await asking.getByRole('button', { name: 'Ask for a trade' }).click()
  await expect(answer(anna)).toHaveText('You asked for a trade.')
  await ben.page.getByRole('button', { name: 'Someone wants to trade' }).click()
  await ben.page.screenshot({ path: info.outputPath('trade-request-900x600.png') })
  await press(ben, 'Accept')
  await expect(answer(ben)).toHaveText(/You accepted/)

  await dialog(anna).getByLabel('Banded mineral quantity').selectOption('2')
  await press(anna, 'Offer 2 Banded mineral')
  await press(anna, 'Offer Basic spacesuit')
  await expect(side(ben, 'You get')).toContainText('Basic spacesuit')
  await press(ben, 'Offer 1 Plate biomass')
  await expect(side(anna, 'You get')).toContainText('Plate biomass × 1')
  await press(anna, 'Confirm these terms')
  await expect(side(ben, 'You get')).toContainText('✓ Confirmed')
  // Ben changes the terms, so Anna has to look and confirm again.
  await press(ben, 'Offer 1 Plate biomass')
  await expect(side(anna, 'You give')).toContainText('Not confirmed')
  await press(ben, 'Confirm these terms')
  await expect(side(anna, 'You get')).toContainText('Plate biomass × 2')
  expect([carried(anna, 'mineral'), carried(ben, 'biomass')]).toEqual([mineral, biomass])
  await anna.page.screenshot({ path: info.outputPath('trade-terms-1280x800.png') })
  await ben.page.screenshot({ path: info.outputPath('trade-terms-900x600.png') })
  await press(anna, 'Confirm these terms')
  await expect(answer(anna)).toHaveText('The trade is complete. Both of you have what you agreed on.')
  await expect(dialog(ben)).toContainText('Your last trade is complete.')
  expect([carried(anna, 'mineral'), carried(anna, 'biomass'), carried(ben, 'mineral'), carried(ben, 'biomass')]).toEqual([mineral - 2, 2, 2, biomass - 2])
  expect(gear(anna)).toEqual([])
  expect(gear(ben)).toEqual(expect.arrayContaining(suit))
  expect(self(ben).cargo!.gear!.filter(({ location }) => location.kind === 'inventory')).toHaveLength(1)

  // A present, which survives an outage only as far as Core settled it.
  await travelers(ben).filter({ hasText: '→ right' }).getByRole('button').click()
  await press(anna, 'Accept')
  await press(ben, 'Offer 1 Banded mineral')
  await expect(dialog(ben)).toContainText('This is a gift. You get nothing in return.')
  await press(ben, 'Confirm these terms')
  await expect(side(anna, 'You get')).toContainText('✓ Confirmed')
  await server(ben, false)
  await expect(answer(anna)).toHaveText(/Connection lost/)
  await server(ben, true)
  await Promise.all([live(anna), live(ben), live(carl)])
  await expect(travelers(anna)).not.toHaveCount(0)
  expect([carried(anna, 'mineral'), carried(ben, 'mineral')]).toEqual([mineral - 2, 2])
  await travelers(ben).filter({ hasText: '→ right' }).getByRole('button').click()
  await press(anna, 'Accept')
  await press(ben, 'Offer 1 Banded mineral')
  await press(ben, 'Confirm these terms')
  await expect(side(anna, 'You get')).toContainText('✓ Confirmed')
  await press(anna, 'Confirm these terms')
  await expect(answer(anna)).toHaveText('The trade is complete. Both of you have what you agreed on.')
  await expect.poll(() => [carried(anna, 'mineral'), carried(ben, 'mineral')]).toEqual([mineral - 1, 1])

  // Rejecting and walking away both end a trade without an exchange.
  await travelers(anna).filter({ hasText: '← left' }).getByRole('button').click()
  await press(ben, 'Reject')
  await expect(dialog(anna)).toContainText('Your last trade ended without an exchange.')
  await travelers(anna).filter({ hasText: '← left' }).getByRole('button').click()
  await press(ben, 'Accept')
  await press(ben, 'Close Trade')
  // Carl stands in the way out.
  await travel(carl, inBay([0, -2]))
  await travel(ben, inBay([-.6, .5]))
  await expect(dialog(anna)).toContainText('Your last trade ended without an exchange.')
  await expect(ben.page.getByRole('button', { name: 'Go on trading' })).toHaveCount(0)
  expect([carried(anna, 'mineral'), carried(ben, 'mineral')]).toEqual([mineral - 1, 1])

  // Carl stood next to them until the last trade and was told nothing.
  expect([self(carl).trade, self(carl).tradeEnd]).toEqual([undefined, undefined])
  await expect(carl.page.getByRole('button', { name: /wants to trade|Go on trading/ })).toHaveCount(0)
})
