import { useState } from 'react'
import type { ModuleView, UpgradeView, WearingModule } from '../../../core/src/gameplay-network/protocol.ts'
import { SCOUT_MODULE_BALANCE, SCOUT_MODULES, type UpgradedProperty } from '../../../core/src/ship/scout-modules.ts'
import { ConditionIcon, UpgradeIcon, WrenchIcon } from '../ui/icons.tsx'
import { Field, PanelRow, PanelRows, PanelSection } from '../ui/panels.tsx'
import { Button, Progress } from '../ui/primitives.tsx'
import { itemName } from './cargo.ts'
import type { PanelState, ShipRequests } from './shipRequests.ts'

type Tier = { readonly ingredients: Readonly<Record<string, number>>; readonly commissioningQ: number }
type Tiers = Readonly<Partial<Record<UpgradedProperty, readonly Tier[]>>>

const { levels, pointsPerMineral, upgradeWatts } = SCOUT_MODULE_BALANCE
const names = { core: 'Energy Core', thruster: 'Thrusters', pod: 'Stasis Pod', storage: 'Scout Storage' } as const
const effects = { capacity: 'Capacity', generation: 'Generation', durability: 'Durability' } as const
/** Each level multiplies the one before it. */
const factors = levels.reduce<number[]>((all, { multiplier }) => {
  const [n, d] = multiplier.split('/').map(Number)
  return [...all, all.at(-1)! * n! / d!]
}, [1])

type Props = { readonly requests: ShipRequests; readonly state: PanelState } & (
  | { readonly module: WearingModule; readonly view: ModuleView }
  | { readonly module: 'storage'; readonly view: UpgradeView })
  & { /** Why no upgrade can start here now. */ readonly upgradeDenial?: string | undefined }

/** How worn one module is. */
export const ModuleCondition = ({ view }: { view: ModuleView }) => <>
  <Progress label="Condition" value={view.condition} max={view.maximum} unit="points" />
  {view.status === 'broken' && <p>Worn out. It does not work until it is repaired.</p>}
</>

/** Repairs and upgrades of one installed module, paid with carried materials only. The panel shows the condition itself. */
export function ModuleService({ module, view, requests, state: { self, blocked }, upgradeDenial }: Props) {
  const [minerals, setMinerals] = useState(1)
  const cargo = self?.cargo, ship = self?.ship
  if (!cargo || !ship) return null
  const seen = { carriedRevision: cargo.revision, shipRevision: ship.revision }
  const carried = (id: string) => cargo.items[id] ?? 0
  const { upgrading } = view
  const tiers = SCOUT_MODULES[module].upgrades as Tiers
  // Points are rounded down, which never changes how many whole minerals are needed.
  const needed = 'condition' in view ? Math.ceil((view.maximum - view.condition) / pointsPerMineral) : 0
  const spent = Math.min(minerals, needed)
  return <PanelSection title={'condition' in view ? 'Maintenance and upgrades' : 'Upgrades'} icon={<WrenchIcon />}>
    {upgrading && <Progress label={`${effects[upgrading.property]} upgrade`} value={Math.floor(upgrading.progress * 100)} max={100} unit="%" />}
    <PanelRows label={`${names[module]} services`}>
      {needed > 0 && module !== 'storage' && <PanelRow stacked icon={<ConditionIcon />} name="Restore condition" detail={`Each ${itemName('mineral')} restores up to ${pointsPerMineral} points. You carry ${carried('mineral')}.`}>
        <Field label="Mineral to spend"><select value={spent} onChange={event => setMinerals(Number(event.target.value))}>
          {Array.from({ length: needed }, (_, index) => <option key={index} value={index + 1}>{index + 1}</option>)}
        </select></Field>
        <Button unavailable={!!blocked} disabledReason={upgrading ? 'An upgrade is under way.' : carried('mineral') < spent ? `You carry ${carried('mineral')} ${itemName('mineral')}.` : undefined}
          onClick={() => requests.send({ kind: 'repair-module', module, minerals: spent, ...seen }, `${names[module]} repaired.`)}>
          Restore up to {spent * pointsPerMineral} points
        </Button>
      </PanelRow>}
      {(Object.keys(tiers) as UpgradedProperty[]).map(property => {
        const level = view.levels[property] ?? 0, tier = tiers[property]![level]
        if (!tier) return <PanelRow key={property} stacked icon={<UpgradeIcon />} name={effects[property]} detail="This is the highest level." value={`Level ${level}`} />
        const cost = Object.entries(tier.ingredients), missing = cost.some(([id, count]) => carried(id) < count)
        const seconds = tier.commissioningQ / 60 / upgradeWatts
        return <PanelRow key={property} stacked icon={<UpgradeIcon />} name={effects[property]} value={`Level ${level}`}
          detail={`Next: ${factors[level + 1]} × the starter value for ${cost.map(([id, count]) => `${count} ${itemName(id)}`).join(' and ')}${seconds ? ` and ${seconds} s of work at ${upgradeWatts / 1000} kW` : ''}`}>
          <Button variant="secondary" unavailable={!!blocked} disabledReason={upgradeDenial ?? (upgrading ? 'An upgrade is under way.' : missing ? 'You do not carry enough material.' : undefined)}
            onClick={() => requests.send({ kind: 'upgrade-module', module, property, level: level + 1, ...seen },
              seconds ? `${effects[property]} upgrade started.` : `${effects[property]} upgraded to level ${level + 1}.`)}>
            Upgrade {effects[property].toLowerCase()}
          </Button>
        </PanelRow>
      })}
    </PanelRows>
  </PanelSection>
}
