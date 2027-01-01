const { createHash } = require('node:crypto')
const { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { publishedWorlds } = require('../../dist/world/catalog')

const published = join(__dirname, '../../src/world/publications')
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const [starter] = publishedWorlds.bundles

/** The approved planets with the values and seeds of the canonical cohort. The distance to Earth is the nearest one and the one of the system. */
const cohort = {
  'starter-s000006-p01': { bodyId: 'salimon-fiction:awakening.s000006.p01', starId: 'salimon-fiction:awakening.s000006.star',
    terrainSeed: '12998271323240421337', resourceSeed: '11279524993963774813', distanceLy: [40.91025464533329, 40.910324388673345],
    radiusM: 3846120, massKg: 9.473146049300199e23, orbitM: 360627200144.47156, periodS: 262154113.39495572, starKg: 4.0365941e29, starM: 194275857 },
  'starter-s000006-p00': { bodyId: 'salimon-fiction:awakening.s000006.p00', starId: 'salimon-fiction:awakening.s000006.star',
    terrainSeed: '12548547652339003866', resourceSeed: '2840093553976234364', distanceLy: [40.91028595928216, 40.910324388673345],
    radiusM: 4280230, massKg: 1.230103774934774e24, orbitM: 64374369804.401306, periodS: 19771439.494588666, starKg: 4.0365941e29, starM: 194275857 },
  'starter-s000007-p01': { bodyId: 'salimon-fiction:awakening.s000007.p01', starId: starter.starId,
    terrainSeed: '7510959406585451840', resourceSeed: '14007601265303079592', distanceLy: [41.382454646654, 41.38252464085823],
    radiusM: 4331526, massKg: 1.7034472407195244e24, orbitM: 363000558451.24786, periodS: 183838697.73080927, starKg: 8.3714587e29, starM: 348215164 },
}

/** Two of them with other slopes and conditions, and one with a station, so that tests can tell worlds apart. */
const planets = {
  'starter-s000006-p00': { ...cohort['starter-s000006-p00'], ridgeM: 1200, outside: { equatorC: 24, poleC: -60, radiation: 2, toxicity: 0 } },
  'starter-s000007-p01': { ...cohort['starter-s000007-p01'], ridgeM: 1500, outside: { equatorC: 24, poleC: -90, radiation: 1, toxicity: 0 }, station: true },
}

/** Write one planet with the zone of the published one. Seeds are text, because a number would round them. */
function publish(folder, regionId, { bodyId, starId, terrainSeed, resourceSeed, distanceLy: [nearest, system], radiusM, massKg, orbitM, periodS, starKg, starM, ridgeM, outside, station = false }) {
  const read = name => JSON.parse(readFileSync(join(published, name), 'utf8')), rename = value => JSON.parse(JSON.stringify(value).replaceAll('starter-s000007', regionId))
  const write = (name, value, seeds = {}) => {
    const bytes = Object.entries(seeds).reduce((text, [mark, digits]) => text.replace(`"${mark}"`, digits), JSON.stringify(value)), file = regionId + '-' + name + '-v1.json'
    writeFileSync(join(folder, file), bytes)
    return { revision: regionId + '-' + name + '-v1', file, digest: sha256(bytes) }
  }
  const revision = name => regionId + '-' + name + '-v1', zone = rename(read(starter.world.file))
  const world = write('world', { ...zone, revision: revision('world'), planet: { id: bodyId }, star: { id: starId }, physical: { radius_meters: radiusM },
    terrain: { ...zone.terrain, seed: 'TERRAIN', ...(ridgeM && { ridge_height_meters: ridgeM }) }, resources: { ...zone.resources, seed: 'RESOURCES' },
    starter: { ...zone.starter, earthDistanceLy: [nearest, 2 * system - nearest], manifest: { ...zone.starter.manifest, id: regionId + '-manifest-v1', startingPlanetIds: [bodyId] } } },
  { TERRAIN: terrainSeed, RESOURCES: resourceSeed })
  const { revision: _, ...motion } = write('motion', { ...read(starter.motion.file), world_sha256: world.digest, semi_major_axis_meters: orbitM, period_seconds: periodS,
    star_mass_kg: starKg, planet_mass_kg: massKg, star_radius_meters: starM, planet_radius_meters: radiusM })
  const environment = write('environment', { ...read(starter.environment.file), revision: revision('environment'), bodyId, ...(outside && { outside }) })
  return { bodyId, starId, regionId, world, motion, environment,
    station: station ? write('station', { ...read(starter.station.file), revision: revision('station'), bodyId, id: regionId + '-orbital-1' }) : null }
}

/** Write the approved planets, each with the ground, zone and conditions of today's planet. Their published documents came from this. */
const publishApproved = folder => Object.entries(cohort).map(([regionId, planet]) => publish(folder, regionId, planet))

/** The published planet and the fixtures in a folder of their own, as one registry. */
function fixtureWorlds(t) {
  const root = mkdtempSync(join(tmpdir(), 'salimon-worlds-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const { file } of [starter.world, starter.motion, starter.environment, starter.station]) copyFileSync(join(published, file), join(root, file))
  return { root, registry: { version: 1, revision: 'fixture-worlds-v1', bundles: [starter, ...Object.entries(planets).map(([regionId, planet]) => publish(root, regionId, planet))] } }
}
module.exports = { fixtureWorlds, planets, publishApproved, sha256 }
