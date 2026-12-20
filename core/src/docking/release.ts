import { isDeepStrictEqual } from 'node:util'
import { assertLifecycleFrame, type LifecycleFrame } from '../characters/run-persistence'
import type { LiveTick } from '../ship/ship-custody'
import type { DockLink } from './latch'

type Inertial = Extract<LifecycleFrame, { kind: 'open-space' }>
interface BodyHandoff {
  readonly bodyId: string
  readonly attached: Inertial
  readonly detached: Inertial
}
export interface DockRelease {
  readonly tick: LiveTick
  readonly source: BodyHandoff
  readonly target: BodyHandoff
  readonly passageClear: true
}

/** Removing the constraint without a funded impulse cannot change either body's inertial state. */
export function verifyUnforcedDockRelease(link: DockLink, tick: LiveTick, release: DockRelease) {
  if (release.passageClear !== true || release.tick.tick !== tick.tick || release.tick.fence !== tick.fence ||
      release.source.bodyId !== link.source.bodyId || release.target.bodyId !== link.target.bodyId) {
    throw Error('Docking release proof changed')
  }
  const [source, target] = [release.source, release.target]
  if (source.attached.supportId !== target.attached.supportId ||
      source.attached.gravityModelId !== target.attached.gravityModelId) throw Error('Docking release requires a common inertial frame')
  for (const handoff of [source, target]) {
    const { attached, detached } = handoff
    assertLifecycleFrame(attached)
    assertLifecycleFrame(detached)
    if (attached.kind !== 'open-space' || attached.regionId !== link.regionId || !isDeepStrictEqual(attached, detached)) {
      throw Error('Docking release changes inertial state')
    }
  }
}
