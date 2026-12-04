import { geologicalDefinition } from './planetDefinition.ts'
import { rotateLanding } from './landing.ts'
import { samplePlanetSurface } from './planetSurface.ts'
import { STEP_SECONDS } from './simulation.ts'
import { physicalRadiusM, surfaceVelocity } from './contact.ts'
import { relativeM } from './coordinates.ts'
import { length, normal, scale, sub } from './math.ts'
import type { NavigationRuntime } from './navigationRuntime.ts'

/** Scanner selection, never camera Look at, owns the landing target. Without a
 * selection, offer the nearest detected solid contact. Unknown names stay hidden. */
export function landingReadout(navigation: NavigationRuntime) {
  const ship = navigation.clock.state, scanner = navigation.scanner
  const selected = navigation.location?.landing?.surface.bodyId ?? scanner.selected
  const body = scanner.contacts.find(b => b.id === selected)
    ?? (selected === null ? scanner.contacts.filter(b => b.kind === 'planet' || b.kind === 'moon')
      .sort((a, b) => length(relativeM(ship.position, a.position)) - length(relativeM(ship.position, b.position)))[0] : undefined)
  if (!body) return { body: undefined, altitudeM: null, relativeSpeedMps: null }
  const radial = relativeM(ship.position, body.position)
  const solid = body.kind === 'planet' || body.kind === 'moon'
  const reference = solid ? navigation.surfaceDefinitionForBody?.(body.id)
    ?? (navigation.location?.surface.bodyId === body.id ? navigation.location.surface.definition
      : navigation.location ? geologicalDefinition(body.id) : undefined) : undefined
  const baseRadius = physicalRadiusM(body)
  const height = reference?.version === 2 ? samplePlanetSurface({ bodyId: body.id,
    radialM: rotateLanding(scale(normal(radial), baseRadius), body, -ship.tick * STEP_SECONDS) }, reference).heightM : 0
  const radius = baseRadius + height
  return { body, altitudeM: length(radial) - radius,
    relativeSpeedMps: length(sub(ship.velocityMps, surfaceVelocity(body, scale(normal(radial), radius)))) }
}

/** Remaining simulation time from an admitted trajectory. Round a positive
 * fraction up so the display reaches zero only at the terminal tick. */
export function maneuverTimeRemaining(durationTicks: number, elapsedTicks: number): string {
  const total = Math.ceil(Math.max(0, durationTicks - Math.max(0, elapsedTicks)) * STEP_SECONDS)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor(total / 60) % 60
  const seconds = total % 60
  return [hours ? hours + ' h' : '', hours || minutes ? minutes + ' min' : '', seconds + ' s'].filter(Boolean).join(' ')
}

export function landingProgress(navigation: NavigationRuntime): string | null {
  const plan = navigation.location?.landing
  if (!plan) return null
  const elapsed = navigation.clock.state.tick - plan.startTick
  const progress = Math.max(0, Math.min(1, elapsed / plan.durationTicks))
  // Labels describe trajectory progress; they do not drive the domain clock.
  return `${progress >= .9 ? 'Touchdown approach' : progress >= .7 ? 'Flare' : 'Descent'} · ${Math.floor(progress * 100)}% · automatic landing · ${maneuverTimeRemaining(plan.durationTicks, elapsed)} remaining`
}
