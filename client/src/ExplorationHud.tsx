import { markerGuidance } from './fieldMarker.ts'
import { useMemo, useState } from 'react'
import { localLandmarks, scoutGuidance, surfaceAnchor, type FieldMark } from './exploration.ts'
import { SAMPLE_BODIES } from './sampleUniverse.ts'
import { interfaceLocale } from './ui/interfaceText.ts'
import { StatusMessage } from './ui/Feedback.tsx'
import { planetDefinition } from './planetDefinition.ts'
import { relativeAnchor, worldToView } from './topDownFrames.ts'
import type { ResourceSession } from './resourceSession.ts'
import type { TopDownState } from './topDownRuntime.ts'
import { Dialog } from './ui/primitives.tsx'

/** Only deliberate records get projected cues; no discovery by rendering. */
export function FieldMarkCues({state,session}: {state:TopDownState;session?:ResourceSession|null}) {
  if (!state.scoutLocation.binding) return null
  const definition = planetDefinition(state.scoutLocation.surface.bodyId,state.scoutLocation.surface.definition)
  return <g pointerEvents="none" fill="none" stroke="#f4ebd4" strokeWidth="2">
    {[...(session?.fieldMarks ?? []), ...(session?.snapshot.deployedMarkers ?? [])].filter(m => m.location.bodyId === definition.bodyId && m.definition.digest === definition.digest).map(mark => {
      try {
        const [x,y] = worldToView(relativeAnchor(surfaceAnchor(mark.location,state),state.camera.anchor,state.frames),state.frames)
        if (Math.hypot(x,y) > 40) return null
        return <g key={`${session?.snapshot.deployedMarkers.includes(mark) ? 'kit' : 'note'}:${mark.id}`} data-field-mark={mark.id} data-deployed-marker={session?.snapshot.deployedMarkers.includes(mark) ? mark.id : undefined} transform={`translate(${x*state.camera.pixelsPerM} ${y*state.camera.pixelsPerM})`}>
          {session?.snapshot.deployedMarkers.includes(mark) && <g strokeLinejoin="round"><path d="M-5 4H5L3 -1H-3Z M0 -1V-24L13 -21V-15L0 -17" fill="#e9b76c" stroke="#242c29" strokeWidth="2" /><path d="M4 -21V-17 M8 -20V-16" stroke="#68522e" strokeWidth="1.4" /></g>}
          <path d="M0 -13 L10 0 L0 13 L-10 0 Z M-4 0 L4 0 M0 -4 L0 4" stroke="#242c29" strokeWidth="5" />
          <path d="M0 -13 L10 0 L0 13 L-10 0 Z M-4 0 L4 0 M0 -4 L0 4" />
          <title>{mark.name} · {mark.provenance}</title>
        </g>
      } catch { return null }
    })}
  </g>
}
const bodyName = (id: string) => SAMPLE_BODIES.find(body => body.id === id)?.name ?? 'Recorded location'
const provenance: Record<FieldMark['provenance'], string> = {
  'known-physical-source': 'known physical source',
  'personally-observed-estimate': 'personal estimate',
  'user-note': 'pilot note',
}

export function ExplorationHud({state,session,blocked,onChange,open,guiding,onDismiss,onGuidanceChange}: {state:TopDownState;session:ResourceSession;blocked:boolean;onChange:()=>void;open:boolean;guiding:boolean;onDismiss:()=>void;onGuidanceChange:()=>void}) {
  const [name,setName] = useState(''), [note,setNote] = useState('')
  const [query, setQuery] = useState('')
  const [guidedMarker, setGuidedMarker] = useState<string | null>(null)
  const deployed = session.snapshot.deployedMarkers
  const target = deployed.find(m => m.id === guidedMarker)
  const landmarks = useMemo(() => open ? localLandmarks(state) : [], [open,state])
  const guidance = guiding ? scoutGuidance(state,session.walkingFix) : null
  const filter = query.trim().toLocaleLowerCase(interfaceLocale)
  const records = open ? session.fieldMarks.filter(mark =>
    [mark.name, mark.note, bodyName(mark.location.bodyId), provenance[mark.provenance]]
      .some(value => value.toLocaleLowerCase(interfaceLocale).includes(filter))) : []
  const visits = new Map<string, number>()
  if (open) for (const visit of session.snapshot.journal.visits) {
    const id = visit.location.bodyId
    visits.set(id, (visits.get(id) ?? 0) + 1)
  }
  const mark = (id?:string) => {
    if (blocked) return
    session.world = state; session.markField(name,note,id); onChange()
  }
  return <aside className="exploration-hud" aria-label="Field exploration" style={!guiding && !target ? {width:0} : undefined}>
    {target && <><p data-marker-guidance role="status">{markerGuidance(state, target)}</p><button onClick={() => setGuidedMarker(null)}>Hide marker guidance</button></>}
    {guiding && <button onClick={event => {onGuidanceChange();event.currentTarget.blur()}}>Hide Scout guidance</button>}
    {guidance && <p data-scout-guidance data-fix={String(guidance.available)}>{guidance.text}</p>}
    <Dialog open={open} title="Field notebook" className="field-journal" initialFocus="heading" onDismiss={onDismiss}>
      <h3>Record an observation</h3>
      <p>Inspect a nearby physical feature or mark where you stand. Knowledge is added only by your action.</p>
      <p>Field notes save with your expedition. Up to 256 deliberate marks are retained.</p>
      <label>Name (optional)<input value={name} maxLength={48} onChange={event=>setName(event.target.value)} /></label>
      <label>Short note (optional)<input value={note} maxLength={160} onChange={event=>setNote(event.target.value)} /></label>
      <button disabled={blocked} onClick={()=>mark()}>Mark current location</button>
      <ul aria-label="Nearby geological features">{landmarks.map(l => <li key={l.id} data-landmark={l.id}>
        <button disabled={blocked} onClick={()=>mark(l.id)}>Inspect {l.label}</button>
        <small>Nearby geological feature · personally inspected when recorded</small>
      </li>)}</ul>
      {!landmarks.length && <p>No geological feature within the 12 m inspection range.</p>}
      <StatusMessage label="Journal feedback" priority={session.error ? 'error' : 'status'}>{session.error || session.feedback}</StatusMessage>
      <h3>Field notes and observations ({session.fieldMarks.length})</h3>
      <label>Search field notes<input type="search" value={query} onChange={event => setQuery(event.target.value)} /></label>
      <ul className="field-journal-records" aria-label="Known places">
        {records.map(mark => <li key={mark.id} data-known-mark={mark.id}>
          <strong>{mark.name}</strong>
          <small>{bodyName(mark.location.bodyId)} · {provenance[mark.provenance]}</small>
          {mark.note && <p>{mark.note}</p>}
        </li>)}
      </ul>
      {records.length === 0 && <p role="status">{filter ? 'No recorded places match this search.' : 'No notes or observations recorded yet.'}</p>}
      <details>
        <summary>Visited regions ({session.snapshot.journal.visits.length})</summary>
        <ul aria-label="Recorded visits">
          {[...visits].map(([id, count]) => <li key={id}>{bodyName(id)} · {count} {count === 1 ? 'region' : 'regions'}</li>)}
        </ul>
        {visits.size === 0 && <p>No surface visits recorded yet.</p>}
      </details>
      <h3>Deployed markers ({deployed.length} / 256)</h3>
      <p>Each marker holds one fabricated 1 kg kit on the surface. No reclaim. Select a marker for local guidance; use the Name field above to rename it for free.</p>
      <ul aria-label="Deployed markers">{deployed.map(m => <li key={m.id}>
        <strong>{m.name}</strong> · {bodyName(m.location.bodyId)}
        <button onClick={() => setGuidedMarker(m.id)}>Guide to {m.name}</button>
        <button disabled={blocked || !name.trim()} onClick={() => {session.renameMarker(m.id, name, session.snapshot.revision); onChange()}}>Rename {m.name}</button>
      </li>)}</ul>
      {!deployed.length && <p>No field markers deployed.</p>}
    </Dialog>
  </aside>
}
