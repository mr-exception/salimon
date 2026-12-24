import { useMemo } from 'react'
import { ORIGIN, relativeM } from '../coordinates.ts'
import { nearbySurfaceRegions, localToSurface, surfaceRegion, surfaceToLocal } from '../surfaceCoordinates.ts'
import { inPlanet, point2, relativeAnchor, worldToView } from '../topDownFrames.ts'
import type { TopDownState } from '../topDownRuntime.ts'
import { planetaryMaterialRecipe } from './planetaryMaterials.ts'
import { surfaceScatter } from './surfaceScatter.ts'

export function SurfaceScatter({ state, width, height, detail }: {
  state: TopDownState; width: number; height: number; detail: number
}) {
  const { frames, camera, scoutLocation } = state
  const reference = scoutLocation.surface.definition!
  const chart = frames.surface?.chart ?? surfaceRegion(scoutLocation.surface, reference)
  const [x, y] = relativeM(inPlanet(camera.anchor, frames), ORIGIN)
  const centre = surfaceRegion(localToSurface(chart, [x, y]), reference)
  // Cache only the neighbouring physical cells. The viewport culls their
  // presentation independently and never receives collision or source IDs.
  const stones = useMemo(() => {
    const seed = planetaryMaterialRecipe(reference).visual.seed
    return nearbySurfaceRegions(centre).flatMap(region => surfaceScatter(region, seed))
  }, [reference.digest, centre.id])
  return <g data-terrain-scatter="" pointerEvents="none" aria-hidden="true">
    {stones.filter(stone => stone.lod < detail).map(stone => {
      const [localX, localY] = surfaceToLocal(stone.location, chart)
      const [dx, dy] = worldToView(relativeAnchor({
        frame: 'planet:fixture', point: point2(localX, localY), chart: frames.surface?.chart,
      }, camera.anchor, frames), frames)
      const scale = camera.pixelsPerM
      const px = dx * scale, py = dy * scale, radius = stone.sizeM * scale
      if (Math.abs(px) > width / 2 + radius || Math.abs(py) > height / 2 + radius) return null
      return <g key={stone.id} data-decorative-stone={stone.id}
        transform={`translate(${px} ${py}) rotate(${stone.angle}) scale(${radius})`}>
        <ScatterStone dark={stone.dark} />
      </g>
    })}
  </g>
}

export function ScatterStone({ dark }: { dark: boolean }) {
  return <>
    <path d="M-1 .16 -.54 -.61 .3 -.78 .92 -.12 .62 .48 -.38 .64Z"
      fill={dark ? '#5d5c56' : '#716a5e'} opacity=".7" />
    <path d="M-1 .16 -.54 -.61 .3 -.78 .02 -.19Z" fill="#b0a592" opacity=".76" />
  </>
}
