import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { JumpDrivePanel } from '../src/JumpDrivePanel.tsx'
import { advanceJumpNavigation, cancelScheduledJump, contributeDriveItem, placeDriveBlueprint,
  scheduleJump, upgradeDrive, type JumpNavigation } from '../src/jumpNavigation.ts'
import { initialNavigation, qualification } from './jumpScenario.ts'

const key = 'salimon:jump-console-qualification'
function QualificationConsole() {
  const [state, setState] = useState<JumpNavigation>(() => JSON.parse(localStorage.getItem(key) ?? 'null') ?? initialNavigation)
  const [error, setError] = useState('')
  const write = (value: JumpNavigation) => {
    localStorage.setItem(key, JSON.stringify(value))
    setState(value)
  }
  const controls = (step: () => JumpNavigation) => {
    try { write(step()); setError('') } catch (reason) { setError(String(reason)) }
  }
  const run = (ready: boolean, failed = false) => controls(() => advanceJumpNavigation(state, state.tick + 1,
    { ...qualification, destinationFailed: failed, environment: { ...qualification.environment, destinationReady: ready } }))
  return <main>
    <p>Local qualification · provisional construction and clearance profile</p>
    <JumpDrivePanel state={state} fixture={qualification} actor="owner"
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
  </main>
}

createRoot(document.getElementById('root')!).render(<QualificationConsole />)
