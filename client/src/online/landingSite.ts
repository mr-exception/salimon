import publication from '../../../core/src/world/publications/starter-zone-s000007-environment-v1.json' with { type: 'json' }
import type { LandingSite, SiteRefusal } from '../../../core/src/gameplay-network/protocol.ts'
import { openEnvironment } from '../../../core/src/world/environment.ts'
import { LANDING_SITE } from '../../../core/src/world/landing-pad.ts'
import { normal, type Vec3 } from '../math.ts'
import { homePlanet } from './world.ts'

/** Degrees on the planet. The starting zone lies at 0, 0 on the equator, and the ground's Z axis runs through the poles. */
export interface Coordinates { readonly latitude: number; readonly longitude: number }

/** What a pilot has chosen: the site that the Scout left, its home site, or the typed coordinates of any place. */
export interface SiteChoice {
  readonly kind: 'left' | 'home' | 'place'
  readonly latitude: string
  readonly longitude: string
}
export const noChoice: SiteChoice = { kind: 'left', latitude: '', longitude: '' }

const radians = Math.PI / 180
/** About five metres on the ground. */
const places = 4
const { climateAt } = openEnvironment(publication, homePlanet.radiusM)

const degrees = (text: string, limit: number) => {
  const value = /^[-−]?\d{1,3}([.,]\d{1,9})?$/.test(text.trim()) ? Number(text.trim().replace('−', '-').replace(',', '.')) : NaN
  return Math.abs(value) <= limit ? value : undefined
}
export function coordinatesOf({ latitude, longitude }: Pick<SiteChoice, 'latitude' | 'longitude'>): Coordinates | undefined {
  const north = degrees(latitude, 90), east = degrees(longitude, 180)
  return north === undefined || east === undefined ? undefined : { latitude: north, longitude: east }
}

export function directionAt({ latitude, longitude }: Coordinates): Vec3 {
  const north = latitude * radians, east = longitude * radians
  // Nine digits are finer than the ground needs and keep a message short.
  return [Math.cos(north) * Math.sin(east), Math.cos(north) * Math.cos(east), Math.sin(north)].map(value => Number(value.toFixed(9))) as unknown as Vec3
}

/** The choice of a place that the pilot pointed at. */
export function choiceAt(direction: Vec3): SiteChoice {
  const [x, y, z] = normal(direction), text = (angle: number) => String(Number((angle / radians).toFixed(places)))
  return { kind: 'place', latitude: text(Math.asin(z)), longitude: text(Math.atan2(x, y)) }
}

/** What a landing request says about the site. Nothing means the site that the Scout left. */
export function siteOf(choice: SiteChoice): LandingSite | undefined {
  if (choice.kind !== 'place') return choice.kind === 'home' ? 'home' : undefined
  const coordinates = coordinatesOf(choice)
  return coordinates && directionAt(coordinates)
}

/** Published conditions at a place, before anyone goes there. */
export const climateThere = (direction: Vec3) => climateAt(direction)

/** Along the ground, from the centre of the starting zone. */
export const fromStartM = ([x, y, z]: Vec3) => Math.atan2(Math.hypot(x, z), y) * homePlanet.radiusM

const elsewhere = 'Choose a place a little further away.'
export const siteRefusals: Readonly<Record<SiteRefusal, string>> = {
  closed: `Nobody can land within ${LANDING_SITE.closedRadiusM} m of the starting area. Choose a place further away, or your home site.`,
  ship: `Another ship is there or on its way there. ${elsewhere}`,
  wreck: `A wreck lies there. ${elsewhere}`,
  occupied: `Someone or something is in the way there. Try again later, or choose another place.`,
  slope: `The ground there is too steep. ${elsewhere}`,
  rough: `The ground there is too uneven. ${elsewhere}`,
  seam: `The Scout cannot land on this exact spot. ${elsewhere}`,
}
