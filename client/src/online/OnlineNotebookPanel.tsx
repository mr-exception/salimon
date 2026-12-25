import { useEffect, useState, useSyncExternalStore } from 'react'
import { MARKER_KIT_ID } from '../../../core/src/crafting/scoutFabricator.ts'
import { MAX_FIELD_MARKS, MAX_MARK_NAME, MAX_MARK_NOTE } from '../../../core/src/exploration/field-marks.ts'
import type { GuidanceView, OwnMarker } from '../../../core/src/gameplay-network/protocol.ts'
import { interfaceLocale, provenance } from '../ui/interfaceText.ts'
import { Button, EquipmentDialog } from '../ui/primitives.tsx'
import { guidanceText, placeIdOf, regionName, type Notebook } from './notebook.ts'
import type { PanelState, ShipRequests } from './shipRequests.ts'
import { PanelFeedback, RetryAction, usePanel, type OnlinePanelProps } from './usePanel.tsx'

/** What the server takes as text. Half a character can remain where a paste was cut off. */
const typed = (text: string) => text.replace(/[\u0000-\u001f]|\p{Surrogate}/gu, '')
const defaultMarkerName = 'Field marker'

/** The character's private notes and visits, and the markers that it put into the ground. */
export function OnlineNotebookPanel({ requests, notebook, onClose, onCue }: OnlinePanelProps) {
  const state = usePanel({ requests, onCue })
  const { marks, visits, markers, read, followed } = useSyncExternalStore(notebook.subscribe, notebook.state)
  const { ground, closed } = state
  const [name, setName] = useState(''), [note, setNote] = useState(''), [query, setQuery] = useState('')
  const [reviewing, setReviewing] = useState(false)
  const placeId = ground && placeIdOf(ground.positionM)

  const record = (landmarkId: string | null, done: string) =>
    requests.send({ kind: 'record-mark', name, note, landmarkId }, done)
  /** A full notebook still updates what it holds. */
  const full = (source: string | undefined) => marks.length >= MAX_FIELD_MARKS && !marks.some(({ id }) => id === 'mark:v1:' + source)
    ? 'Your notebook is full (256 records).' : undefined
  useEffect(() => {
    if (state.phase !== 'done' || state.intent?.kind !== 'record-mark') return
    setName('')
    setNote('')
  }, [state.phase, state.intent])

  const wanted = query.trim().toLocaleLowerCase(interfaceLocale)
  const matches = (...texts: string[]) => texts.some(text => text.toLocaleLowerCase(interfaceLocale).includes(wanted))
  const records = marks.filter(mark => matches(mark.name, mark.note, provenance[mark.provenance]))
  return <div className="expedition-ui online-panel online-notebook"><EquipmentDialog open title="Field notebook" eyebrow="Only you can read it" initialFocus="heading"
    // Escape first closes an open review.
    onDismiss={() => reviewing ? setReviewing(false) : onClose()}
    feedback={<PanelFeedback state={{ ...state, blocked: closed }} />} actions={<RetryAction requests={requests} state={state} />}>
    <section aria-labelledby="notebook-record">
      <h3 id="notebook-record">Record an observation</h3>
      {ground ? <>
        <label>Name (optional)<input value={name} maxLength={MAX_MARK_NAME} onChange={event => setName(typed(event.target.value))} /></label>
        <label>Short note (optional)<input value={note} maxLength={MAX_MARK_NOTE} onChange={event => setNote(typed(event.target.value))} /></label>
        <div className="gear-actions">
          <Button unavailable={!!closed} disabledReason={full(placeId)} onClick={() => record(null, 'Location recorded.')}>Mark current location</Button>
          {ground.landmarks.map(({ id, label }) => <Button key={id} variant="secondary" unavailable={!!closed} disabledReason={full(id)}
            onClick={() => record(id, `${label} recorded.`)}>Inspect {label}</Button>)}
        </div>
        {!ground.landmarks.length && <p>No feature is within the 12 m inspection range.</p>}
      </> : <p>Stand outdoors to record where you are or to inspect a feature.</p>}
    </section>
    <Deployment state={state} requests={requests} placeId={placeId} markers={markers} reviewing={reviewing} onReview={setReviewing} />
    <section aria-labelledby="notebook-markers">
      <h3 id="notebook-markers">Your field markers ({markers.length} / {MAX_FIELD_MARKS})</h3>
      <ul className="field-journal-records" aria-label="Your field markers">{markers.map(marker =>
        <Marker key={marker.id} marker={marker} requests={requests} closed={closed} followed={followed === marker.id}
          onFollow={() => notebook.follow(followed === marker.id ? undefined : marker.id)} />)}</ul>
      {read && !markers.length && <p>You have not deployed a marker.</p>}
    </section>
    <section aria-labelledby="notebook-notes">
      <h3 id="notebook-notes">Notes and observations ({marks.length} / {MAX_FIELD_MARKS})</h3>
      {!read && <p role="status">Reading your notebook.</p>}
      <label>Search notes<input type="search" value={query} onChange={event => setQuery(event.target.value)} /></label>
      <ul className="field-journal-records" aria-label="Notes and observations">{records.map(mark => <li key={mark.id} data-known-mark={mark.id}>
        <strong>{mark.name}</strong> <small>{provenance[mark.provenance]}</small>
        {mark.note && <p>{mark.note}</p>}
      </li>)}</ul>
      {read && !records.length && <p role="status">{wanted ? 'No record matches this search.' : 'Nothing recorded yet.'}</p>}
    </section>
    <details>
      <summary>Visited regions ({visits.length})</summary>
      <p>Each region is about 64 m wide. The numbers count right and down from the middle of the landing zone, or of another side of the planet.</p>
      <ol className="field-journal-records" aria-label="Visited regions, latest first">{[...visits].reverse().map(({ regionId }, index) =>
        <li key={regionId}>{regionName(regionId)}{index === 0 && ' · latest'}</li>)}</ol>
    </details>
  </EquipmentDialog></div>
}

/** One kit goes into the ground for good, so the player confirms the spot. A step to another spot starts this over. */
function Deployment({ state: { self, blocked }, requests, placeId, markers, reviewing, onReview }: {
  state: PanelState; requests: ShipRequests; placeId: string | undefined; markers: readonly OwnMarker[]; reviewing: boolean; onReview: (open: boolean) => void
}) {
  const [name, setName] = useState(defaultMarkerName)
  const cargo = self?.cargo, kits = cargo?.items[MARKER_KIT_ID] ?? 0
  const carriedRevision = cargo?.revision
  // A new spot, a changed load, a lost connection and a hidden window all end the review.
  useEffect(() => {
    const cancel = () => onReview(false)
    window.addEventListener('blur', cancel)
    return () => { window.removeEventListener('blur', cancel); cancel() }
  }, [placeId, carriedRevision, blocked, onReview])
  const denial = !placeId ? 'Stand outdoors to deploy a marker.' : !kits ? 'Carry a field marker kit first. The Fabricator makes it.' :
    markers.some(({ id }) => id === 'marker:' + placeId) ? 'One of your markers already stands here.' :
    markers.length >= MAX_FIELD_MARKS ? 'You have deployed 256 markers, which is the limit.' : undefined
  return <section aria-labelledby="notebook-deploy">
    <h3 id="notebook-deploy">Deploy a field marker</h3>
    <p>You carry {kits} {kits === 1 ? 'kit' : 'kits'}.</p>
    {reviewing && placeId && carriedRevision !== undefined ? <>
      <p>One kit goes into the ground where you stand now. Everyone nearby sees the marker, but not its name. Only you can be led to it, up to 384 m away. It stays for good and cannot be taken back.</p>
      <label>Marker name<input value={name} maxLength={MAX_MARK_NAME} onChange={event => setName(typed(event.target.value))} /></label>
      <div className="gear-actions">
        <Button unavailable={!!blocked} disabledReason={denial ?? (name.trim() ? undefined : 'Enter a marker name.')} onClick={() => {
          onReview(false)
          requests.send({ kind: 'deploy-marker', name, placeId, carriedRevision }, 'Field marker deployed.')
        }}>Confirm deployment</Button>
        <Button variant="secondary" onClick={() => onReview(false)}>Cancel deployment</Button>
      </div>
    </> : <Button unavailable={!!blocked} disabledReason={denial} onClick={() => onReview(true)}>Deploy field marker</Button>}
  </section>
}

function Marker({ marker: { id, name, revision }, requests, closed, followed, onFollow }: {
  marker: OwnMarker; requests: ShipRequests; closed: string | undefined; followed: boolean; onFollow: () => void
}) {
  const [draft, setDraft] = useState<string>()
  return <li data-own-marker={id}>
    <strong>{name}</strong>
    {draft === undefined ? <div className="gear-actions">
      <Button variant="secondary" active={followed} onClick={onFollow}>{followed ? 'Stop guidance' : 'Guide me'}</Button>
      <Button variant="secondary" unavailable={!!closed} onClick={() => setDraft(name)}>Rename</Button>
    </div> : <>
      <label>New name<input autoFocus value={draft} maxLength={MAX_MARK_NAME} onChange={event => setDraft(typed(event.target.value))} /></label>
      <div className="gear-actions">
        <Button unavailable={!!closed} disabledReason={draft.trim() ? undefined : 'Enter a marker name.'} onClick={() => {
          setDraft(undefined)
          requests.send({ kind: 'rename-marker', markerId: id, name: draft, markerRevision: revision }, 'Marker renamed.')
        }}>Save name</Button>
        <Button variant="secondary" onClick={() => setDraft(undefined)}>Keep name</Button>
      </div>
    </>}
  </li>
}

/** The way to the marker that the player chose, while the world is in view. */
export function OnlineGuidance({ notebook, guidance }: { notebook: Notebook; guidance: GuidanceView | undefined }) {
  const { markers, followed } = useSyncExternalStore(notebook.subscribe, notebook.state)
  const marker = followed === undefined ? undefined : markers.find(({ id }) => id === followed)
  if (!marker || !guidance || guidance.markerId !== followed) return null
  return <aside className="exploration-hud" aria-label="Marker guidance">
    <p data-marker-guidance={marker.id}>{guidanceText(marker.name, guidance)}</p>
    <button onClick={event => { event.currentTarget.blur(); notebook.follow(undefined) }}>Stop guidance</button>
  </aside>
}
