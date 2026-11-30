import { useState } from 'react'
import { scatteredLight } from '../src/rendering/atmosphereOptics.ts'

export function AtmosphereFixture() {
  const [column, setColumn] = useState('vacuum')
  const [detail, setDetail] = useState('full')
  const opticalDepth = column === 'air' ? .28 : column === 'vacuum' ? 0 : undefined
  const scattering = scatteredLight(opticalDepth, .48, detail === 'full' ? 1 : 0)
  return <section aria-label="Non-shipping atmospheric optics fixture" style={{ background: '#233437', padding: 8 }}>
    <label>Fixture optical column <select value={column} onChange={event => setColumn(event.currentTarget.value)}>
      <option value="vacuum">Vacuum</option>
      <option value="unknown">Unknown</option>
      <option value="air">Atmosphere</option>
    </select></label>
    <label>Fixture optical detail <select value={detail} onChange={event => setDetail(event.currentTarget.value)}>
      <option value="full">Full</option><option value="off">Off</option>
    </select></label>
    <svg role="img" aria-label="Atmospheric scattering reference" viewBox="0 0 320 140" width="320" height="140">
      <rect width="320" height="140" fill="#151d28" />
      <path d="M0 96Q132 82 320 98V140H0Z" fill="#918477" />
      <circle cx="214" cy="36" r="10" fill="#ecd8a9" />
      {scattering && <rect width="320" height="140" data-atmospheric-scattering="" {...scattering} />}
    </svg>
  </section>
}
