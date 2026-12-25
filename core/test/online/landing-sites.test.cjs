const assert = require('node:assert/strict')
const { test } = require('node:test')
const { openLandingSites } = require('../../dist/online/landing-sites')
const { openStarterCatalog } = require('../../dist/world/catalog')
const { openGround } = require('../../dist/world/ground')

test('a site is refused for each approved reason, and only the ship’s own start lies in the closed area', async () => {
  const { terrain } = (await openStarterCatalog()).source, { radiusM } = terrain
  const ground = openGround({ radiusM, zoneLimitM: 79.99, outerLimitM: 600 })
  const on = (x, z) => terrain.groundM([x, radiusM, z]), standing = position => ({ kind: 'planet-fixed', position })
  const sites = openLandingSites({ ground, terrain, fixed: [{ frame: standing(on(0, 40)) }] })
  const none = { ships: {}, avatars: {} }
  const refuse = (site, world = {}, { wrecks = [], home = false, loot = {} } = {}) => sites.refuse({ ...none, ...world }, loot, 3, 'mine', site, wrecks, home)
  const person = (x, z, extra) => ({ avatars: { a: { fence: 3, frame: standing(on(x, z)), ...extra } } })
  const ship = (shipId, position, flight) => ({ ships: { [shipId]: { shipId, frame: standing(position), ...(flight && { flight }) } } })

  assert.equal(refuse(on(700, 0)), undefined)
  assert.equal(refuse(on(599, 0)), 'closed')
  assert.equal(refuse(on(601, 0)), undefined)
  assert.equal(refuse(on(-30, 0), {}, { home: true }), undefined)
  // The ridges around the zone are too steep, also for a ship that starts there.
  assert.equal(refuse(on(300, 0), {}, { home: true }), 'slope')
  assert.equal(refuse(on(0, 45), {}, { home: true }), 'occupied')

  const site = on(2000, 0)
  assert.equal(refuse(site, ship('other', on(2031, 0))), 'ship')
  assert.equal(refuse(site, ship('other', on(2033, 0))), undefined)
  assert.equal(refuse(site, ship('mine', on(2010, 0))), undefined)
  // Another ship already lands there, or came down there.
  assert.equal(refuse(site, ship('other', on(-30, 0), { site: on(2020, 0), motion: { positionM: [0, 0, 1] } })), 'ship')
  assert.equal(refuse(site, ship('other', on(-30, 0), { down: { speedMps: 3 }, motion: { positionM: on(1980, 0) } })), 'ship')
  assert.equal(refuse(site, {}, { wrecks: [on(2000, 31)] }), 'wreck')
  assert.equal(refuse(site, person(2008, 0)), 'occupied')
  assert.equal(refuse(site, person(2010, 0)), undefined)
  // Someone who was withdrawn by a restart is not there.
  assert.equal(refuse(site, person(2008, 0, { fence: 2 })), undefined)
  const loot = { left: { frame: standing(on(2003, 0)) } }
  assert.equal(refuse(site, {}, { loot }), 'occupied')
  assert.equal(refuse(on(-30, 0), {}, { home: true, loot: { left: { frame: standing(on(-30, 3)) } } }), undefined)

  assert.equal(refuse(terrain.groundM([1, 1, 0])), 'seam')
  const rough = openLandingSites({ ground, fixed: [], terrain: { radiusM, elevationM: ([x]) => Math.abs(x - 2000) < .5 ? 1 : 0 } })
  assert.equal(rough.refuse(none, {}, 3, 'mine', [2000, radiusM, 0], []), 'rough')
})
