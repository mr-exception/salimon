import { length, sub, type Vec3 } from '../math.ts'
import type { PublishedSurface, PublishedForecast } from './navigation.ts'

export interface VisibleObject {
  readonly id: string
  readonly label: string
  readonly kind: 'ship' | 'planet' | 'moon' | 'star' | 'asteroid'
  readonly positionM: Vec3
  readonly velocityMps: Vec3
  readonly radiusM: number
  readonly surface?: PublishedSurface
  /** Unit directions of the bow and the roof. An object without them is drawn as a plain sphere. */
  readonly attitude?: { readonly ahead: Vec3; readonly up: Vec3 }
  /** A burnt hull. */
  readonly wreck?: true
  /** A square hall instead of a Scout, with a port in the middle of each side. */
  readonly station?: true
  /** Published ridges, for shading the globe. */
  readonly ridges?: { readonly frequency: number; readonly phase: number }
}

export interface VisibleWorld {
  readonly epochS: number
  readonly ship: VisibleObject
  readonly contacts: readonly VisibleObject[]
  readonly forecast?: PublishedForecast
}

export interface ViewState {
  readonly focusedId: string
  readonly selectedId: string
  readonly yaw: number
  readonly pitch: number
  readonly logDistance: number
  readonly pan: readonly [number, number]
}

export const visibleObjects = (world: VisibleWorld) => [world.ship, ...world.contacts]
export const visibleObject = (world: VisibleWorld, id: string) => visibleObjects(world).find(object => object.id === id)

export const initialView = (world: VisibleWorld): ViewState => ({
  focusedId: world.ship.id, selectedId: world.ship.id,
  yaw: 0.12, pitch: 0.17, logDistance: Math.log(21_000_000), pan: [0, 0],
})

export function reconcileView(world: VisibleWorld, view: ViewState): ViewState {
  if (!visibleObject(world, view.focusedId)) return initialView(world)
  if (!visibleObject(world, view.selectedId)) return { ...view, selectedId: world.ship.id }
  return view
}

export function focusView(world: VisibleWorld, view: ViewState, id: string): ViewState {
  const object = visibleObject(world, id)
  if (!object) return view
  if (object.id === world.ship.id) return { ...initialView(world), yaw: view.yaw, pitch: view.pitch }
  return { ...view, focusedId: id, selectedId: id, pan: [0, 0], logDistance: Math.log(object.radiusM * 3.6) }
}

export function moveView(view: ViewState, kind: 'orbit' | 'pan' | 'zoom', x: number, y = 0, radius = 0): ViewState {
  if (kind === 'orbit') return {
    ...view, yaw: (view.yaw - x * 0.008) % (2 * Math.PI),
    pitch: Math.max(-1.53, Math.min(1.53, view.pitch + y * 0.008)),
  }
  if (kind === 'pan') {
    const distance = Math.exp(view.logDistance)
    return { ...view, pan: [view.pan[0] - x * distance * 0.0016, view.pan[1] + y * distance * 0.0016] }
  }
  return { ...view, logDistance: Math.max(Math.log(Math.max(4, radius * 1.25)),
    Math.min(Math.log(1e11), view.logDistance + x * 0.002)) }
}

export function telemetry(world: VisibleWorld, object: VisibleObject) {
  return {
    distanceKm: length(sub(object.positionM, world.ship.positionM)) / 1_000,
    relativeSpeedMps: length(sub(object.velocityMps, world.ship.velocityMps)),
  }
}
