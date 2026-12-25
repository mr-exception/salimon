import type { Vec3 } from './vector.ts'

/** What an unprotected body meets at one place. Radiation and toxicity are in HP/s. */
export interface Climate {
  readonly temperatureC: number
  readonly radiation: number
  readonly toxicity: number
}

/** Conditions of one body without weather. They supplement its world publication and never change it. */
export interface EnvironmentPublication {
  readonly version: number
  readonly revision: string
  readonly bodyId: string
  /** The square around the zone centre, in metres of the starting tangent chart. It includes its edge. */
  readonly safe: Climate & { readonly halfWidthM: number }
  readonly outside: { readonly equatorC: number; readonly poleC: number; readonly radiation: number; readonly toxicity: number }
}

const climate = ({ temperatureC, radiation, toxicity }: Climate): Climate => ({ temperatureC, radiation, toxicity })

/** Read the conditions at body-fixed positions. The starting zone lies on +Y, and Z runs through the poles. */
export function openEnvironment({ version, safe, outside }: EnvironmentPublication, radiusM: number) {
  if (version !== 1) throw Error('Unsupported environmental publication')
  const { equatorC, poleC, radiation, toxicity } = outside
  return {
    /** Conditions inside every Scout, whatever its door and its power do. */
    shelter: climate(safe),
    climateAt([x, y, z]: Vec3): Climate {
      if (y > 0 && Math.max(Math.abs(x), Math.abs(z)) / y * radiusM <= safe.halfWidthM) return climate(safe)
      const pole = z / Math.hypot(x, y, z)
      return { temperatureC: Math.round(equatorC + (poleC - equatorC) * pole * pole), radiation, toxicity }
    },
  }
}
export type Environment = ReturnType<typeof openEnvironment>
