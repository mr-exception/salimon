import { useState } from 'react'
import type { GearInstance } from '../../../core/src/crafting/equipment.ts'
import * as q from '../../../core/src/crafting/exact.ts'
import { SUIT_REPAIR_ID } from '../../../core/src/crafting/gear-bench.ts'
import { depositGear } from '../../../core/src/crafting/gear-custody.ts'
import { BENCH_WATTS, COUNTED_GEAR_INGREDIENTS, GEAR_RECIPES, nextToolUpgrade, repairTicks, suitRepairIngredients,
  validateRepairAmount } from '../../../core/src/crafting/gear-recipes.ts'
import { BASE_MINING_WORK } from '../../../core/src/crafting/resourceGathering.ts'
import type { CargoView } from '../../../core/src/gameplay-network/protocol.ts'
import { EquipmentTransferDialog } from '../ui/EquipmentTransferDialog.tsx'
import { Button } from '../ui/primitives.tsx'
import { CarriedCargo } from './CarriedCargo.tsx'
import { durabilityText, gearName, isStabilizer, isSuit, itemName, looseGear } from './cargo.ts'
import { IngredientList, MachineJob, missingFor, occupied } from './MachineJob.tsx'
import type { PanelState, ShipRequests } from './shipRequests.ts'
import { PanelFeedback, RetryAction, UnavailablePanel, usePanel, type OnlinePanelProps } from './usePanel.tsx'
import '../fabricatorPanel.css'
import '../resourceContainer.css'

const title = 'Gear Crafting Bench', eyebrow = 'Scout / Engineering'
const nameOf = (recipeId: string) => recipeId === SUIT_REPAIR_ID ? 'Repaired gear' : gearName(recipeId)
const crafted = (definitionId: string): GearInstance => ({ id: 'gear:0:finished', definitionId, remaining: '1000/1', location: { kind: 'inventory' } })

export function OnlineBenchPanel({ requests, onClose, onCue }: OnlinePanelProps) {
  const state = usePanel({ requests, onCue })
  const [recipeId, setRecipeId] = useState(Object.keys(GEAR_RECIPES)[0]!)
  const { self, blocked } = state, cargo = self?.cargo, ship = self?.ship
  if (!cargo || !ship) return <UnavailablePanel title={title} eyebrow={eyebrow} state={state} onClose={onClose} />
  const ingredients = COUNTED_GEAR_INGREDIENTS[recipeId]!
  const module = <>
    <section className="fabricator-readout" aria-label="Job and output">
      {/* Only the server knows which modules a repaired suit brings back. */}
      <MachineJob machine="bench" nameOf={nameOf} requests={requests} state={state}
        claimed={(load, id) => id === SUIT_REPAIR_ID ? undefined : depositGear(load, [crafted(id)])} />
    </section>
    <section className="fabricator-readout" aria-label="Gear recipe">
      <label>Equipment recipe<select value={recipeId} onChange={event => setRecipeId(event.target.value)}>
        {Object.keys(GEAR_RECIPES).map(id => <option key={id} value={id}>{gearName(id)}</option>)}
      </select></label>
      <IngredientList self={self} ingredients={ingredients} />
      <p>{GEAR_RECIPES[recipeId]!.ticks / 60} s at {BENCH_WATTS / 1000} kW. Ingredients that weigh more than the gear leave no byproducts.</p>
      <Button unavailable={!!blocked} disabledReason={occupied(self, 'bench') ?? missingFor(self, ingredients)}
        onClick={() => requests.send({ kind: 'start-job', machine: 'bench', recipeId, carriedRevision: cargo.revision, shipRevision: ship.revision },
          `${gearName(recipeId)} started.`)}>Start gear crafting</Button>
    </section>
    <GearRepair cargo={cargo} requests={requests} state={state} />
    <ToolUpgrade cargo={cargo} requests={requests} state={state} />
  </>
  return <div className="expedition-ui online-panel resource-container fabricator-console">
    <EquipmentTransferDialog open title={title} eyebrow={eyebrow} onDismiss={onClose} moduleContent={module} inventoryContent={<CarriedCargo cargo={cargo} />}
      feedback={<PanelFeedback state={state} />} actions={<RetryAction requests={requests} state={state} />}>{null}</EquipmentTransferDialog>
  </div>
}

interface SectionProps { readonly cargo: CargoView; readonly requests: ShipRequests; readonly state: PanelState }

/** The exact amount to restore, or undefined when the gear cannot take it. An empty field asks for a full repair. */
function repairAmount(text: string, remaining: string) {
  try {
    const amount = text.trim() ? q.encode(q.decimal(Number(text))) : q.encode(q.sub(q.decimal(1000), q.decode(remaining)))
    validateRepairAmount(amount, remaining)
    return amount
  } catch { return undefined }
}

function GearRepair({ cargo, requests, state: { self, blocked } }: SectionProps) {
  const [gearId, setGearId] = useState('')
  const [hp, setHp] = useState('')
  const worn = looseGear(cargo).filter(gear => isSuit(gear) || isStabilizer(gear))
  const item = worn.find(({ id }) => id === gearId) ?? worn[0]
  const amount = item && repairAmount(hp, item.remaining)
  const ingredients = amount && suitRepairIngredients({ amount })
  const whole = item?.remaining === '1000/1'
  return <section className="fabricator-readout" aria-label="Gear repair">
    <h3>Repair a carried spacesuit or stabilizer</h3>
    {!item ? <p>You carry nothing to repair here. Take off the spacesuit you wear to repair it.</p> : <>
      <div className="container-fields">
        <label>Gear<select value={item.id} onChange={event => setGearId(event.target.value)}>
          {worn.map(({ id, definitionId, remaining }, index) => <option key={id} value={id}>{gearName(definitionId)} {index + 1} · {durabilityText(remaining)}</option>)}
        </select></label>
        <label>HP to restore<input value={hp} placeholder="All" inputMode="decimal" onChange={event => setHp(event.target.value)} /></label>
      </div>
      {ingredients && <IngredientList self={self!} ingredients={ingredients} />}
      <p>{amount ? `${Math.ceil(repairTicks({ amount }) / 60)} s at ${BENCH_WATTS / 1000} kW. ` : ''}{isSuit(item) && 'Its modules stay in the suit, unchanged.'}</p>
      <Button unavailable={!!blocked} disabledReason={whole ? 'This is not damaged.' : !ingredients ? 'Enter no more HP than are missing.'
        : occupied(self!, 'bench') ?? missingFor(self!, ingredients)}
        onClick={() => requests.send({ kind: 'repair-suit', gearId: item.id, amount: amount!, carriedRevision: cargo.revision, shipRevision: self!.ship!.revision },
          'Repair started.')}>Start repair</Button>
    </>}
  </section>
}

function ToolUpgrade({ cargo, requests, state: { self, blocked } }: SectionProps) {
  const recipe = nextToolUpgrade(self!.toolUpgrades ?? [])
  if (!recipe) return null
  const cost = Object.entries(recipe.ingredients)
  return <section className="fabricator-readout" aria-label="Gathering tool">
    <h3>Upgrade your gathering tool</h3>
    <p>Gathers {recipe.workUnitsPerTick / BASE_MINING_WORK} times as fast with any gathering tool, for {cost.map(([id, count]) => `${count} carried ${itemName(id)}`).join(' and ')}. You keep this skill if you lose the tool.</p>
    <Button unavailable={!!blocked} disabledReason={cost.some(([id, count]) => (cargo.items[id] ?? 0) < count) ? 'You do not carry enough material.' : undefined}
      onClick={() => requests.send({ kind: 'upgrade-tool', recipeId: recipe.id, carriedRevision: cargo.revision }, 'Gathering tool upgraded.')}>Upgrade gathering tool</Button>
  </section>
}
