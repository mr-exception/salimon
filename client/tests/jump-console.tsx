import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { JumpDrivePanel } from '../src/JumpDrivePanel.tsx'
import { advanceJumpNavigation, cancelScheduledJump, contributeDriveItem, placeDriveBlueprint,
  scheduleJump, upgradeDrive, type JumpNavigation } from '../src/jumpNavigation.ts'
import { emptyShipJournal, journalNavigation, restoreShipJournal } from '../src/shipJournal.ts'
import { initialNavigation, qualification } from './jumpScenario.ts'

const key = 'salimon:jump-console-with-journal-qualification'
const labels = new Map([['survey-beacon', 'Survey beacon']])
const known = new Set(qualification.environment.chart.keys())
function QualificationConsole() {
  const [snapshot, setSnapshot] = useState(() => {
    const stored = JSON.parse(localStorage.getItem(key) ?? 'null')
    return stored ? { navigation: stored.navigation as JumpNavigation, journal: restoreShipJournal(stored.journal, known) }
      : { navigation: initialNavigation, journal: emptyShipJournal }
  })
  const state = snapshot.navigation
  const [error, setError] = useState('')
  const write = (value: JumpNavigation) => {
    const next = { navigation: value, journal: journalNavigation(snapshot.journal, state, value, known) }
    localStorage.setItem(key, JSON.stringify(next))
    setSnapshot(next)
  }
  const controls = (step: () => JumpNavigation) => {
    try { write(step()); setError('') } catch (reason) { setError(String(reason)) }
  }
  const run = (ready: boolean, failed = false) => controls(() => advanceJumpNavigation(state, state.tick + 1,
    { ...qualification, destinationFailed: failed, environment: { ...qualification.environment, destinationReady: ready } }))
  return <main>
    <p>Local qualification · provisional construction and clearance profile</p>
    <JumpDrivePanel state={state} fixture={qualification} actor="owner" targetLabels={labels}
      submit={(intent, tick) => write(scheduleJump(state, 'owner', `jump-${state.tick}-${state.queue.length}`, tick, intent, qualification.environment))}
      cancel={id => write(cancelScheduledJump(state, 'owner', id, qualification.environment))} />
    <section aria-label="Qualification fixture controls">
      {!state.project && <button onClick={() => controls(() => placeDriveBlueprint(state, 'owner', qualification))}>Place at fixture mount</button>}
      {state.project && !state.jump.drive && <button onClick={() => controls(() => contributeDriveItem(state, 'owner', 'mineral', qualification))}>Contribute one mineral</button>}
      {state.jump.drive && <><button onClick={() => controls(() => upgradeDrive(state, 'owner', 'n', new Set(['n-tier']), qualification))}>Upgrade N</button>
        <button onClick={() => controls(() => upgradeDrive(state, 'owner', 'durability', new Set(['durability-tier']), qualification))}>Upgrade durability</button></>}
      <button onClick={() => run(false)}>Advance one tick</button>
      <button onClick={() => run(true)}>Verify destination</button>
      <button onClick={() => run(false, true)}>Interrupt loading</button>
      {error && <p role="alert">{error}</p>}
    </section>
    {!!snapshot.journal.events.length && <section aria-label="Ship journal">
      <h2>Ship journal</h2><ul>{snapshot.journal.events.map(event => <li key={event.id}>{event.kind}</li>)}</ul>
    </section>}
  </main>
}

createRoot(document.getElementById('root')!).render(<QualificationConsole />)
