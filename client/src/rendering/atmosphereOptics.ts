/** A single-scattering reference from published optical inputs. A missing
 * column is unknown and a zero column is vacuum. Neither paints a veil. */
export function scatteredLight(columnDepth: number | undefined, scatteringCosine: number, detail: number) {
  if (columnDepth === undefined || !Number.isFinite(columnDepth) || columnDepth <= 0
    || !Number.isFinite(scatteringCosine) || !Number.isFinite(detail) || detail <= 0) return undefined
  const cosine = Math.max(-1, Math.min(1, scatteringCosine))
  const phase = (1 + cosine * cosine) / 2
  const [red, green, blue] = [650, 550, 450].map(wavelength =>
    -Math.expm1(-columnDepth * (550 / wavelength) ** 4) * phase)
  const color = [red!, green!, blue!].map(channel => Math.round(channel / blue! * 255))
  return { fill: `rgb(${color.join(',')})`, opacity: blue! * Math.min(1, detail) }
}
