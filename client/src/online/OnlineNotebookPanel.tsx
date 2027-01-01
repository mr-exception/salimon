import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { MARKER_KIT_ID } from '../../../core/src/crafting/scoutFabricator.ts'
import { MAX_FIELD_MARKS, MAX_MARK_NAME, MAX_MARK_NOTE, MAX_VISITS } from '../../../core/src/exploration/field-marks.ts'
import type { GuidanceView, OwnMarker } from '../../../core/src/gameplay-network/protocol.ts'
import { MarkerIcon, MineralIcon, NotebookIcon, NoteIcon, PlaceIcon } from '../ui/icons.tsx'
import { interfaceLocale, provenance } from '../ui/interfaceText.ts'
import { Decision, Field, PanelColumn, PanelColumns, PanelRow, PanelRows, PanelSection, tabIds, Tabs } from '../ui/panels.tsx'
import { Button, EquipmentDialog } from '../ui/primitives.tsx'
import { itemName } from './cargo.ts'
import { firstBodyId } from './worlds.ts'
import type { FieldMark } from '../../../core/src/exploration/surface-field.ts'
import { elsewhere, guidanceText, regionName, typed, type Notebook } from './notebook.ts'
import type { PanelState, ShipRequests } from './shipRequests.ts'
import { PanelFeedback, RetryAction, usePanel, type OnlinePanelProps } from './usePanel.tsx'

const defaultMarkerName = 'Field marker'
const lists = ['Notes', 'Regions', 'Markers'] as const
type List = typeof lists[number]
const sourceIcons = { 'known-physical-source': <MineralIcon />, 'personally-observed-estimate': <PlaceIcon />, 'user-note': <NoteIcon /> } as const

/** The character's private notes and visits, and the markers that it put into the ground.
 * What a character does where it stands is on the left, and what the notebook holds on the right. */
export function OnlineNotebookPanel({ requests, notebook, onClose, onCue }: OnlinePanelProps) {
  const state = usePanel({ requests, onCue })
  const { phase, intent, ground } = state
  const { marks, markers } = useSyncExternalStore(notebook.subscribe, notebook.state)
  const [list, setList] = useState<List>('Notes'), [query, setQuery] = useState('')
  const [reviewing, setReviewing] = useState(false)
  const placeId = ground?.placeId
  const show = (next: List) => { setList(next); setQuery('') }
  // A new entry comes into view, also when a search would hide it.
  useEffect(() => {
    if (phase !== 'done') return
    if (intent?.kind === 'record-mark') show('Notes')
    if (intent?.kind === 'deploy-marker') show('Markers')
  }, [phase, intent])

  return <div className="expedition-ui online-panel online-notebook"><EquipmentDialog wide open title="Field notebook" eyebrow="Only you can read it" icon={<NotebookIcon />} initialFocus="heading"
    // Escape first closes an open review.
    onDismiss={() => reviewing ? setReviewing(false) : onClose()}
    feedback={<PanelFeedback state={{ ...state, blocked: state.closed }} />} actions={<RetryAction requests={requests} state={state} />}>
    <PanelColumns>
      <PanelColumn>
        <Observation state={state} requests={requests} placeId={placeId} marks={marks} />
        <Deployment state={state} requests={requests} placeId={placeId} markers={markers} reviewing={reviewing} onReview={setReviewing} />
      </PanelColumn>
      <PanelColumn>
        <Entries state={state} requests={requests} notebook={notebook} list={list} onList={show} query={query} onQuery={setQuery} />
      </PanelColumn>
    </PanelColumns>
  </EquipmentDialog></div>
}

function Observation({ state: { phase, intent, ground, closed }, requests, placeId, marks }: {
  state: PanelState; requests: ShipRequests; placeId: string | undefined; marks: readonly { readonly id: string }[]
}) {
  const [name, setName] = useState(''), [note, setNote] = useState('')
  useEffect(() => {
    if (phase !== 'done' || intent?.kind !== 'record-mark') return
    setName('')
    setNote('')
  }, [phase, intent])
  const record = (landmarkId: string | null, done: string) =>
    requests.send({ kind: 'record-mark', name, note, landmarkId }, done)
  /** A full notebook still updates what it holds. */
  const full = (source: string | undefined) => marks.length >= MAX_FIELD_MARKS && !marks.some(({ id }) => id === 'mark:v1:' + source)
    ? 'Your notebook is full (256 records).' : undefined
  return <PanelSection title="Record an observation" icon={<NoteIcon />}>
    {ground ? <div className="notebook-form">
      <Field label="Name (optional)"><input value={name} maxLength={MAX_MARK_NAME} onChange={event => setName(typed(event.target.value))} /></Field>
      <Field label="Short note (optional)"><input value={note} maxLength={MAX_MARK_NOTE} onChange={event => setNote(typed(event.target.value))} /></Field>
      <div className="ui-row-actions">
        <Button unavailable={!!closed} disabledReason={full(placeId)} onClick={() => record(null, 'Location recorded.')}>Mark current location</Button>
        {ground.landmarks.map(({ id, label }) => <Button key={id} variant="secondary" unavailable={!!closed} disabledReason={full(id)}
          onClick={() => record(id, `${label} recorded.`)}>Inspect {label}</Button>)}
      </div>
      {!ground.landmarks.length && <p>No feature is within the 12 m inspection range.</p>}
    </div> : <p>Stand outdoors to record where you are or to inspect a feature.</p>}
  </PanelSection>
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
  return <PanelSection title="Deploy a field marker" icon={<MarkerIcon />}>
    <PanelRows label="Marker kits"><PanelRow icon={<MarkerIcon />} name={itemName(MARKER_KIT_ID)} value={`${kits} carried`} /></PanelRows>
    {reviewing && placeId && carriedRevision !== undefined ? <Decision
      warning="One kit goes into the ground where you stand now. The marker stays for good and cannot be taken back."
      detail={<>
        <p>Everyone nearby sees the marker, but not its name. Only you can be led to it, up to 384 m away.</p>
        <Field label="Marker name"><input value={name} maxLength={MAX_MARK_NAME} onChange={event => setName(typed(event.target.value))} /></Field>
      </>}>
      <Button variant="mechanical" unavailable={!!blocked} disabledReason={denial ?? (name.trim() ? undefined : 'Enter a marker name.')} onClick={() => {
        onReview(false)
        requests.send({ kind: 'deploy-marker', name, placeId, carriedRevision }, 'Field marker deployed.')
      }}>Confirm deployment</Button>
      <Button variant="secondary" onClick={() => onReview(false)}>Cancel deployment</Button>
    </Decision> : <Button variant="mechanical" unavailable={!!blocked} disabledReason={denial} onClick={() => onReview(true)}>Deploy field marker</Button>}
  </PanelSection>
}

/** Everything that the notebook holds, one list at a time. The search looks only at the list in view. */
function Entries({ state: { self, closed, live, world }, requests, notebook, list, onList, query, onQuery }: {
  state: PanelState; requests: ShipRequests; notebook: Notebook; list: List; onList: (list: List) => void; query: string; onQuery: (query: string) => void
}) {
  const { marks, visits, markers, read, followed } = useSyncExternalStore(notebook.subscribe, notebook.state)
  const wanted = query.trim().toLocaleLowerCase(interfaceLocale)
  const matches = (...texts: string[]) => texts.some(text => text.toLocaleLowerCase(interfaceLocale).includes(wanted))
  const bodyId = world?.bodyId ?? firstBodyId, latest = visits.at(-1)?.regionId
  /** Where the information comes from, and whether its place is out of reach on foot. */
  const origin = ({ provenance: source, bodyId: there = firstBodyId }: FieldMark) => provenance[source] + (there === bodyId ? '' : `, ${elsewhere}`)
  const { count, limit, label, search, empty, rows, about }: { count: number; limit: number; label: string; search: string; empty: string; rows: ReactNode[]; about?: string } = {
    Notes: { count: marks.length, limit: MAX_FIELD_MARKS, label: 'Notes and observations', search: 'Search notes', empty: 'Nothing recorded yet.',
      rows: marks.filter(mark => matches(mark.name, mark.note, origin(mark))).map(mark =>
        <PanelRow key={mark.id} icon={sourceIcons[mark.provenance]} name={mark.name} detail={origin(mark)} stacked>{mark.note && <p>{mark.note}</p>}</PanelRow>) },
    Regions: { count: visits.length, limit: MAX_VISITS, label: 'Visited regions, latest first', search: 'Search regions', empty: 'No region visited yet.',
      about: 'Each region is about 64 m wide. The numbers count right and down from the middle of the landing zone, or of another side of the planet.',
      rows: [...visits].reverse().filter(({ regionId }) => matches(regionName(regionId, bodyId))).map(({ regionId }) =>
        <PanelRow key={regionId} icon={<PlaceIcon />} name={regionName(regionId, bodyId)} value={regionId === latest ? 'Latest' : undefined} />) },
    Markers: { count: markers.length, limit: MAX_FIELD_MARKS, label: 'Your field markers', search: 'Search markers', empty: 'You have not deployed a marker.',
      rows: markers.filter(({ name }) => matches(name)).map(marker =>
        <Marker key={marker.id} marker={marker} requests={requests} closed={closed} followed={followed === marker.id} guidance={self?.guidance}
          onFollow={() => notebook.follow(followed === marker.id ? undefined : marker.id)} />) },
  }[list]
  const selected = lists.indexOf(list), ids = tabIds('notebook', selected)
  return <PanelSection title="Notebook entries" icon={<NotebookIcon />} status={read ? `${count} / ${limit}` : undefined}>
    <Tabs id="notebook" label="Notebook entries" names={lists} selected={selected} onSelect={index => onList(lists[index]!)} />
    <Field label={search}><input type="search" value={query} onChange={event => onQuery(event.target.value)} /></Field>
    <div key={list} className="notebook-entries" role="tabpanel" id={ids.panel} aria-labelledby={ids.tab} tabIndex={0}>
      {about && <p>{about}</p>}
      {!read && <p role="status">{live ? 'Reading your notebook.' : 'Your notebook is not read yet. This goes on once you are connected again.'}</p>}
      {rows.length > 0 && <PanelRows label={label}>{rows}</PanelRows>}
      {read && !rows.length && <p role="status">{count ? 'Nothing here matches this search.' : empty}</p>}
    </div>
  </PanelSection>
}

function Marker({ marker: { id, name, revision }, requests, closed, followed, guidance, onFollow }: {
  marker: OwnMarker; requests: ShipRequests; closed: string | undefined; followed: boolean; guidance: GuidanceView | undefined; onFollow: () => void
}) {
  /** Null once the player closed the form, so that the focus returns to its button. */
  const [draft, setDraft] = useState<string | null>()
  const way = followed && guidance?.markerId === id ? guidanceText(name, guidance).slice(name.length + 2) : undefined
  return <PanelRow icon={<MarkerIcon />} name={name} detail={way && way[0]!.toUpperCase() + way.slice(1)} stacked>
    {typeof draft !== 'string' ? <>
      <Button variant="secondary" active={followed} onClick={onFollow}>{followed ? 'Stop guidance' : 'Guide me'}</Button>
      <Button variant="secondary" autoFocus={draft === null} unavailable={!!closed} onClick={() => setDraft(name)}>Rename</Button>
    </> : <>
      <Field label="New name"><input autoFocus value={draft} maxLength={MAX_MARK_NAME} onChange={event => setDraft(typed(event.target.value))} /></Field>
      <Button unavailable={!!closed} disabledReason={draft.trim() ? undefined : 'Enter a marker name.'} onClick={() => {
        setDraft(null)
        requests.send({ kind: 'rename-marker', markerId: id, name: draft, markerRevision: revision }, 'Marker renamed.')
      }}>Save name</Button>
      <Button variant="secondary" onClick={() => setDraft(null)}>Keep name</Button>
    </>}
  </PanelRow>
}

/** The way to the marker that the player chose, while the world is in view. */
export function OnlineGuidance({ notebook, guidance }: { notebook: Notebook; guidance: GuidanceView | undefined }) {
  const { markers, followed } = useSyncExternalStore(notebook.subscribe, notebook.state)
  const marker = followed === undefined ? undefined : markers.find(({ id }) => id === followed)
  if (!marker || !guidance || guidance.markerId !== followed) return null
  return <aside className="ui-context online-hud__guidance" aria-label="Marker guidance">
    <p data-marker-guidance={marker.id}>{guidanceText(marker.name, guidance)}</p>
    <Button variant="secondary" onClick={event => { event.currentTarget.blur(); notebook.follow(undefined) }}>Stop guidance</Button>
  </aside>
}
