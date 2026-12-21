import { type Body, zero } from '../../src/stabilization/rigid-body.ts'
import type { DeploymentProof, MountProof, RemoteInput, RemoteModule, RemoteRating } from '../../src/stabilization/remote-stabilization.ts'
import type { Vec3 } from '../../src/world/vector.ts'

export const heading: Vec3 = [0, 0, 1]
export const up: Vec3 = [0, 1, 0]
// Synthetic fixture values only. Two balanced nozzles model a pure couple on
// the target's local Y axis. The other mode reverses both forces. No shipped
// mount, progression coefficients or public permissions use these ratings.
export const rating: RemoteRating = { revision: 'fixture-mount-v1', maxAttached: 1, deploymentRangeM: 10,
  maxWatts: 60, poweredTicks: 1500, wearPerQ: '1/3', priority: 2,
  orientationGain: 0.6, rateTolerance: 0.01, angleTolerance: 0.015 }

export function moduleState(): RemoteModule {
  return { id: 'remote-module', originShip: 'scout', ratingRevision: rating.revision, tick: '0',
    units: ['thruster-1', 'thruster-2'].map(id => ({
      id, durability: '50000/1', poweredTicks: 0, custody: { kind: 'stored' as const },
    })), program: null }
}

export function mount(tick: string, unitId = 'thruster-1', mountId = 'mount-1'): MountProof {
  return { unitId, mountId, frameId: 'inertial', targetId: 'target', tick, condition: 'operational', derating: 1, allowed: true,
    modes: [1, -1].map(sign => [
      { offsetM: [1, 0, 0], forceNPerWatt: [0, 0, -0.5 * sign] },
      { offsetM: [-1, 0, 0], forceNPerWatt: [0, 0, 0.5 * sign] },
    ]) }
}

export function deployment(tick: string): DeploymentProof {
  return { ...mount(tick), originShip: 'scout', fromM: [-5, 0, 0], mountOffsetM: [1, 0, 0], placementVerified: true, requiredQ: 20 }
}

export function body(omega: Vec3 = zero): Body {
  return { heading, up, omega, positionM: zero, velocityMps: zero, massKg: 100, inertiaKgM2: [60, 60, 60] }
}

export function input(tick: string, module = moduleState(), currentBody = body()): RemoteInput {
  return { tick, module, rating,
    target: { id: 'target', frameId: 'inertial', tick, kind: 'wreck', permitted: true,
      body: currentBody, external: { forceN: zero, torqueNm: zero } },
    mounts: [mount(tick)], deployment: deployment(tick),
    power: { version: 1, revision: 0, capacityQ: 100000, safetyTargetQ: 100, safetyQ: 100,
      freeQ: 99900, reservations: [] }, otherLoads: [],
    generation: { maxWatts: 0, availableQ: 0 } }
}

export const deploy = { kind: 'deploy', targetId: 'target', unitId: 'thruster-1', mountId: 'mount-1' } as const
export const stop = { kind: 'program', program: { kind: 'stop', targetId: 'target' } } as const
export const continuing = { kind: 'continue', targetId: 'target' } as const
