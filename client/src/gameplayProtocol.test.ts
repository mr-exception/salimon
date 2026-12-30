import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  decodeGameplayCommand, decodeGameplayMessage, encodeGameplayCommand, encodeGameplayMessage,
} from '../../core/src/gameplay-network/protocol.ts'

test('browser and Core use the same lossless gameplay wire codec', () => {
  const snapshot = {
    version: 23, kind: 'snapshot', tick: '90071992547409931234', epochS: 0, catalogRevision: 'world-v1',
    entities: [{
      id: 'moving-scout', kind: 'ship', revision: '90071992547409931221',
      position: { frameId: 'inertial', cells: ['9900000000000000123', '-9007199254740998', '0'],
        offsets: ['-1.00000000000000005', '1e-32', '0'] },
    }],
  } as const
  assert.deepEqual(decodeGameplayMessage(encodeGameplayMessage(snapshot)), snapshot)
  const command = {
    version: 23, kind: 'command', sequence: '90071992547409931224', operationId: 'attempt-1',
    intent: { kind: 'interact', action: 'open', targetId: 'target-1' },
  } as const
  assert.deepEqual(decodeGameplayCommand(encodeGameplayCommand(command)), command)
  assert.throws(() => decodeGameplayMessage(JSON.stringify({ ...snapshot, version: 1 })), /Unsupported/)
  assert.throws(() => decodeGameplayMessage(JSON.stringify({ ...snapshot, owner: 'server-only' })), /Invalid/)
  assert.throws(() => decodeGameplayCommand(JSON.stringify({ ...command, sessionId: 'client-selected' })), /Invalid/)
  assert.throws(() => decodeGameplayCommand(JSON.stringify({ ...command, intent: { ...command.intent, health: 1 } })), /Invalid/)
  const entered = { ...snapshot, self: { characterId: 'run-1', lastProcessedInputSequence: '7',
    transferRequest: { proposalId: 'proposal-1', expiresAt: '2026-12-23T10:00:00.000Z' } } } as const
  assert.deepEqual(decodeGameplayMessage(encodeGameplayMessage(entered)), entered)
  assert.throws(() => decodeGameplayMessage(JSON.stringify({ ...entered, self: { characterId: 'run-1', lastProcessedInputSequence: '7', frame: 'hidden' } })), /Invalid/)
  assert.throws(() => decodeGameplayMessage(JSON.stringify({ ...entered, self: { characterId: 'run-1' } })), /Invalid/)
  const seen = (value: object) => JSON.stringify({ ...snapshot, entities: [{ ...snapshot.entities[0], ...value }] })
  assert.doesNotThrow(() => decodeGameplayMessage(seen({ kind: 'character', posture: 'seated' })))
  assert.doesNotThrow(() => decodeGameplayMessage(seen({ kind: 'ship', door: 'closed' })))
  assert.doesNotThrow(() => decodeGameplayMessage(seen({ kind: 'ship', door: 'open', locker: 'built' })))
  for (const value of [{ kind: 'ship', locker: true }, { kind: 'object', locker: 'built' }, { kind: 'character', posture: 'open' }, { kind: 'character', door: 'open' }, { kind: 'ship', door: 'seated' }]) {
    assert.throws(() => decodeGameplayMessage(seen(value)), /Invalid/)
  }
  const flight = { status: 'docked', velocity: [1, 0, 0], heading: [1, 0, 0], dockedTo: 'other-scout' }
  assert.doesNotThrow(() => decodeGameplayMessage(seen({ flight })))
  assert.throws(() => decodeGameplayMessage(seen({ flight: { ...flight, dockedTo: true } })), /Invalid/)
  const { dockedTo, ...free } = flight, spin = [0, 0, .017]
  assert.doesNotThrow(() => decodeGameplayMessage(seen({ flight: { ...free, port: 'north', spin } })))
  for (const wrong of [{ ...flight, port: 'north' }, { ...free, port: 1 }, { ...free, spin: [0, 0] }, { ...free, turning: true }]) {
    assert.throws(() => decodeGameplayMessage(seen({ flight: wrong })), /Invalid/)
  }
  assert.doesNotThrow(() => decodeGameplayMessage(seen({ kind: 'object', deposit: { itemId: 'mineral', remaining: 0 } })))
  for (const value of [{ kind: 'ship', deposit: { itemId: 'mineral', remaining: 1 } }, { kind: 'object', deposit: { itemId: 'mineral', remaining: -1 } },
    { kind: 'object', deposit: { itemId: 'mineral', remaining: 1.5 } }, { kind: 'object', deposit: { itemId: 'mineral', remaining: 1, work: 2 } }]) {
    assert.throws(() => decodeGameplayMessage(seen(value)), /Invalid/)
  }
  assert.doesNotThrow(() => decodeGameplayMessage(seen({ kind: 'object', loot: true })))
  for (const value of [{ kind: 'ship', loot: true }, { kind: 'object', loot: false }, { kind: 'object', loot: true, deposit: { itemId: 'mineral', remaining: 0 } }]) {
    assert.throws(() => decodeGameplayMessage(seen(value)), /Invalid/)
  }
  assert.doesNotThrow(() => decodeGameplayMessage(seen({ kind: 'object', marker: true })))
  for (const value of [{ kind: 'ship', marker: true }, { kind: 'object', marker: 'Camp' }, { kind: 'object', marker: true, name: 'Camp' }]) {
    assert.throws(() => decodeGameplayMessage(seen(value)), /Invalid/)
  }
  for (const contact of [{ as: 'unknown' }, { as: 'wreck' }, { as: 'ship', velocity: [0, 3, 0] }]) {
    assert.doesNotThrow(() => decodeGameplayMessage(seen({ kind: 'scanner-contact', contact })))
  }
  // Nothing can tell more about a contact than the scanner does.
  for (const contact of [{ as: 'character' }, { as: 'unknown', velocity: [0, 3, 0] }, { as: 'ship', owner: 'someone' }]) {
    assert.throws(() => decodeGameplayMessage(seen({ kind: 'scanner-contact', contact })), /Invalid/)
  }
  assert.throws(() => decodeGameplayMessage(seen({ kind: 'ship', contact: { as: 'ship' } })), /Invalid/)
  const cargo = { revision: '4', items: { mineral: 2 }, grams: 2000, slots: 1, capacityGrams: 10_000, capacitySlots: 12 }
  const own = (value: object) => JSON.stringify({ ...entered, self: { ...entered.self, ...value } })
  assert.doesNotThrow(() => decodeGameplayMessage(own({ scanner: { bodies: ['fiction:a.s1.p00'], powered: true, chart: { bodies: '300', routes: '1' } } })))
  for (const change of [{ powered: undefined }, { chart: undefined }, { chart: { bodies: '300' } }, { chart: { bodies: 300, routes: '1' } }, { chart: { bodies: '300', routes: '1', runId: '1' } }]) {
    assert.throws(() => decodeGameplayMessage(own({ scanner: { bodies: ['fiction:a.s1.p00'], powered: true, chart: { bodies: '300', routes: '1' }, ...change } })), /Invalid/)
  }
  const stored = { ...cargo, id: 'cargo:1' }
  const ship = { id: 'scout', revision: '4', chargeJ: 500_000, capacityJ: 2_000_000, fuel: [null, { itemId: 'mineral', remaining: .25 }],
    stock: { mineral: 2 }, fabricator: {}, bench: { job: { id: 1, recipeId: 'module:poison:t1', progress: .5, paused: false } },
    modules: { core: { condition: 1000, maximum: 1000, status: 'normal', levels: { capacity: 2 } },
      thruster: { condition: 90, maximum: 1000, status: 'critical', levels: {}, upgrading: { property: 'durability', progress: .5 } }, storage: { levels: {} },
      pod: { condition: 0, maximum: 1500, status: 'broken', levels: { durability: 1 } } }, docking: 'refused',
    stabilizers: { allowed: true, stored: [{ id: 'gear:0:b', remaining: '1/3' }], hull: [], beside: { shipId: 'other', allowed: true, program: 'stop', hull: [{ id: 'gear:0:a', mount: 'bow-port', remaining: '1999/2', own: true }] } } }
  const suit = { id: 'gear:0:suit', definitionId: 'suit:basic', remaining: '1999/2', location: { kind: 'equipped' } }
  const fitted = { ...suit, id: 'gear:0:part', location: { kind: 'installed', suitId: suit.id, slot: 1 } }
  const done = { output: { jobId: 1, recipeId: 'field-marker-kit:v1' } }
  for (const value of [{ cargo }, { cargo, storage: [stored] }, { cargo: { ...cargo, gear: [suit, fitted] }, toolUpgrades: ['tool-v1'] }, { ship }, { ship: { ...ship, locker: { items: { mineral: 1 }, progress: 0 } } }, { ship: { ...ship, fabricator: done } }, { gathering: {} }, { gathering: { targetId: 'ore', progress: .5 } }, { cargo, gathering: { stopped: 'full' } }]) {
    assert.doesNotThrow(() => decodeGameplayMessage(own(value)))
  }
  const pile = { id: 'loot:run-1', revision: '0', grade: 'uncommon', expiresAtTick: '9', items: { mineral: 2 }, grams: 5000, gear: [suit, fitted] }
  assert.doesNotThrow(() => decodeGameplayMessage(own({ loot: [pile] })))
  assert.doesNotThrow(() => decodeGameplayMessage(own({ loot: [{ ...pile, grade: null, expiresAtTick: null }], wreck: { id: 'wreck-1', grade: 'rare', expiresAtTick: '9' } })))
  for (const wreck of [{ id: 'wreck-1', grade: 'rare' }, { id: 'wreck-1', grade: 'best', expiresAtTick: '9' }, { id: 'wreck-1', grade: 'rare', expiresAtTick: 9 }, { id: 'wreck-1', grade: 'rare', expiresAtTick: '9', shipId: 'scout' }]) {
    assert.throws(() => decodeGameplayMessage(own({ wreck })), /Invalid/)
  }
  for (const value of [pile, [{ ...pile, grams: -1 }], [{ ...pile, runId: 'run-1' }], [{ ...pile, grade: 'mythic' }], [{ ...pile, expiresAtTick: '-1' }], [{ ...pile, expiresAtTick: undefined }], [{ ...pile, items: { mineral: 0 } }]]) {
    assert.throws(() => decodeGameplayMessage(own({ loot: value })), /Invalid/)
  }
  for (const value of [{ toolUpgrades: 'tool-v1' }, ...[{ ...suit, remaining: '.5' }, { ...suit, location: { kind: 'bench' } }, { ...suit, owner: 'x' },
    { ...fitted, location: { ...fitted.location, slot: 2 } }].map(gear => ({ cargo: { ...cargo, gear: [gear] } }))]) {
    assert.throws(() => decodeGameplayMessage(own(value)), /Invalid/)
  }
  for (const value of [{ ship: cargo }, { ship: { ...ship, docking: true } }, ...[{ hull: null }, { stored: [{ id: 'gear:0:b' }] }, { beside: null }, { beside: { ...ship.stabilizers.beside, program: 'spin' } }, { beside: { ...ship.stabilizers.beside, positionM: [0, 0, 0] } }].map(change => ({ ship: { ...ship, stabilizers: { ...ship.stabilizers, ...change } } })), { ship: { ...ship, locker: { items: { mineral: 0 }, progress: 0 } } }, { ship: { ...ship, locker: { items: {}, progress: -1 } } }, { ship: { ...ship, modules: { core: ship.modules.core } } }, { ship: { ...ship, modules: { ...ship.modules, core: { ...ship.modules.core, condition: 1001 } } } }, { ship: { ...ship, modules: { ...ship.modules, storage: { levels: { speed: 1 } } } } }, { ship: { ...ship, modules: { ...ship.modules, storage: { levels: {}, upgrading: { property: 'capacity', progress: 2 } } } } }, { ship: { ...ship, power: {} } }, { ship: { ...ship, stock: { mineral: 0 } } }, { ship: { ...ship, bench: { output: null } } },
    { ship: { ...ship, bench: { job: { ...ship.bench.job, progress: 2 } } } }, { ship: { ...ship, bench: { ...done, tray: [] } } }, { ship: { ...ship, chargeJ: .5 } }, { ship: { ...ship, fuel: [{ itemId: 'mineral', remaining: 0 }] } }]) {
    assert.throws(() => decodeGameplayMessage(own(value)), /Invalid/)
  }
  for (const value of [{ storage: [cargo] }, { storage: stored }, { cargo: stored }, { cargo: { ...cargo, items: { mineral: .5 } } }, { cargo: { ...cargo, items: { mineral: 0 } } }, { cargo: { ...cargo, owner: 'x' } },
    { gathering: { targetId: 'ore' } }, { gathering: { targetId: 'ore', progress: 2 } }, { gathering: { stopped: 'tired' } }]) {
    assert.throws(() => decodeGameplayMessage(own(value)), /Invalid/)
  }
  const way = { frameId: 'planet:zone:zn:40:-7', points: [[1, 2.5], [-3, 4]] }
  assert.doesNotThrow(() => decodeGameplayMessage(own({ route: 'moving', way })))
  for (const value of [{ way }, { route: 'arrived', way }, { route: 'moving', way: { ...way, points: [] } }, { route: 'moving', way: { ...way, points: [[1]] } },
    { route: 'moving', way: { ...way, points: [[1, '2']] } }, { route: 'moving', way: { ...way, points: Array(65).fill([0, 0]) } }, { route: 'moving', way: { ...way, characterId: 'run-2' } },
    { route: 'moving', way: { points: way.points } }]) assert.throws(() => decodeGameplayMessage(own(value)), /Invalid/)
  const notebook = { marks: '1', visits: '2', markers: '0' }
  for (const value of [{ notebook }, { guidance: { markerId: 'marker:1', unavailable: true } }, { guidance: { markerId: 'marker:1', distanceM: 12.5, direction: [0, -1] } }]) {
    assert.doesNotThrow(() => decodeGameplayMessage(own(value)))
  }
  for (const value of [{ notebook: { ...notebook, notes: [] } }, { notebook: { ...notebook, marks: 1 } }, { guidance: { markerId: 'marker:1' } },
    { guidance: { markerId: 'marker:1', distanceM: -1, direction: [0, 1] } }, { guidance: { markerId: 'marker:1', distanceM: 1, direction: [0, 1, 0] } }]) {
    assert.throws(() => decodeGameplayMessage(own(value)), /Invalid/)
  }
  const podOffer = { proposalId: 'proposal-1', podId: 'pod-1', expiresAt: '2026-12-23T10:00:00.000Z' }, confirm = { runId: 'run-2', offlineRunId: 'run-3' }
  for (const value of [podOffer, { ...podOffer, confirm }]) assert.doesNotThrow(() => decodeGameplayMessage(own({ podOffer: value })))
  for (const value of [{ ...podOffer, runId: 'run-2' }, { ...podOffer, expiresAt: 'soon' }, { ...podOffer, confirm: { runId: 'run-2' } }, { ...podOffer, confirm: null }]) {
    assert.throws(() => decodeGameplayMessage(own({ podOffer: value })), /Invalid/)
  }
  const spareSuit = { id: 'gear:0:suit', definitionId: 'suit:basic', remaining: '900/1', location: { kind: 'inventory' } }
  const nothing = { items: {}, confirmed: false, overfull: false }, theirs = { items: { mineral: 2 }, gear: [spareSuit], confirmed: true, overfull: false }
  const trade = { tradeId: 'trade:1', revision: '3', characterId: 'run-2', state: 'open', own: nothing, other: theirs }
  for (const value of [{ trade }, { trade: { ...trade, state: 'invited', other: nothing } }, { partners: ['run-2'] }, { tradeEnd: { tradeId: 'trade:1', outcome: 'ended' } }]) {
    assert.doesNotThrow(() => decodeGameplayMessage(own(value)))
  }
  for (const value of [{ trade: { ...trade, state: 'closed' } }, { trade: { ...trade, other: { ...theirs, grams: 5 } } }, { trade: { ...trade, own: { ...nothing, items: { mineral: 0 } } } },
    { trade: { ...trade, other: { ...theirs, gear: [{ id: spareSuit.id }] } } }, { partners: 'run-2' }, { tradeEnd: { tradeId: 'trade:1', outcome: 'lost' } }]) {
    assert.throws(() => decodeGameplayMessage(own(value)), /Invalid/)
  }
  const envelope = { version: 23, kind: 'command', sequence: '1' } as const
  const enter = { ...envelope, intent: { kind: 'enter' } } as const
  const review = { ...envelope, operationId: 'review-1',
    intent: { kind: 'review-transfer', proposalId: 'proposal-1', decision: 'approve' } } as const
  const offer = { kind: 'offer-trade', tradeId: 'trade:1', tradeRevision: '3', items: { mineral: 2 }, gear: [spareSuit.id] }
  const asking = (intent: object) => JSON.stringify({ ...envelope, operationId: 'trade-1', intent })
  for (const intent of [offer, { ...offer, items: {}, gear: [] }, { kind: 'invite-trade', characterId: 'run-2' }, { kind: 'confirm-trade', tradeId: 'trade:1', tradeRevision: '3' }]) {
    assert.deepEqual(decodeGameplayCommand(asking(intent)).intent, intent)
  }
  for (const intent of [{ ...offer, items: { mineral: .5 } }, { ...offer, items: { mineral: 0 } }, { ...offer, gear: [spareSuit.id, spareSuit.id] }, { ...offer, gear: spareSuit.id }, { ...offer, characterId: 'run-2' },
    { kind: 'confirm-trade', tradeId: 'trade:1' }, { kind: 'accept-trade' }]) assert.throws(() => decodeGameplayCommand(asking(intent)), /Invalid/)
  const walk = { ...envelope, intent: { kind: 'walk-to', frameId: 'ship:one', x: 1, y: -2 } } as const
  const approach = { ...envelope, intent: { kind: 'approach', targetId: 'ship:one:fabricator' } } as const
  assert.deepEqual(decodeGameplayCommand(encodeGameplayCommand(approach)), approach)
  for (const extra of [{ operationId: 'approach-1' }, { intent: { kind: 'approach' } }, { intent: { ...approach.intent, x: 1 } }, { intent: { kind: 'approach', targetId: '' } }]) {
    assert.throws(() => decodeGameplayCommand(JSON.stringify({ ...approach, ...extra })), /Invalid/)
  }
  const move = { ...envelope, operationId: 'move-1', intent: { kind: 'move-items', containerId: 'cargo:1', direction: 'store',
    itemId: 'mineral', count: 2, carriedRevision: '4', storedRevision: '0' } } as const
  const take = { ...envelope, operationId: 'take-1', intent: { kind: 'take-fuel', slot: 0, carriedRevision: '4', shipRevision: '2' } } as const
  const load = { ...take, intent: { ...take.intent, kind: 'load-fuel', itemId: 'mineral' } } as const
  const claim = { ...take, intent: { kind: 'claim-output', machine: 'bench', jobId: 1, carriedRevision: '4', shipRevision: '2' } } as const
  const start = { ...take, intent: { kind: 'start-job', machine: 'fabricator', recipeId: 'field-marker-kit:v1', carriedRevision: '4', shipRevision: '2' } } as const
  const place = { ...take, intent: { kind: 'place-gear', gearId: suit.id, to: suit.location, carriedRevision: '4' } } as const
  const gear = [place, { ...take, intent: { kind: 'place-gear', gearId: fitted.id, to: fitted.location, carriedRevision: '4' } },
    { ...take, intent: { kind: 'switch-suit', gearId: 'gear:0:other', wornId: suit.id, carriedRevision: '4' } },
    { ...take, intent: { kind: 'move-gear', containerId: 'cargo:1', direction: 'store', gearId: suit.id, carriedRevision: '4', storedRevision: '2' } },
    { ...take, intent: { kind: 'repair-suit', gearId: suit.id, amount: '1/2', carriedRevision: '4', shipRevision: '2' } },
    { ...take, intent: { kind: 'upgrade-tool', recipeId: 'tool-v1', carriedRevision: '4' } },
    { ...take, intent: { kind: 'repair-module', module: 'thruster', minerals: 2, carriedRevision: '4', shipRevision: '2' } },
    { ...take, intent: { kind: 'plan-locker', carriedRevision: '4', shipRevision: '2' } },
    { ...take, intent: { kind: 'supply-locker', itemId: 'mineral', count: 2, carriedRevision: '4', shipRevision: '2' } },
    { ...take, intent: { kind: 'upgrade-module', module: 'storage', property: 'capacity', level: 1, carriedRevision: '4', shipRevision: '2' } }]
  for (const value of gear) assert.deepEqual(decodeGameplayCommand(JSON.stringify(value)), value)
  for (const intent of [{ ...place.intent, to: { kind: 'drawer' } }, { ...place.intent, to: { kind: 'equipped', suitId: suit.id } }, { ...gear[4]!.intent, amount: '1' },
    { ...gear[6]!.intent, minerals: 0 }, { ...gear[6]!.intent, module: 'storage' }, { ...gear[7]!.intent, level: 0 }, { ...gear[7]!.intent, property: 'speed' },
    { ...claim.intent, machine: 'core' }, { ...claim.intent, jobId: '1' }, { ...start.intent, ingredients: {} }, { ...take.intent, slot: -1 }, { ...take.intent, itemId: 'mineral' }, { ...load.intent, shipRevision: 2 }, { ...load.intent, shipId: 'other' }]) {
    assert.throws(() => decodeGameplayCommand(JSON.stringify({ ...take, intent })), /Invalid/)
  }
  const grab = { ...take, intent: { kind: 'take-loot', lootId: 'loot:run-1', lootRevision: '0', itemId: 'mineral', count: 2, carriedRevision: '4' } } as const
  const pick = { ...take, intent: { kind: 'take-loot-gear', lootId: 'loot:run-1', lootRevision: '0', gearId: suit.id, carriedRevision: '4' } } as const
  const drop = { ...take, intent: { kind: 'drop-items', itemId: 'mineral', count: 2, carriedRevision: '4' } } as const
  const putDown = { ...take, intent: { kind: 'drop-gear', gearId: suit.id, carriedRevision: '4' } } as const
  for (const value of [drop, putDown]) assert.deepEqual(decodeGameplayCommand(encodeGameplayCommand(value)), value)
  for (const intent of [{ ...drop.intent, count: 0 }, { ...drop.intent, gearId: suit.id }, { ...putDown.intent, carriedRevision: 4 }, { ...putDown.intent, position: [0, 0, 0] }]) {
    assert.throws(() => decodeGameplayCommand(JSON.stringify({ ...take, intent })), /Invalid/)
  }
  for (const intent of [{ ...grab.intent, count: 0 }, { ...grab.intent, lootRevision: 0 }, { ...grab.intent, gearId: suit.id }, { ...pick.intent, count: 1 }]) {
    assert.throws(() => decodeGameplayCommand(JSON.stringify({ ...take, intent })), /Invalid/)
  }
  const mark = { ...take, intent: { kind: 'record-mark', name: 'Camp ⛺', note: '"'.repeat(160), landmarkId: null } } as const
  const deploy = { ...take, intent: { kind: 'deploy-marker', name: '', placeId: '0123456789abcdef', carriedRevision: '4' } } as const
  const rename = { ...take, intent: { kind: 'rename-marker', markerId: 'marker:0123456789abcdef', name: 'North', markerRevision: '0' } } as const
  const read = { ...envelope, intent: { kind: 'read-notebook', section: 'marks', from: 32 } } as const
  const follow = { ...envelope, intent: { kind: 'follow-marker', markerId: null } } as const
  const route = { ...take, intent: { kind: 'record-route', name: 'Home', note: '', frameId: 'planet:zone', originId: null, destinationId: 'fiction:a.s1.star', routesRevision: '0' } } as const
  const chart = { ...envelope, intent: { kind: 'read-chart', section: 'routes', from: 0 } } as const
  for (const intent of [{ ...route.intent, name: 'x'.repeat(49) }, { ...route.intent, originId: undefined }, { ...route.intent, destinationId: null }, { ...route.intent, frameId: 'no spaces' },
    { ...route.intent, routesRevision: 0 }, { ...route.intent, positionM: [0, 1, 0] }]) assert.throws(() => decodeGameplayCommand(JSON.stringify({ ...take, intent })), /Invalid/)
  for (const intent of [{ ...chart.intent, section: 'marks' }, { ...chart.intent, from: .5 }, { ...chart.intent, shipId: 'scout' }]) assert.throws(() => decodeGameplayCommand(JSON.stringify({ ...envelope, intent })), /Invalid/)
  for (const value of [route, chart, mark, deploy, rename, read, follow]) assert.deepEqual(decodeGameplayCommand(encodeGameplayCommand(value)), value)
  for (const intent of [{ ...mark.intent, name: 'x'.repeat(49) }, { ...mark.intent, note: 'x'.repeat(161) }, { ...mark.intent, note: 'a\nb' }, { ...mark.intent, note: '\ud83d' },
    { ...mark.intent, position: [0, 1, 0] }, { ...deploy.intent, landmarkId: null }, { ...rename.intent, markerRevision: 0 }]) {
    assert.throws(() => decodeGameplayCommand(JSON.stringify({ ...take, intent })), /Invalid/)
  }
  for (const intent of [{ ...read.intent, section: 'all' }, { ...read.intent, from: -1 }, { ...read.intent, runId: 'run-1' }, { ...follow.intent, markerId: 'no spaces' }]) {
    assert.throws(() => decodeGameplayCommand(JSON.stringify({ ...envelope, intent })), /Invalid/)
  }
  for (const value of [enter, review, walk, move, take, load, start, claim, grab, pick]) assert.deepEqual(decodeGameplayCommand(encodeGameplayCommand(value)), value)
  // Entry belongs to its connection; durable lifecycle operations always carry a retry identity.
  assert.throws(() => decodeGameplayCommand(JSON.stringify({ ...enter, operationId: 'enter-1' })), /Invalid/)
  assert.throws(() => decodeGameplayCommand(JSON.stringify({ ...envelope, intent: { kind: 'provision' } })), /Invalid/)
  assert.throws(() => decodeGameplayCommand(JSON.stringify({ ...review, intent: { ...review.intent, decision: 'force' } })), /Invalid/)
  for (const value of [{ count: 0 }, { count: 1.5 }, { count: '2' }, { direction: 'drop' }, { storedRevision: 0 }, { shipId: 'other' }]) {
    assert.throws(() => decodeGameplayCommand(JSON.stringify({ ...move, intent: { ...move.intent, ...value } })), /Invalid/)
  }
  assert.throws(() => decodeGameplayCommand(JSON.stringify({ ...review, intent: { ...review.intent, runId: 'other' } })), /Invalid/)
})
