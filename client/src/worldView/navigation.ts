import { createFlightKernel, type Source, type SourceRef } from '../flightPhysics/kernel.ts'
import { length, normal, rotateVector, scale, type Vec3 } from '../math.ts'
import type { PlanetReference } from '../planetDefinition.ts'
import { isAuthoredInset, surfaceCell, surfaceCellId, SURFACE_SHELL_MARGIN_M, type AuthoredSurfaceInset } from '../surfaceCell.ts'
import { visibleObject, type VisibleObject, type VisibleWorld } from './model.ts'

const north: Vec3 = [0, 1, 0]

export interface PublishedSurface {
  readonly reference: PlanetReference
  readonly spinRad: number
  readonly inset?: AuthoredSurfaceInset
}

export interface SiteSelection {
  readonly reference: PlanetReference
  readonly radialM: Vec3
  readonly siteId: string
}

export function selectSite(body: VisibleObject, normalInertial: Vec3): SiteSelection | undefined {
  if (!body.surface || length(normalInertial) === 0 || !normalInertial.every(Number.isFinite)) return undefined
  const radius = body.radiusM + SURFACE_SHELL_MARGIN_M
  const bodyFixed = rotateVector(normal(normalInertial), north, -body.surface.spinRad)
  // Remove roundoff from the inverse spin before canonical axis tie-breaking.
  const snapped = bodyFixed.map(value => Math.round(value * 1e12) / 1e12) as [number, number, number]
  const radialM = scale(normal(snapped), radius)
  const { reference, inset } = body.surface
  return { reference, radialM,
    siteId: inset && isAuthoredInset(radialM, inset) ? inset.siteId : surfaceCellId(body.id, surfaceCell(radialM, radius)) }
}

export function siteBody(world: VisibleWorld, site: SiteSelection | undefined): VisibleObject | undefined {
  if (!site) return undefined
  const body = visibleObject(world, site.reference.bodyId)
  const reference = body?.surface?.reference
  return reference?.version === site.reference.version && reference?.digest === site.reference.digest ? body : undefined
}

export function siteDirection(body: VisibleObject, site: SiteSelection): Vec3 {
  return rotateVector(normal(site.radialM), north, body.surface!.spinRad)
}

export interface PublishedForecast {
  readonly source: Source
  readonly expected: SourceRef
  readonly horizonS: number
}

export interface Trajectory {
  readonly id: string
  /** `plan` is what a program would fly, and `after` the way on from its end. */
  readonly kind: 'ship' | 'body' | 'plan' | 'after'
  readonly positionsM: readonly Vec3[]
}

export function readForecast(world: VisibleWorld): readonly Trajectory[] | undefined {
  const publication = world.forecast
  if (!publication) return undefined
  try {
    const { source, expected, horizonS } = publication
    // Reject missing or non-visible contributors without disclosing their IDs.
    if (!Number.isSafeInteger(horizonS) || horizonS <= 0 || horizonS > 600 ||
        source.originEpochS !== world.epochS || expected.bodyIds.length !== world.contacts.length ||
        expected.bodyIds.some(id => !world.contacts.some(body => body.id === id)) ||
        source.bodies.some(body => {
          const visible = world.contacts.find(object => object.id === body.id)
          return !visible || visible.radiusM !== body.radiusM || body.centerAtEpochM.some((m, i) => m !== visible.positionM[i]) ||
            body.velocityMps.some((m, i) => m !== visible.velocityMps[i])
        })) return undefined
    const shared = createFlightKernel(source, expected)
    return [world.ship, ...world.contacts].map(subject => {
      const kernel = subject.id === world.ship.id ? shared : createFlightKernel(
        { ...source, bodies: source.bodies.filter(body => body.id !== subject.id) },
        { ...expected, bodyIds: expected.bodyIds.filter(id => id !== subject.id) },
      )
      let state = { frameId: expected.frameId, epochS: world.epochS, positionM: subject.positionM,
        velocityMps: subject.velocityMps, massKg: 1 }
      const positionsM: Vec3[] = [state.positionM]
      for (let step = 0; step < horizonS; step++) {
        const next = kernel.step(state, 1)
        if (next.kind === 'rejected') throw new Error('Unavailable forecast')
        state = next.state
        positionsM.push(state.positionM)
        if (next.kind === 'contact') break
      }
      return { id: subject.id, kind: subject.id === world.ship.id ? 'ship' : 'body', positionsM }
    })
  } catch {
    return undefined
  }
}
