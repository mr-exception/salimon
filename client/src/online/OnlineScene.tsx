import { memo, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { FieldMarkCue, MarkerFlag } from '../FieldGlyphs.tsx'
import { SCOUT_LOCKER, type Point2 } from '../../../core/src/movement/scout-geometry.ts'
import { hallSolids } from '../../../core/src/movement/hall.ts'
import { into, minus } from '../../../core/src/movement/step.ts'
import { BOARDING_DOOR_HALF_DEPTH_M, BOARDING_DOOR_ID } from '../scoutDoor.ts'
import { SCOUT_ENTRY_HALF_WIDTH_M, scoutEntities } from '../scoutLayout.ts'
import { CAMERA_MAX_SCALE, CAMERA_MIN_SCALE } from '../topDownCamera.ts'
import { point2 } from '../topDownFrames.ts'
import type { DrawItem, Entity2D } from '../topDownRuntime.ts'
import { scoutWallRequests, spriteRequest, usePresentationVisibility, useWorldSprites, WorldSprite } from '../topDownSprites.tsx'
import { artworkText } from '../ui/interfaceText.ts'
import type { WorldQuality } from '../rendering/graphicsPreferences.ts'
import { isScoutModule, scoutArtObstructs, scoutWallJoins } from '../rendering/scoutArt.ts'
import { characterArt, ScoutCharacter } from '../rendering/ScoutCharacter.tsx'
import { scoutFixture, ScoutFixtureSignal } from '../rendering/ScoutFixtures.tsx'
import { ScoutModule, ScoutWall } from '../rendering/ScoutModules.tsx'
import { surfaceObjectArt } from '../rendering/surfaceObjects.ts'
import { ScatterStone } from '../rendering/SurfaceScatter.tsx'
import { ExteriorShadows, InteriorContactShadow, ScoutLighting } from '../rendering/WorldLighting.tsx'
import { groundStones, stoneCells } from './groundArt.ts'
import type { Notebook } from './notebook.ts'
import { firstBodyId } from './worlds.ts'
import type { Station } from '../../../core/src/world/station.ts'
import type { OnlineFrame, ShownCharacter, ShownWalk } from './session.ts'
import { dockedPorts, GROUND, spotOf, type OnlineObject, type OnlineScout, type Spot } from './world.ts'

type SpriteRequest = Parameters<typeof useWorldSprites>[0][number]
type Artwork = ReturnType<typeof useWorldSprites>

const entity = (id: string, appearance: Entity2D['appearance'], layer: Entity2D['layer'], extra: Partial<Entity2D> = {}): Entity2D =>
  ({ id, anchor: { frame: 'ship:scout', point: point2(0, 0) }, layer, appearance, ...extra })
/** Everything inside a group is drawn in metres, so items keep their own origin. */
const placed = (entity: Entity2D, positionM: Point2 = [0, 0]): DrawItem => ({ entity, positionM, angle: 0 })
const local = ({ anchor: { point: { offsetM: [x, y] } } }: Entity2D): Point2 => [x, y]

const hull = entity('ship:scout', 'hull', 'hull')
const deck = entity('scout:floor', 'floor', 'interior')
const layout = scoutEntities()
const fixtures = layout.filter(({ id }) => id !== BOARDING_DOOR_ID)
const wallJoins = scoutWallJoins(fixtures)
const openDoor = layout.find(({ id }) => id === BOARDING_DOOR_ID)!
const closedDoor: Entity2D = { ...openDoor, appearance: 'door',
  footprint: { halfWidth: SCOUT_ENTRY_HALF_WIDTH_M, halfHeight: BOARDING_DOOR_HALF_DEPTH_M } }
const scoutRequests = fixtures.flatMap((fixture): SpriteRequest[] => {
  const joins = wallJoins.get(fixture.id)
  return joins ? [...scoutWallRequests(fixture, joins)] : [spriteRequest(fixture, false, 1)]
})

/** The utility locker as a plan that one can walk over, and built. */
const locker = (appearance: Entity2D['appearance']) => {
  const drawn: Entity2D = { ...entity(SCOUT_LOCKER.id, appearance, 'props'), anchor: { frame: 'ship:scout', point: point2(SCOUT_LOCKER.x, SCOUT_LOCKER.y) },
    footprint: { halfWidth: SCOUT_LOCKER.halfWidth, halfHeight: SCOUT_LOCKER.halfHeight } }
  return { drawn, request: spriteRequest(drawn, false, 1) }
}
const lockers = { planned: locker('crate'), built: locker('locker') }
const lockerRequests = [lockers.planned.request, lockers.built.request]

/** Core publishes a dropped container without a size. */
const lootFootprint = { halfWidth: .34, halfHeight: .28 }
function objectEntity({ id, deposit }: OnlineObject): Entity2D {
  if (!deposit) return entity(id, 'crate', 'props', { footprint: lootFootprint })
  return deposit.itemId === 'biomass'
    ? entity(id, 'flora', 'terrain', { source: { siteId: GROUND, kind: 'biological', archetype: 'plate-colony' } })
    : entity(id, 'mineral', 'terrain', { source: { siteId: GROUND, kind: 'mineral', archetype: 'banded-outcrop' } })
}

const at = ([x, y]: Point2) => `translate(${x} ${y})`
const hullAt = ({ at: origin, turned }: OnlineScout) => at(origin) + (turned ? ` rotate(${turned * 90})` : '')

/** The deck of the station. An opening without a Scout behind it is shut. */
const StationHall = memo(function StationHall({ station, docked }: { station: Station; docked: string }) {
  const { hall: { halfM, wallM } } = station, outM = halfM + wallM
  return <g className="online-station" data-station={station.id} data-docked={docked}>
    <title>Hall of the station</title>
    <rect className="online-station-floor" x={-outM} y={-outM} width={2 * outM} height={2 * outM} />
    <path className="online-station-seams" d={[-4, -2, 0, 2, 4].map(at => `M${at} ${-halfM}V${halfM}M${-halfM} ${at}H${halfM}`).join('')} />
    {hallSolids(station, docked.split(' ')).map(({ id, x, y, halfWidth, halfHeight }) =>
      <rect key={id} className={id.endsWith(':shut') ? 'online-station-shut' : 'online-station-wall'}
        x={x - halfWidth} y={y - halfHeight} width={2 * halfWidth} height={2 * halfHeight} />)}
  </g>
})

const ScoutFloor = memo(function ScoutFloor({ closed }: { closed: boolean }) {
  return <>
    <ScoutModule entity={hull} />
    <ScoutModule entity={deck} />
    <g data-door-state={closed ? 'closed' : 'open'} transform={at(local(openDoor))}>
      <ScoutModule entity={closed ? closedDoor : openDoor} />
    </g>
  </>
})

const ScoutFittings = memo(function ScoutFittings({ artwork, faded, occupied, powered, lighting }: {
  artwork: Artwork; faded: string; occupied: boolean; powered: boolean; lighting: WorldQuality['lighting']
}) {
  const hidden = new Set(faded.split(' '))
  return <>
    {fixtures.map(fixture => {
      const joins = wallJoins.get(fixture.id)
      const [base, cap] = joins ? scoutWallRequests(fixture, joins).map(request =>
        <WorldSprite key={request.wall.part} request={request} outcome={artwork.get(request)} />) : []
      const sprite = spriteRequest(fixture, false, 1)
      const kind = scoutFixture(fixture)
      const fade = hidden.has(fixture.id)
      return <g key={fixture.id} transform={at(local(fixture))}>
        <InteriorContactShadow item={placed(fixture)} />
        {joins ? <ScoutWall entity={fixture} joins={joins} fade={fade} base={base} cap={cap} />
          : isScoutModule(fixture) ? <ScoutModule entity={fixture} />
          : <g className="scout-obstruction" data-scout-faded={String(fade)}>
              <WorldSprite request={sprite} outcome={artwork.get(sprite)} />
              {kind?.kind === 'seat' && <ScoutFixtureSignal entity={fixture} fixture={kind} rawAccess={false} equipmentAccess={false}
                stocked={false} gearStocked={false} occupied={occupied} powered={powered} />}
            </g>}
      </g>
    })}
    <ScoutLighting deck={placed(deck)} items={[]} scale={1} lighting={lighting} powered={powered} paused={false} />
  </>
})

function characterRequest({ posture }: ShownCharacter, dynamicShadow: boolean): SpriteRequest & { character: ReturnType<typeof characterArt> } {
  return { ...spriteRequest(entity('character', 'player', 'people'), false, 1),
    character: characterArt(undefined, false, posture === 'seated' ? 'seated' : 'standing', dynamicShadow) }
}

/** The line starts at the edge of the character, not on top of it. */
const lineGapM = .5
/** The way that is left, from its end to the character. Its dashes keep their places on the ground while the character walks along it. */
function wayLine(from: Point2, points: readonly Point2[]): string {
  const line = [...points]
  let last = from, gapM = lineGapM
  while (line.length) {
    const [x, y] = minus(line[0]!, last), lengthM = Math.hypot(x, y)
    if (lengthM > gapM) {
      line.unshift([last[0] + x * gapM / lengthM, last[1] + y * gapM / lengthM])
      break
    }
    gapM -= lengthM
    last = line.shift()!
  }
  return line.length ? 'M' + line.reverse().map(point => point.map(value => value.toFixed(3)).join(' ')).join('L') : ''
}

/** Where the character walks: Core's way with its end, and the chosen spot while that is only a wish or lies inside something solid. */
function WalkCue({ walk: { requested, way }, own, scale }: { walk: ShownWalk; own: Spot; scale: number }) {
  const { space } = own, end = way?.space === space ? way.points.at(-1) : undefined
  const line = end && wayLine(own.point, way!.points), dash = `${7 / scale} ${7 / scale}`
  return <g data-layer="walk" pointerEvents="none" fill="none">
    {end && <g data-way={way!.points.length} strokeLinecap="round" strokeLinejoin="round">
      <path d={line} stroke="#162227" strokeWidth={5 / scale} strokeDasharray={dash} />
      <path d={line} stroke="var(--ui-active)" strokeWidth={2 / scale} strokeDasharray={dash} />
    </g>}
    {requested.space === space && (!way || way.beside) && <g data-requested="" className="command-requested" stroke="var(--ui-text)" strokeWidth="2"
      transform={`${at(requested.point)} scale(${1 / scale})`}>
      <title>Chosen spot</title>
      <path stroke="#162227" strokeWidth="5" d="M-5-5L5 5M5-5L-5 5" />
      <path d="M-5-5L5 5M5-5L-5 5" />
    </g>}
    {end && <g className="command-destination" data-destination="" stroke="var(--ui-active)" strokeWidth="2" transform={`${at(end)} scale(${1 / scale})`}>
      <title>Walking destination</title>
      <path stroke="#162227" strokeWidth="5" d="M0-10L10 0L0 10L-10 0Z" />
      <path d="M0-10L10 0L0 10L-10 0Z" />
    </g>}
  </g>
}

/** The shared world around the player's character. Core owns everything shown here. */
export function OnlineScene({ frame: { view, characters, own }, quality, reducedMotion, nowMs, walk, notebook, onPoint }: {
  frame: OnlineFrame; notebook: Notebook; quality: WorldQuality; reducedMotion: boolean; nowMs: number
  walk: ShownWalk | undefined; onPoint(spot: Spot, screen: { readonly x: number; readonly y: number }): void
}) {
  const notes = useSyncExternalStore(notebook.subscribe, notebook.state)
  const viewport = useRef<SVGSVGElement>(null)
  const world = useRef<SVGGElement>(null)
  const [size, setSize] = useState({ width: 1200, height: 640 })
  const [scale, setScale] = useState(26)
  useEffect(() => {
    const svg = viewport.current!
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry!.contentRect
      if (width > 0 && height > 0) setSize({ width, height })
    })
    observer.observe(svg)
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey) return
      event.preventDefault()
      const pixels = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? svg.clientHeight : 1)
      setScale(value => Math.max(CAMERA_MIN_SCALE, Math.min(CAMERA_MAX_SCALE, value * Math.exp(-Math.max(-1000, Math.min(1000, pixels)) * .0015))))
    }
    svg.addEventListener('wheel', wheel, { passive: false })
    return () => { observer.disconnect(); svg.removeEventListener('wheel', wheel) }
  }, [])

  const width = Math.max(1200, 640 * size.width / size.height)
  const height = Math.max(640, 1200 * size.height / size.width)
  const { space, point: camera } = own.spot
  const grounded = space === GROUND, { ground, station } = view.world, onStation = space === station?.id
  const near = ([x, y]: Point2, marginM: number) =>
    Math.abs(x - camera[0]) < width / scale / 2 + marginM && Math.abs(y - camera[1]) < height / scale / 2 + marginM
  const cells = grounded ? stoneCells(camera, width / scale / 2, height / scale / 2) : undefined
  const stones = useMemo(() => cells ? groundStones(view.world, view.chart, cells) : [], [view.world, view.chart, cells?.join()])
  const scouts = [...view.scouts.values()].filter(scout => scout.space === space && near(scout.at, 8))
  const objects = [...view.objects.values()].flatMap(object => {
    if (object.marker) return []
    const spot = spotOf(object.place, view)
    if (spot?.space !== space || !near(spot.point, 3)) return []
    const drawn = objectEntity(object)
    const request: SpriteRequest = { ...spriteRequest(drawn, false, 1),
      surface: surfaceObjectArt(drawn, object.deposit?.remaining) }
    return [{ item: placed(drawn, spot.point), request, deposit: object.deposit }]
  })
  const markers = grounded ? [...view.objects.values()].filter(({ marker, place }) => marker && near(place.point, 2)) : []
  const marks = grounded ? notes.marks.flatMap(({ id, name, position, bodyId = firstBodyId }) => {
    // The same place on another planet was never marked.
    const point = bodyId === view.world.bodyId && ground.pointOn(view.chart, position)
    return point && near(point, 2) ? [{ id, name, point }] : []
  }) : []
  const people = characters.filter(({ spot }) => spot.space === space && near(spot.point, 2))

  const visible = usePresentationVisibility()
  const dynamicShadow = quality.shadows === 'dynamic'
  const artwork = useWorldSprites(visible ? [...scoutRequests, ...lockerRequests, ...objects.map(({ request }) => request),
    ...people.map(person => characterRequest(person, dynamicShadow))] : [])
  // The hook answers with a new object every time, but its images change only with its counts.
  const steadyArtwork = useMemo(() => artwork, [artwork.ready, artwork.error, artwork.stats.count, artwork.stats.decodedBytes])

  const fadedIn = (scout: OnlineScout) => {
    const relative = into(scout, camera)
    if (Math.abs(relative[0]) > 4 || Math.abs(relative[1]) > 9) return ''
    return fixtures.filter(fixture => scoutArtObstructs(fixture, minus(relative, local(fixture)))).map(({ id }) => id).join(' ')
  }
  const occupied = ({ id }: OnlineScout) => [...view.characters.values()].some(({ place, posture }) => posture === 'seated' && place.shipId === id)
  /** The chair and the pod of a turned Scout are turned with it. */
  const turnOf = ({ id }: ShownCharacter) => 90 * (view.scouts.get(view.characters.get(id)?.place.shipId ?? '')?.turned ?? 0)
  const drawPeople = (list: readonly ShownCharacter[]) => list.map(person => {
    const request = characterRequest(person, dynamicShadow)
    const stride = person.walking && !reducedMotion ? .13 * Math.sin(nowMs * Math.PI / 200) : 0
    return <g key={person.id} data-character={person.id} data-own={person.own || undefined} data-posture={person.posture}
      data-position={person.spot.point.map(value => value.toFixed(3)).join(',')}
      transform={`${at(person.spot.point)} rotate(${person.facing * 180 / Math.PI + (person.posture === 'standing' ? 0 : turnOf(person))})`}>
      {stride !== 0 ? <ScoutCharacter art={request.character} stride={stride} />
        : <WorldSprite request={request} outcome={artwork.get(request)} pending={<ScoutCharacter art={request.character} />} />}
    </g>
  })
  // A person in the chair or in a pod is above the furniture that holds them.
  const standing = people.filter(({ posture }) => posture === 'standing')
  const resting = people.filter(({ posture }) => posture !== 'standing')

  return <>
    {!artwork.ready && !artwork.error && <p className="world-art-error" role="status">{artworkText.loading}</p>}
    {artwork.error && <div className="world-art-error" role="alert">
      <p>{artworkText.unavailable}</p><button onClick={artwork.retry}>{artworkText.retry}</button>
    </div>}
    <svg ref={viewport} className="top-down-scene" tabIndex={0} role="img" data-tick={view.tick} data-space={space}
      data-render-ready={String(artwork.ready)} viewBox={`${-width / 2} ${-height / 2} ${width} ${height}`}
      shapeRendering="geometricPrecision" textRendering="geometricPrecision"
      aria-label={grounded ? view.chart.id ? 'Overhead view of the ground' : 'Overhead view of the shared landing zone'  : onStation ? 'Overhead interior of the station' : scouts.length > 1 ? scouts.some(({ wreck }) => wreck) ? 'Overhead interior of a Scout docked with a wreck' : 'Overhead interior of two docked Scouts' : 'Overhead Scout interior in flight'}
      onContextMenu={event => {
        event.preventDefault()
        const matrix = world.current?.getScreenCTM()
        if (!matrix) return
        const { x, y } = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse())
        event.currentTarget.focus({ preventScroll: true })
        onPoint({ space, point: [x, y] }, { x: event.clientX, y: event.clientY })
      }}>
      <g ref={world} transform={`scale(${scale}) ${at([-camera[0], -camera[1]])}`}>
        {grounded && <g data-layer="terrain">
          <g pointerEvents="none" aria-hidden="true">
            {stones.map(({ id, x, y, sizeM, angle, dark }) =>
              <g key={id} transform={`${at([x, y])} rotate(${angle}) scale(${sizeM})`}><ScatterStone dark={dark} /></g>)}
          </g>
          <ExteriorShadows items={[...scouts.map(({ id, at }) => placed({ ...hull, id }, at)), ...objects.flatMap(({ item, deposit }) => deposit ? [item] : [])]}
            scale={1} shadows={quality.shadows} daylight={undefined} />
        </g>}
        {onStation && <StationHall station={station!} docked={dockedPorts(view).join(' ')} />}
        {objects.map(({ item, request, deposit }) => deposit && <g key={item.entity.id} data-object={item.entity.id}
          data-remaining={deposit.remaining} transform={at(item.positionM)}><WorldSprite request={request} outcome={artwork.get(request)} /></g>)}
        {scouts.map(scout => {
          const { id, closed, locker, wreck } = scout
          return wreck ? <g key={id} className="online-wreck" data-wreck={id} transform={hullAt(scout)}>
              <title>Wreck of a Scout</title>
              <ScoutFloor closed={false} />
              <path d="M-2.4-3.1L-.9-2.2L-1.3-.6L.4.3L-.2 1.9L1.6 2.8L1.1 4.6M.4.3L2.5-.7M-1.3-.6L-2.6.4" />
            </g>
          : <g key={id} data-scout={id} data-turned={scout.turned} transform={hullAt(scout)}><ScoutFloor closed={closed} />
              {locker && <g data-locker={locker} opacity={locker === 'planned' ? .56 : undefined} transform={at(local(lockers[locker].drawn))}>
                {locker === 'built' && <InteriorContactShadow item={placed(lockers.built.drawn)} />}
                <WorldSprite request={lockers[locker].request} outcome={artwork.get(lockers[locker].request)} />
              </g>}
            </g>
        })}
        {objects.map(({ item, request, deposit }) => !deposit && <g key={item.entity.id} data-object={item.entity.id}
          transform={at(item.positionM)}><WorldSprite request={request} outcome={artwork.get(request)} /></g>)}
        <g data-layer="field" pointerEvents="none">
          {markers.map(({ id, place }) => <g key={id} data-field-marker={id} transform={`${at(place.point)} scale(${1 / scale})`}>
            <title>{notes.markers.find(marker => marker.id === id)?.name ?? 'Field marker'}</title><MarkerFlag />
          </g>)}
          {marks.map(({ id, name, point }) => <g key={id} data-field-mark={id} transform={`${at(point)} scale(${1 / scale})`}>
            <title>{name}</title><FieldMarkCue />
          </g>)}
        </g>
        {drawPeople(standing)}
        {scouts.map(scout => <g key={scout.id} className={scout.wreck && 'online-wreck'} transform={hullAt(scout)}>
          <ScoutFittings artwork={steadyArtwork} faded={fadedIn(scout)} occupied={occupied(scout)} powered={!scout.wreck} lighting={quality.lighting} />
        </g>)}
        {drawPeople(resting)}
        {walk && <WalkCue walk={walk} own={own.spot} scale={scale} />}
      </g>
    </svg>
  </>
}
