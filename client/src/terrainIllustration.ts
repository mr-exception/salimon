import type { GroundSample } from './regionStream.ts'
import type { Vec3 } from './math.ts'
import { materialTileTone, TERRAIN_TILE_METRES, type PlanetaryMaterial, type PlanetaryMaterialRecipe } from './rendering/planetaryMaterials.ts'
export { terrainPatch } from './terrainChunks.ts'

export type InkPoint = readonly [number, number]
/** Flat pigment veins only: no raised silhouette or collectable decal. */
export function sedimentField(p: Vec3, seed: string): number {
  const phase = Number(BigInt(`0x${seed}`) % 65521n) / 65521 * Math.PI * 2
  return Math.sin(p[0] * .24 + p[1] * .19 - p[2] * .13 + phase)
    + .45 * Math.sin(p[0] * .51 - p[1] * .11 + p[2] * .39 + phase)
}
const mix = (a: Vec3, b: Vec3, t: number): Vec3 => [
  a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t,
]

export function sandFraction({ basin, impact }: GroundSample['weights']) {
  return basin * (.5 + .5 * impact)
}

/** Material recipes use body-fixed metres, independent of chunk and chart IDs.
 * LOD attenuates albedo detail while the physical blend and grade stay intact. */
export function terrainPigment(sample: Pick<GroundSample, 'weights' | 'grade'>, [x, y, z]: Vec3, recipe: PlanetaryMaterialRecipe, step = 2): Vec3 {
  const { weights } = sample
  const u = (x + .37 * y + .13 * z) / (16 * TERRAIN_TILE_METRES)
  const v = (.11 * x + .67 * y - z) / (16 * TERRAIN_TILE_METRES)
  const detail = 1 / (1 + (step / 4) ** 2)
  const color = (family: PlanetaryMaterial): Vec3 => {
    const { variant, quarterTurns, color } = recipe.materials[family]
    if (detail < .001) return color
    const [a, b] = [[u, v], [-v, u], [-u, -v], [v, -u]][quarterTurns]!
    const tone = materialTileTone(family, variant, a!, b!) * detail
    return [color[0] + tone, color[1] + tone, color[2] + tone]
  }
  const sediment = mix(color('dust'), color('sand'), sandFraction(weights))
  const rock = mix(sediment, color('rock'), weights.highland)
  const fractured = mix(rock, color('basalt'), weights.fracture * .75)
  const [r, g, b] = mix(fractured, color('ice'), weights.ice)
  const shade = Math.min(24, sample.grade * 24)
  const channel = (value: number) => Math.round((value - shade) * 1024) / 1024
  return [channel(r), channel(g), channel(b)]
}
/** Marching triangles avoid ambiguous saddles. Absolute physical contour
 * levels survive patch replacement and region boundaries. */
export function contourTriangle(points: readonly InkPoint[], values: readonly number[], level: number): string {
  const hits: InkPoint[]=[]
  for(let i=0;i<3;i++) {
    const j=(i+1)%3, a=values[i]!,b=values[j]!
    if((a<level)===(b<level))continue
    const t=(level-a)/(b-a),p=points[i]!,q=points[j]!
    hits.push([p[0]+(q[0]-p[0])*t,p[1]+(q[1]-p[1])*t])
  }
  return hits.length===2 ? `M${hits[0]![0]},${hits[0]![1]}L${hits[1]![0]},${hits[1]![1]}` : ''
}
/** Clip a physical grade triangle into a continuous overhead rock footprint. */
export function gradeFootprint(points:readonly InkPoint[],values:readonly number[],level:number):string {
  const polygon:InkPoint[]=[]
  for(let i=0;i<3;i++) {
    const j=(i+1)%3,p=points[i]!,q=points[j]!,a=values[i]!,b=values[j]!
    if(a>=level)polygon.push(p)
    if((a<level)!==(b<level)) {
      const t=(level-a)/(b-a);polygon.push([p[0]+(q[0]-p[0])*t,p[1]+(q[1]-p[1])*t])
    }
  }
  return polygon.length>=3 ? `M${polygon.map(p=>p.join(',')).join('L')}Z` : ''
}
