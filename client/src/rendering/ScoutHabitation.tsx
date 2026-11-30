import type { Entity2D } from '../topDownRuntime.ts'

type Finish = 'cabinet' | 'fabric' | 'trim'

const scoutFinish: Record<Finish, string> = {
  cabinet: '#e5d9bc',
  fabric: '#ab6651',
  trim: '#b39161',
}

// Opaque SVG paths are the finish masks. Their paint is independent of the
// fixed frames, shadows and detail strokes, so finishes can reuse the silhouette.
function FinishMask({ finish, d }: { finish: Finish; d: string }) {
  return <path data-finish-mask={finish} d={d} fill={`var(--scout-finish-${finish}, ${scoutFinish[finish]})`} />
}

export function ScoutBunk({ footprint }: { footprint: NonNullable<Entity2D['footprint']> }) {
  return <g transform={`scale(${footprint.halfWidth} ${footprint.halfHeight})`} strokeLinejoin="round">
    <path d="M-.96-.88-.78-.98H.77L.96-.89V.89L.75.98H-.77L-.96.88Z" fill="#534c44" />
    <FinishMask finish="cabinet" d="M-.82-.86-.68-.91H.68L.84-.85V.83L.66.9H-.69L-.82.83Z" />
    <path d="M-.66-.77Q-.66-.86-.43-.86H.43Q.66-.86.66-.77V.63Q.66.72.43.72H-.43Q-.66.72-.66.63Z" fill="#f2e7cf" />
    <path d="M-.51-.72Q-.51-.79-.3-.79H.3Q.51-.79.51-.71V-.55Q.51-.49.3-.49H-.3Q-.51-.49-.51-.55Z" fill="#fff2d9" />
    <FinishMask finish="fabric" d="M-.61-.36Q0-.41.61-.33V.63Q.53.69.33.69H-.38Q-.62.68-.62.61Z" />
    <path d="M-.58-.31Q0-.36.57-.28M-.57.52Q0 .48.57.55M-.5.6Q0 .56.5.62" fill="none" stroke="#d49e80" strokeWidth=".027" />
    <FinishMask finish="trim" d="M-.9-.51H-.73V.33H-.9ZM.73-.51H.91V.33H.73ZM-.34.79H.34V.87H-.34Z" />
    <path d="M-.61.18H.63" stroke="#69483d" strokeWidth=".045" />
    <path d="M-.1.145H.1V.213H-.1Z" fill="#d4b58a" />
  </g>
}

/** Ship-local trim sits flat on the deck or within the existing port wall. */
export function ScoutHabitation() {
  return <g pointerEvents="none" aria-hidden="true" data-scout-habitation="">
    <g data-habitation-detail="galley" transform="translate(-2.38 -1.46)">
      <path d="M-.18-.57H.13L.22-.48V.48L.13.57H-.18Z" fill="#5e5146" />
      <FinishMask finish="cabinet" d="M-.15-.52H.11L.17-.45V.45L.11.52H-.15Z" />
      <rect x="-.12" y="-.43" width=".23" height=".31" rx=".04" fill="#7f8a84" />
      <rect x="-.085" y="-.4" width=".16" height=".24" rx=".03" fill="#495d5e" />
      <path d="M-.04-.49V-.38" stroke="#c1c2aa" strokeWidth=".035" />
      <rect x="-.12" y="-.02" width=".24" height=".27" rx=".035" fill="#b09d7c" />
      <circle cx="0" cy=".36" r=".066" fill="#9c604b" />
      <path d="M.065.35h.041v.047H.053M-.08.02v.17M.06.02v.13" fill="none" stroke="#725b48" strokeWidth=".029" />
    </g>
    <g data-habitation-detail="privacy" transform="translate(-2.37 -.80)">
      <rect x="-.19" y="-.07" width=".41" height=".10" rx=".025" fill="#594f45" />
      <FinishMask finish="fabric" d="M-.16-.05H.05V.07H-.16Z" />
      <path d="M-.13-.044V.057m.055-.101V.057m.055-.101V.057" stroke="#d49e80" strokeWidth=".018" />
    </g>
    <g data-habitation-detail="personal-storage" transform="translate(-2.37 1.95)">
      <path d="M-.20-.19H.15L.19-.13V.13L.15.19H-.20Z" fill="#695b4e" />
      <FinishMask finish="cabinet" d="M-.17-.15H.12L.15-.11V.11L.12.15H-.17Z" />
      <path d="M-.12-.08H.08M-.12.07H.08" stroke="#987a57" strokeWidth=".035" />
    </g>
    <g data-habitation-detail="foldaway-seat" transform="translate(2.26 -1.52)">
      <path d="M-.23-.24H.27V.24H-.23L-.28.17V-.17Z" fill="#65574a" />
      <FinishMask finish="fabric" d="M-.20-.19H.11V.19H-.20L-.23.14V-.14Z" />
      <path d="M.18-.18V.18M-.18-.10H.07M-.18.10H.07" stroke="#c49576" strokeWidth=".026" />
    </g>
  </g>
}

export function ScoutObservationShutter() {
  return <g pointerEvents="none" aria-hidden="true" data-habitation-detail="shutter" transform="translate(0 1.39)">
    <rect x="-.135" y="-.55" width=".27" height="1.1" rx=".05" fill="#414d51" />
    <rect x="-.09" y="-.43" width=".18" height=".86" rx=".027" fill="#687b7e" />
    <FinishMask finish="trim" d="M-.087-.43H.087V-.37H-.087ZM-.087.37H.087V.43H-.087Z" />
    <path d="M-.061-.29H.061m-.122.145H.061m-.122.145H.061m-.122.145H.061m-.122.145H.061"
      stroke="#39464d" strokeWidth=".035" />
    <path d="M.075-.32V.32" stroke="#97a5a2" strokeWidth=".028" />
  </g>
}
