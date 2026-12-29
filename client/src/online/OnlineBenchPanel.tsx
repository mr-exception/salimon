import { useState, type ReactNode } from 'react'
import { GEAR_DEFINITIONS, type GearInstance } from '../../../core/src/crafting/equipment.ts'
import * as q from '../../../core/src/crafting/exact.ts'
import { SUIT_REPAIR_ID } from '../../../core/src/crafting/gear-bench.ts'
import { depositGear } from '../../../core/src/crafting/gear-custody.ts'
import { BENCH_WATTS, COUNTED_GEAR_INGREDIENTS, GEAR_RECIPES, isRepairable, nextToolUpgrade, repairTicks, suitRepairIngredients, TOOL_UPGRADES,
  validateRepairAmount } from '../../../core/src/crafting/gear-recipes.ts'
import { BASE_MINING_WORK } from '../../../core/src/crafting/resourceGathering.ts'
import type { CargoView, GearView } from '../../../core/src/gameplay-network/protocol.ts'
import { EquipmentTransferDialog } from '../ui/EquipmentTransferDialog.tsx'
import { SuitIcon, UpgradeIcon, WrenchIcon } from '../ui/icons.tsx'
import { itemIcon } from '../ui/itemIcons.tsx'
import { Choices, Field, PanelColumn, PanelRow, PanelRows, PanelSection, tabIds, Tabs } from '../ui/panels.tsx'
import { Button } from '../ui/primitives.tsx'
import { CarriedCargo } from './CarriedCargo.tsx'
import { durabilityText, gearName, isDestroyed, isSuit, itemName, looseGear } from './cargo.ts'
import { enoughFor, IngredientList, MachineJob, MachineStock, missingFor, occupied } from './MachineJob.tsx'
import type { OwnState, PlayerIntent } from './panelServer.ts'
import { PanelFeedback, RetryAction, UnavailablePanel, usePanel, type OnlinePanelProps } from './usePanel.tsx'

const title = 'Gear Crafting Bench', eyebrow = 'Scout / Engineering'
const modes = ['Craft', 'Repair', 'Tool upgrade'] as const
const nameOf = (recipeId: string) => recipeId === SUIT_REPAIR_ID ? 'Repaired gear' : gearName(recipeId)
const crafted = (definitionId: string): GearInstance => ({ id: 'gear:0:finished', definitionId, remaining: '1000/1', location: { kind: 'inventory' } })
const costText = (ingredients: Readonly<Record<string, number>>) => Object.entries(ingredients).map(([id, count]) => `${count} ${itemName(id)}`).join(' and ')
/** Only the server knows how long the repair under way takes. */
const workOf = (recipeId: string | undefined) => {
  const recipe = recipeId === undefined ? undefined : GEAR_RECIPES[recipeId]
  return recipe && { seconds: recipe.ticks / 60, watts: BENCH_WATTS }
}

/** What one mode shows: its choices, what a start would take, what it would do, and the one action. */
interface Mode {
  readonly content: ReactNode
  readonly inventory: ReactNode
  readonly summary?: ReactNode
  readonly action: string
  readonly denial: string | undefined
  readonly start: () => readonly [intent: PlayerIntent, done: string]
}

export function OnlineBenchPanel({ requests, onClose, onCue }: OnlinePanelProps) {
  const state = usePanel({ requests, onCue })
  const [selected, setSelected] = useState(0)
  const [recipeId, setRecipeId] = useState(Object.keys(GEAR_RECIPES)[0]!)
  const [gearId, setGearId] = useState('')
  // An amount belongs to one piece of gear and never moves on to the next.
  const [wanted, setWanted] = useState({ gearId: '', hp: '' })
  const { self, blocked } = state, cargo = self?.cargo, ship = self?.ship
  if (!cargo || !ship) return <UnavailablePanel title={title} eyebrow={eyebrow} state={state} onClose={onClose} />
  const { content, inventory, summary, action, denial, start } = [
    () => craftMode(self, cargo, recipeId, setRecipeId),
    () => repairMode(self, cargo, gearId, setGearId, wanted, setWanted),
    () => upgradeMode(self, cargo),
  ][selected]!()
  const ids = tabIds('bench', selected)
  const module = <PanelColumn>
    {/* Only the server knows which modules a repaired suit brings back. */}
    <MachineJob machine="bench" nameOf={nameOf} work={workOf(ship.bench.job?.recipeId)} requests={requests} state={state}
      claimed={(load, id) => id === SUIT_REPAIR_ID ? undefined : depositGear(load, [crafted(id)])} />
    <div className="bench-modes">
      <Tabs id="bench" label="Bench modes" names={modes} selected={selected} onSelect={setSelected} />
      <div key={selected} role="tabpanel" id={ids.panel} aria-labelledby={ids.tab}>{content}</div>
    </div>
  </PanelColumn>
  return <div className="expedition-ui online-panel">
    <EquipmentTransferDialog wide open title={title} eyebrow={eyebrow} onDismiss={onClose} moduleContent={module} inventoryContent={inventory}
      feedback={<PanelFeedback state={state} />} actions={<>
        <RetryAction requests={requests} state={state} />
        {/* An output that waits is the main action until it is claimed. */}
        <Button variant={ship.bench.output ? 'secondary' : 'mechanical'} unavailable={!!blocked} disabledReason={denial}
          onClick={() => requests.send(...start())}>{action}</Button>
      </>}>{summary}</EquipmentTransferDialog>
  </div>
}

function craftMode(self: OwnState, cargo: CargoView, recipeId: string, onSelect: (id: string) => void): Mode {
  const ingredients = COUNTED_GEAR_INGREDIENTS[recipeId]!, { grams, protection } = GEAR_DEFINITIONS[recipeId]!
  const name = gearName(recipeId), denial = occupied(self, 'bench') ?? missingFor(self, ingredients)
  return {
    content: <PanelSection title="Gear recipe" icon={<WrenchIcon />}>
      <Choices label="Gear recipe" selected={recipeId} onSelect={onSelect} options={Object.keys(GEAR_RECIPES).map(id => {
        const cost = COUNTED_GEAR_INGREDIENTS[id]!, times = enoughFor(self, cost)
        return { id, name: gearName(id), icon: itemIcon(id), detail: costText(cost), value: times ? `Enough for ${times}` : 'Not enough material' }
      })} />
      <IngredientList self={self} ingredients={ingredients} />
      <p>Ingredients that weigh more than the gear leave no byproducts.</p>
    </PanelSection>,
    inventory: <MachineStock self={self} ingredients={denial ? undefined : ingredients} />,
    summary: <>1 × {name} of {grams / 1000} kg in {GEAR_RECIPES[recipeId]!.ticks / 60} s at {BENCH_WATTS / 1000} kW{protection > 0 && ` · ${protection} HP/s protection in a worn suit`}</>,
    action: 'Start gear crafting', denial,
    start: () => [{ kind: 'start-job', machine: 'bench', recipeId, carriedRevision: cargo.revision, shipRevision: self.ship!.revision }, `${name} started.`],
  }
}

const missingHp = (remaining: string) => q.sub(q.decimal(1000), q.decode(remaining))

/** The exact amount to restore, or undefined when the gear cannot take it. An empty field asks for a full repair. */
function repairAmount(text: string, remaining: string) {
  try {
    const amount = q.encode(text.trim() ? q.decimal(Number(text)) : missingHp(remaining))
    validateRepairAmount(amount, remaining)
    return amount
  } catch { return undefined }
}

/** An exact number of HP in words. What two decimals cannot show is rounded down and says so. */
function hpText(hp: q.Exact) {
  const hundredths = hp[0] * 100n / hp[1], text = String(Number(hundredths) / 100)
  return hp[0] * 100n % hp[1] === 0n ? text : hundredths ? `just over ${text}` : 'less than 0.01'
}

function repairMode(self: OwnState, cargo: CargoView, gearId: string, onSelect: (id: string) => void,
  wanted: { readonly gearId: string; readonly hp: string }, onWanted: (wanted: { gearId: string; hp: string }) => void): Mode {
  const all = cargo.gear ?? [], carried = looseGear(cargo).filter(({ definitionId }) => isRepairable(definitionId))
  const whole = ({ remaining }: GearView) => remaining === '1000/1'
  const item = carried.find(({ id }) => id === gearId) ?? carried.find(gear => !whole(gear)) ?? carried[0]
  const worn = all.find(({ location }) => location.kind === 'equipped')
  /** The same numbers as in the equipment panel, which also counts the worn suit. */
  const nameOfGear = ({ id, definitionId }: GearView) =>
    `${gearName(definitionId)} · ${isSuit({ definitionId }) ? 'Suit' : 'Unit'} ${all.filter(gear => gear.definitionId === definitionId).findIndex(gear => gear.id === id) + 1}`
  const fitted = (suit: GearView) => all.filter(({ location }) => location.kind === 'installed' && location.suitId === suit.id).map(({ definitionId }) => gearName(definitionId))
  const hp = item && wanted.gearId === item.id ? wanted.hp : ''
  const amount = item && repairAmount(hp, item.remaining), ingredients = amount && suitRepairIngredients({ amount })
  const denial = !item ? 'You carry nothing to repair.' : whole(item) ? 'This is not damaged.' : !ingredients ? 'Enter more than 0 HP and no more than are missing.'
    : occupied(self, 'bench') ?? missingFor(self, ingredients)
  return {
    content: <PanelSection title="Gear repair" icon={<SuitIcon />}>
      {item ? <>
        <Choices label="Gear to repair" selected={item.id} onSelect={onSelect} options={carried.map(gear => {
          const modules = fitted(gear)
          return { id: gear.id, name: nameOfGear(gear), icon: itemIcon(gear.definitionId), value: isDestroyed(gear) ? 'Destroyed · 0 / 1000 HP' : durabilityText(gear.remaining),
            detail: modules.length ? `With ${modules.join(' and ')}` : isSuit(gear) ? 'No modules' : undefined }
        })} />
        {!whole(item) && <>
          <Field label="HP to restore"><input value={hp} placeholder={`All ${hpText(missingHp(item.remaining))}`} inputMode="decimal" autoComplete="off"
            onChange={event => onWanted({ gearId: item.id, hp: event.target.value })} /></Field>
          {ingredients && <IngredientList self={self} ingredients={ingredients} />}
        </>}
        <p>The bench holds the gear until you claim it.{isSuit(item) && ' Its modules stay in the suit and are not repaired.'}</p>
      </> : <p>You carry no spacesuit or stabilizer. The bench repairs nothing else.</p>}
      {worn && !whole(worn) && <p>Take off the spacesuit that you wear to repair it.</p>}
    </PanelSection>,
    inventory: <MachineStock self={self} ingredients={denial ? undefined : ingredients || undefined} purpose="the repair" />,
    summary: item && amount && <>{nameOfGear(item)}: restores {hpText(q.decode(amount))} HP, to {hpText(q.add(q.decode(item.remaining), q.decode(amount)))} / 1000 HP,
      in {Math.ceil(repairTicks({ amount }) / 60)} s at {BENCH_WATTS / 1000} kW</>,
    action: 'Start repair', denial,
    start: () => [{ kind: 'repair-suit', gearId: item!.id, amount: amount!, carriedRevision: cargo.revision, shipRevision: self.ship!.revision }, 'Repair started.'],
  }
}

function upgradeMode(self: OwnState, cargo: CargoView): Mode {
  const made = self.toolUpgrades ?? [], recipe = nextToolUpgrade(made), cost = recipe?.ingredients ?? {}
  const speed = (work = BASE_MINING_WORK) => `${work / BASE_MINING_WORK} × the starting speed`
  const denial = !recipe ? 'There is no further upgrade.' : Object.entries(cost).some(([id, count]) => (cargo.items[id] ?? 0) < count) ? 'You do not carry enough material.' : undefined
  return {
    content: <PanelSection title="Gathering tool" icon={<UpgradeIcon />} status={`Level ${made.length} of ${TOOL_UPGRADES.length}`}>
      <PanelRows label="Gathering speed">
        <PanelRow icon={itemIcon('gathering-tool')} name="Now" value={speed(TOOL_UPGRADES[made.length - 1]?.workUnitsPerTick)} />
        {recipe && <PanelRow icon={<UpgradeIcon />} name="After the upgrade" value={speed(recipe.workUnitsPerTick)} />}
      </PanelRows>
      {recipe && <PanelRows label="Ingredients">{Object.entries(cost).map(([id, count]) =>
        <PanelRow key={id} icon={itemIcon(id)} name={itemName(id)} detail="Ship storage is not used for this" value={`${count} needed · ${cargo.items[id] ?? 0} carried`} />)}</PanelRows>}
      <p>This is a skill of yours. It works with any gathering tool, and you keep it if you lose the tool.</p>
    </PanelSection>,
    inventory: <CarriedCargo cargo={cargo} takes={denial ? {} : cost} purpose="the upgrade" />,
    summary: recipe && 'Done at once, without energy and without using the bench',
    action: 'Upgrade gathering tool', denial,
    start: () => [{ kind: 'upgrade-tool', recipeId: recipe!.id, carriedRevision: cargo.revision }, 'Gathering tool upgraded.'],
  }
}
