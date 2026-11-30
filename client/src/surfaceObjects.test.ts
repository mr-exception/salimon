import assert from 'node:assert/strict'
import { test } from 'node:test'
import { planetaryEntities } from './planetarySite.ts'
import { surfaceObjectArt } from './rendering/surfaceObjects.ts'

test('surface sprites distinguish decoration, sources and committed depletion', () => {
  const entities = planetaryEntities()
  const art = (id: string, remaining?: number, initial?: number) =>
    surfaceObjectArt(entities.find(entity => entity.id === id)!, remaining, initial)!
  assert.equal(art('rock:west', 0, 500).family, 'rock')
  assert.equal(art('rock:west', 0, 500).stage, 'intact')
  assert.equal(art('flora:west').family, 'mat')
  assert.equal(art('source:landing:biology:01').family, 'colony')
  const mineral = 'source:landing:mineral:01'
  assert.equal(art(mineral, 500, 500).stage, 'intact')
  assert.equal(art(mineral, 1, 500).stage, 'worked')
  assert.equal(art(mineral, 0, 500).stage, 'remnant')
  assert.equal(art(mineral, 0, 500).variant, art(mineral, 500, 500).variant)
  const rocks = entities.filter(entity => entity.appearance === 'rock')
  const variants = rocks.map(entity => surfaceObjectArt(entity)!.variant)
  assert.ok(new Set(variants).size > 1)
  assert.deepEqual([...rocks].reverse().map(entity => surfaceObjectArt(entity)!.variant), [...variants].reverse())
})
