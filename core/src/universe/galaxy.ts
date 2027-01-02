/** Mass of the Milky Way as P. J. McMillan (2017), MNRAS 465, 76 fits it, in solar masses and kiloparsecs. It is a published model and no measurement of single places. */
export const galaxyModel = {
  id: 'mcmillan-2017', sunKpc: 8.2,
  /** Surface density at the centre, scale length and scale height. */
  thinDisc: [8.96e8, 2.5, 0.3], thickDisc: [1.83e8, 3.02, 0.9],
  /** Surface density, scale length, radius of the hole in the middle, and scale height. */
  atomicGas: [5.31e7, 7, 4, 0.085], molecularGas: [2.18e9, 1.5, 12, 0.045],
  /** Central density, core, cut, slope and flattening. */
  bulge: [9.84e10, 0.075, 2.1, 1.8, 0.5],
  /** Density and radius of the dark halo (NFW). */
  halo: [8.54e6, 19.6],
} as const

const disc = ([surface, length, height]: readonly [number, number, number], radius: number, z: number) => surface / (2 * height) * Math.exp(-radius / length - Math.abs(z) / height)
/** Density of stars in solar masses per cubic kiloparsec. */
export const stellarDensity = {
  thin: (radius: number, z: number) => disc(galaxyModel.thinDisc, radius, z),
  thick: (radius: number, z: number) => disc(galaxyModel.thickDisc, radius, z),
  bulge(radius: number, z: number) {
    const [density, core, cut, slope, flat] = galaxyModel.bulge, at = Math.hypot(radius, z / flat)
    return density * (1 + at / core) ** -slope * Math.exp(-((at / cut) ** 2))
  },
}
export type Population = keyof typeof stellarDensity
