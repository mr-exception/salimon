const { systemMotion } = require('../../dist/universe/ephemeris')
const { fictionDefinition, fictionRecipe, fictionalGalaxy } = require('../../dist/universe/fiction')

/** The recipe alone as a universe, without a database. */
function computedUniverse() {
  const definition = fictionDefinition([]), galaxy = fictionalGalaxy(definition), systemOf = id => galaxy.locate(id)?.systemId ?? null
  return { release: { recipe: fictionRecipe(definition), reference: { release: 'computed', digest: '0'.repeat(64) } }, systemOf,
    systems: async sector => galaxy.systems(sector, []).map(({ systemId: id, position }) => ({ id, position })),
    async motion(id) {
      const place = galaxy.locate(id), slot = place && galaxy.systems(place.sector, []).find(({ systemId }) => systemId === place.systemId)
      return slot ? systemMotion(galaxy.bodies(slot)) : null
    },
    byId: async () => null }
}
/** The first candidates of the recipe, so that tests do not search for them. */
const candidates = ['salimon-fiction:mw1.3506_7_3.s0001.p01', 'salimon-fiction:mw1.3513_4_-2.s0001.p02', 'salimon-fiction:mw1.3505_-4_-7.s0000.p04']
module.exports = { candidates, computedUniverse }
