/** Ship-local metres shared by the browser scene and the regional owner. +y points aft. */
export type Point2 = readonly [number, number]

export interface ScoutFixture {
  readonly id: string
  readonly x: number
  readonly y: number
  readonly halfWidth: number
  readonly halfHeight: number
  /** Present on fixtures a character can use. */
  readonly reachM?: number
}

export const SCOUT_POINTS = {
  cockpit: [0, -5],
  chair: [0, -3.95],
  bench: [2.2, -.1],
  core: [1.9, 1.8],
  fabricator: [-1.85, 3.9],
  storage: [1.85, 4.25],
  entry: [0, 5.5],
} as const satisfies Readonly<Record<string, Point2>>

/** An assigned pod replaces the bed. Its occupant steps out to the first clear spot on the cabin side. */
export const SCOUT_POD_BERTH: Point2 = [-2.2, .5]
export const SCOUT_POD_EXITS: readonly Point2[] = [[-1.2, .5], [-1.2, 1.5], [-1.2, -.5]]
/** Where a pilot stands after leaving the chair. */
export const SCOUT_CHAIR_EXIT: Point2 = [0, -3.1]
/** Shared Scouts offer spots to either side when someone blocks the usual one. */
export const SCOUT_CHAIR_EXITS: readonly Point2[] = [SCOUT_CHAIR_EXIT, [-.95, -3.45], [.95, -3.45]]
export const SCOUT_ENTRY_ID = 'scout:entry'
// Keep the center-operated door local to the threshold so it does not steal
// the existing nearby Resource Container action in the cargo bay.
export const SCOUT_ENTRY_REACH_M = 1.3
export const SCOUT_ENTRY_HALF_WIDTH_M = 1.5
export const SCOUT_ENTRY_HALF_DEPTH_M = .15
/** The outside of the aft opening, which is the docking port. Two docked Scouts touch here. */
export const SCOUT_PORT_M = SCOUT_POINTS.entry[1] + SCOUT_ENTRY_HALF_DEPTH_M

const fixture = (id: string, [x, y]: Point2, halfWidth: number, halfHeight: number, reachM?: number): ScoutFixture =>
  ({ id, x, y, halfWidth, halfHeight, ...(reachM !== undefined && { reachM }) })

/** The aft door's footprint while it is closed. */
export const SCOUT_ENTRY_DOOR = fixture(SCOUT_ENTRY_ID, SCOUT_POINTS.entry, SCOUT_ENTRY_HALF_WIDTH_M, SCOUT_ENTRY_HALF_DEPTH_M)

/** The marked cabin mount of the utility locker. The locker is only solid once it is built. */
export const SCOUT_LOCKER = { ...fixture('scout:utility-locker', [-2.18, -1.51], .29, .31), reachM: 1.8 } as const

/** Solid interior fixtures and hull walls. The aft door adds its own footprint while closed. */
export const SCOUT_FIXTURES: readonly ScoutFixture[] = [
  fixture('scout:desk', SCOUT_POINTS.cockpit, 1.5, .5, 1.9),
  fixture('scout:chair', SCOUT_POINTS.chair, .35, .35, 1),
  fixture('scout:bed', SCOUT_POD_BERTH, .45, 1.2),
  // A shallow wall-mounted bench keeps the full crate-to-cockpit passage clear.
  fixture('scout:gear-bench', SCOUT_POINTS.bench, .2, .65, 1.9),
  fixture('scout:core', SCOUT_POINTS.core, .4, .7, 1.9),
  fixture('scout:fabricator', SCOUT_POINTS.fabricator, .6, .65, 1.9),
  fixture('scout:storage', SCOUT_POINTS.storage, .55, .7, 1.9),
  fixture('fixture:crate', [0, -.6], .6, .5),
  fixture('wall:port', [-2.65, .5], .15, 5),
  fixture('wall:starboard', [2.65, .5], .15, 5),
  fixture('wall:nose-port', [-1.85, -5.3], .15, .95),
  fixture('wall:nose-starboard', [1.85, -5.3], .15, .95),
  fixture('wall:shoulder-port', [-2.2, -4.5], .45, .15),
  fixture('wall:shoulder-starboard', [2.2, -4.5], .45, .15),
  fixture('wall:cockpit-left', [-1.65, -2.3], .85, .12),
  fixture('wall:cockpit-right', [1.65, -2.3], .85, .12),
  fixture('wall:nose', [0, -6.1], 1.7, .15),
  fixture('wall:aft-port', [-2, 5.5], .5, .15),
  fixture('wall:aft-starboard', [2, 5.5], .5, .15),
  fixture('wall:partition-left', [-1.9, 2.7], .6, .12),
  fixture('wall:partition-right', [1.9, 2.7], .6, .12),
]
