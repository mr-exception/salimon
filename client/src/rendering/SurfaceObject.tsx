import type { Entity2D } from '../topDownRuntime.ts'
import type { SurfaceObjectArt } from './surfaceObjects.ts'

const stone = [
  'M-1 -.24 -.68 -.81 .37 -.94 .88 -.56 1 .19 .47 .79 -.55 .72 -.91 .39Z',
  'M-.98 -.46 -.26 -.83 .59 -.7 .98 -.12 .78 .56 .24 .87 -.71 .66Z',
  'M-.99 .03 -.78 -.63 .16 -.91 .69 -.7 .98 -.14 .72 .61 -.06 .84 -.79 .57Z',
]
const facets = [
  'M-1 -.24 -.68 -.81 .37 -.94 .25 -.26 -.32 .1Z',
  'M-.98 -.46 -.26 -.83 .59 -.7 .31 -.15 -.4 .08Z',
  'M-.99 .03 -.78 -.63 .16 -.91 .69 -.7 .24 -.21 -.41 .12Z',
]
const sites = [[-.52,.17,.27],[.03,-.39,.32],[.47,.09,.25],[-.12,.45,.22],[.02,.02,.34]] as const

/** Original procedural SVG sources in local footprint metres. */
export function SurfaceObject({ entity, art }: { entity: Entity2D; art: SurfaceObjectArt }) {
  const { family, variant, stage } = art
  if (family === 'stones') return <g transform={`rotate(${variant * 37})`}>
    <path d="M-.52 .02 -.38 -.27 -.05 -.32 .18 -.11 .07 .19 -.33 .24ZM.21 .19 .39 .02 .55 .17 .48 .38 .28 .41Z" fill="#797165" />
    <path d="M-.52 .02 -.38 -.27 -.05 -.32 -.12 -.07Z M.21 .19 .39 .02 .55 .17 .36 .19Z" fill="#a59b87" />
  </g>
  const hw = entity.footprint?.halfWidth ?? .78
  const hh = entity.footprint?.halfHeight ?? .68
  if (family === 'mat') return <g transform={`scale(${hw} ${hh}) rotate(${variant * 120})`}>
    <path d="M-.86 .16Q-.72 -.26 -.35 -.19Q-.02 -.49 .28 -.31Q.39 -.13 .83 -.15Q.92 .16 .52 .28Q.21 .2 -.1 .4Q-.62 .43 -.86 .16Z"
      fill="#85746c" />
    <path d="M-.65 .12Q-.47 .01 -.26 .11M-.18 .13Q.02 -.03 .28 .02M.31 .14Q.52 .06 .63 .1"
      fill="none" stroke="#baa49a" strokeWidth=".08" strokeLinecap="round" />
  </g>
  if (family === 'colony') {
    const plates = stage === 'remnant' ? 2 : stage === 'worked' ? 3 : 5
    return <g transform={`scale(${hw} ${hh}) rotate(${variant * 120})`}>
      <path d="M-.88 .28Q-.95 -.4 -.43 -.43Q-.03 -1 .39 -.65Q.93 -.46 .87 .19Q.66 .67 .12 .66Q-.5 .81 -.88 .28Z"
        fill={stage === 'remnant' ? '#5e5550' : '#625052'} />
      {sites.slice(0, plates).map(([x,y,r], i) => <g key={i} transform={`translate(${x} ${y}) rotate(${i * 34}) scale(${r})`}>
        <path d="M-1 .08Q-.88 -.86 -.16 -.92Q.61 -.9 .94 -.23Q.99 .4 .31 .75Q-.5 .8 -1 .08Z"
          fill={stage === 'remnant' ? '#937d74' : '#bb9890'} />
        <path d="M-.64 .18Q-.57 -.44 -.12 -.58Q.37 -.64 .69 -.25M-.42 .37Q-.32 -.08 .22 -.26"
          fill="none" stroke="#684c52" strokeWidth=".15" />
        {stage !== 'remnant' && <path d="M-.65 -.24Q-.41 -.75 .29 -.6" fill="none" stroke="#e3c0a6" strokeWidth=".14" />}
      </g>)}
    </g>
  }
  const mineral = family === 'mineral'
  return <g transform={`scale(${hw} ${hh})`} strokeLinejoin="round">
    <path d={stone[variant]} fill={mineral ? '#77655c' : '#746f65'} stroke="#514c47" strokeWidth=".055" />
    <path d={facets[variant]} fill={stage === 'remnant' ? '#c2a488' : mineral ? '#a78b76' : '#9d9585'} />
    <path d="M-.74 .4 -.32 .1 .25 -.26 .76 -.47M-.55 .55 -.11 .29 .31 .39 .7 .16" fill="none" stroke="#615850" strokeWidth=".047" />
    {mineral && <g fill="none" strokeLinecap="round">
      <path d="M-.77 -.26 -.45 -.18 -.08 -.39 .24 -.32 .65 -.55 M-.55 .39 -.25 .31 .13 .05 .43 .08 .81 -.05"
        stroke="#413832" strokeWidth=".16" />
      {stage !== 'remnant' && <path d="M-.77 -.26 -.45 -.18 -.08 -.39 .24 -.32 .65 -.55" stroke="#edbc76" strokeWidth=".085" />}
      {stage === 'intact' && <path d="M-.55 .39 -.25 .31 .13 .05 .43 .08 .81 -.05" stroke="#d39259" strokeWidth=".095" />}
      {stage === 'remnant' && <path d="M-.39 .39 -.19 .49 .23 .46" stroke="#dfbf9c" strokeWidth=".09" />}
    </g>}
  </g>
}
