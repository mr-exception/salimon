import type { LifetimeView } from '../../../core/src/gameplay-network/protocol.ts'
import { lifetimeText } from './lifetime.ts'
import type { PanelState } from './shipRequests.ts'

/** Grade and time left of dropped things or a wreck. Without a connection it is what Core said last. */
export function Lifetime({ of, name, state: { clock, live } }: { of: LifetimeView; name?: string; state: Pick<PanelState, 'clock' | 'live'> }) {
  if (!clock) return null
  const { grade, left } = lifetimeText(of, clock.tick)
  return <p className="lifetime">{name && `${name} · `}Grade: <strong>{grade}</strong> · {left}{!live && ' (as last seen)'}</p>
}
