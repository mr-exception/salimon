import { translate } from './coordinates.ts'
import { convertAnchor, relativeAnchor, rotate2, viewToWorld, type Anchor, type Point2 } from './topDownFrames.ts'
import type { Vibration } from './rendering/graphicsPreferences.ts'
import type { TopDownState } from './topDownRuntime.ts'

export interface WorldCamera { readonly anchor: Anchor; readonly pixelsPerM: number; readonly panned?: boolean; readonly zoomTarget?: number; readonly homeScale?: number }
export const CAMERA_MIN_SCALE = 14, CAMERA_MAX_SCALE = 64, CAMERA_PAN_RADIUS_M = 40

const FOLLOW_LAG_LIMIT_M = 6

function targetZoom(state: TopDownState, target: number, instant: boolean): TopDownState {
  return { ...state, camera: instant ? { ...state.camera, pixelsPerM: target, zoomTarget: undefined }
    : { ...state.camera, zoomTarget: target } }
}

/** Presentation-only operations. SVG screen CTM converts CSS pixels first. */
export function zoomWorldCamera(state: TopDownState, deltaPixels: number, instant = false): TopDownState {
  if (!Number.isFinite(deltaPixels) || deltaPixels === 0) return state
  const requested = (state.camera.zoomTarget ?? state.camera.pixelsPerM) * Math.exp(-Math.max(-1000, Math.min(1000, deltaPixels)) * .0015)
  return targetZoom(state, Math.max(CAMERA_MIN_SCALE, Math.min(CAMERA_MAX_SCALE, requested)), instant)
}

export function resetWorldZoom(state: TopDownState, instant = false): TopDownState {
  return targetZoom(state, state.camera.homeScale ?? 26, instant)
}

export function advanceWorldCamera(state: TopDownState, player: Anchor, instant: boolean): WorldCamera {
  let camera = state.camera
  if (camera.zoomTarget !== undefined) {
    const gap = camera.zoomTarget - camera.pixelsPerM
    const settled = instant || Math.abs(gap) <= .045
    camera = settled ? { ...camera, pixelsPerM: camera.zoomTarget, zoomTarget: undefined }
      : { ...camera, pixelsPerM: camera.pixelsPerM + gap * .5 }
  }
  if (camera.panned) return camera
  const [x, y] = relativeAnchor(player, camera.anchor, state.frames)
  const distance = Math.hypot(x, y)
  if (instant || distance < 1e-9) return { ...camera, anchor: player }
  const step = 1 - Math.min(distance * .84, FOLLOW_LAG_LIMIT_M) / distance
  const angle = camera.anchor.frame === state.frames.ship.id ? state.frames.ship.angle : 0
  const [dx, dy] = rotate2([x * step, y * step], -angle)
  const anchor = { ...camera.anchor, point: translate(camera.anchor.point, [dx, dy, 0]) }
  return { ...camera, anchor: convertAnchor(anchor, player.frame, state.frames) }
}

export function worldVibration(tick: number, impact: number | undefined, strength: Vibration): Point2 {
  if (impact === undefined || strength === 'off') return [0, 0]
  const elapsed = tick - impact
  if (elapsed < 0 || elapsed >= 20) return [0, 0]
  const amplitude = (strength === 'full' ? 5 : 2) * (1 - elapsed / 20) ** 2
  return [Math.sin(elapsed * 1.7) * amplitude, Math.sin(elapsed * 2.25) * amplitude * .65]
}

export function followWorldCamera(state: TopDownState): TopDownState {
  return state.camera.panned ? { ...state, camera: { ...state.camera, panned: false } } : state
}
export function panWorldCamera(state: TopDownState, svgDelta: Point2): TopDownState {
  if (!svgDelta.every(Number.isFinite)) return state
  const player = state.entities.find(e => e.id === 'person:player')!.anchor
  const delta = viewToWorld([-svgDelta[0] / state.camera.pixelsPerM, -svgDelta[1] / state.camera.pixelsPerM], state.frames)
  const offset = relativeAnchor(state.camera.anchor, player, state.frames)
  const requested: Point2 = [offset[0] + delta[0], offset[1] + delta[1]]
  const factor = Math.min(1, CAMERA_PAN_RADIUS_M / Math.max(1e-12, Math.hypot(...requested)))
  const local = rotate2([requested[0] * factor, requested[1] * factor], player.frame === 'ship:scout' ? -state.frames.ship.angle : 0)
  return { ...state, camera: { ...state.camera, panned: true, anchor: { ...player, point: translate(player.point, [...local, 0]) } } }
}

/** One captured pointer; all terminal DOM events use the same cancellation. */
export class CameraDrag {
  private pointer: { id: number; point: Point2 } | null = null
  get id() { return this.pointer?.id ?? null }
  begin(id: number, point: Point2) { if (this.pointer) return false; this.pointer = { id, point }; return true }
  move(id: number, point: Point2): Point2 | null {
    if (this.pointer?.id !== id) return null
    const delta: Point2 = [point[0] - this.pointer.point[0], point[1] - this.pointer.point[1]]
    this.pointer = { id, point }; return delta
  }
  cancel(id = this.id) { if (this.pointer?.id !== id) return null; const captured = this.id; this.pointer = null; return captured }
}
