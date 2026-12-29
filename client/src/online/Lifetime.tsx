import type { LifetimeView } from '../../../core/src/gameplay-network/protocol.ts'
import { ClockIcon, StatusIcon } from '../ui/icons.tsx'
import { PanelRow, PanelRows } from '../ui/panels.tsx'
import { lifetimeText } from './lifetime.ts'
import type { PanelState } from './shipRequests.ts'

interface LifetimeProps { of: LifetimeView; state: Pick<PanelState, 'clock' | 'live'> }
const lastSeen = (live: boolean) => live ? '' : ' (as last seen)'

/** Grade and time left of a wreck in one line. Without a connection it is what Core said last. */
export function Lifetime({ of, name, state: { clock, live } }: LifetimeProps & { name: string }) {
  if (!clock) return null
  const { grade, left, expired, nearby } = lifetimeText(of, clock.tick)
  return <p className="lifetime">{name} · Grade: <strong>{grade}</strong> · {left}{expired && `. ${nearby}`}{lastSeen(live)}</p>
}

/** The same in the rows of a panel. */
export function LifetimeRows({ of, state: { clock, live } }: LifetimeProps) {
  if (!clock) return null
  const { grade, left, nearby } = lifetimeText(of, clock.tick)
  return <PanelRows label="Grade and lifetime">
    <PanelRow icon={<StatusIcon />} name="Grade" value={<strong>{grade}</strong>} />
    <PanelRow icon={<ClockIcon />} name="Lifetime" detail={nearby} value={left + lastSeen(live)} />
  </PanelRows>
}
