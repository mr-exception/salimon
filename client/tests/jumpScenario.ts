import { startingResourceInventory } from '../src/resourceInventory.ts'
import { type JumpNavigation, type NavigationFixture } from '../src/jumpNavigation.ts'

export const qualification: NavigationFixture = {
  constructionTicks: 2, commissioningWatts: 1000, constructionInputs: { mineral: 2 },
  mount: { id: 'fixture-mount', fits: true, reachable: true },
  environment: { phase: 'space', verified: () => true, destinationReady: false, hazards: [],
    chart: new Map([['Survey beacon', [1_000, 150, 0]]]), maximumSpeedMps: 10_000,
    minimumDurability: '1/1', clearanceM: 10, alignmentToleranceM: 0.001,
    definition: { id: 'fixture-drive', kind: 'jumpDrive', baseDurability: '100/1', wearPerUnit: '1/1000000000', upgrades: {
      n: [{ blueprint: 'n-tier', multiplier: '1/2', ingredients: { mineral: 1 }, commissioningQ: 2000 }],
      durability: [{ blueprint: 'durability-tier', multiplier: '2/1', ingredients: { mineral: 1 }, commissioningQ: 1000 }],
    } },
  },
}

export const initialNavigation: JumpNavigation = {
  tick: 0, queue: [], failures: {}, project: null,
  inventory: { ...startingResourceInventory(), items: { mineral: 4 } },
  rotation: { heading: [1, 0, 0], up: [0, 0, 1], omega: [0, 0, 0] },
  jump: { revision: 0, ownerId: 'owner', position: [1_000, 0, 0], velocity: [0, 25, 0], forward: [1, 0, 0],
    massKg: 100_000, enginesOff: true, assistActive: false, drive: null, passengers: ['owner', 'guest'], cargo: ['locker'],
    power: { version: 1, revision: 0, freeQ: 500_000_000, safetyQ: 1000, safetyTargetQ: 1000,
      capacityQ: 500_005_000, reservations: [{ consumerId: 'braking', remainingQ: 4000 }] }, pending: null, outcomes: {} },
}
