import { useEffect, type ReactNode } from 'react'
import { RESOURCE_CATALOG, WHOLE_ITEM_CATALOG } from '../../../core/src/crafting/catalog.ts'
import { resourceInventoryUsage, type ResourceInventory } from '../../../core/src/crafting/resourceInventory.ts'
import type { Machine, OwnState } from './panelServer.ts'
import { StatusMessage } from '../ui/Feedback.tsx'
import { BoxIcon, StatusIcon } from '../ui/icons.tsx'
import { itemIcon } from '../ui/itemIcons.tsx'
import { PanelRow, PanelRows, PanelSection } from '../ui/panels.tsx'
import { Button, Progress } from '../ui/primitives.tsx'
import { CarriedCargo } from './CarriedCargo.tsx'
import { denialOf, inventoryOf, itemName } from './cargo.ts'
import type { PanelState, ShipRequests } from './shipRequests.ts'

type Ingredients = Readonly<Record<string, number>>

/** Whole items that a job may use: the character's own load, then the ship's storage that is in use. */
const sources = ({ cargo, ship }: OwnState, id: string) => ({ carried: cargo?.items[id] ?? 0, stored: ship?.stock[id] ?? 0 })
const available = (self: OwnState, id: string) => {
  const { carried, stored } = sources(self, id)
  return carried + stored
}

/** How many times the ingredients are there. */
export const enoughFor = (self: OwnState, ingredients: Ingredients) =>
  Math.min(...Object.entries(ingredients).map(([id, count]) => Math.floor(available(self, id) / count)))

export const missingFor = (self: OwnState, ingredients: Ingredients) =>
  enoughFor(self, ingredients) ? undefined : 'Not enough carried and stored ingredients.'

/** What a job takes, beside what there is and where. */
export const IngredientList = ({ self, ingredients }: { self: OwnState; ingredients: Ingredients }) =>
  <PanelRows label="Ingredients">{Object.entries(ingredients).map(([id, count]) => {
    const { carried, stored } = sources(self, id)
    return <PanelRow key={id} icon={itemIcon(id)} name={itemName(id)} detail={`${carried} carried · ${stored} in ship storage`}
      value={`${count} needed · ${carried + stored} available`} />
  })}</PanelRows>

/** Why nothing new can start in a machine. */
export function occupied(self: OwnState, machine: Machine) {
  const { job, output } = self.ship![machine]
  return job ? 'One job is active.' : output ? 'Claim the output first.' : undefined
}

/** The inventory side of a machine that also draws from the ship's storage. With `ingredients` it marks what a job would take
 * from each, in Core's order: what the character carries goes first. */
export function MachineStock({ self, ingredients, purpose = 'the chosen recipe' }: { self: OwnState; ingredients?: Ingredients | undefined; purpose?: string }) {
  const { cargo, ship } = self
  if (!cargo || !ship) return null
  const needs = Object.entries(ingredients ?? {}).map(([id, count]) => [id, count, Math.min(count, sources(self, id).carried)] as const)
  const fromShip = Object.fromEntries(needs.map(([id, count, carried]) => [id, count - carried])), stock = Object.entries(ship.stock)
  return <>
    <CarriedCargo cargo={cargo} purpose={purpose} takes={Object.fromEntries(needs.map(([id, , carried]) => [id, carried]))} />
    <PanelSection title="Ship storage" icon={<BoxIcon />} status="Used after what you carry">
      {stock.length ? <PanelRows label="Stock for jobs">{stock.map(([id, count]) =>
        <PanelRow key={id} icon={itemIcon(id)} name={itemName(id)} detail={fromShip[id] ? `${fromShip[id]} for ${purpose}` : undefined} value={`×${count}`} />)}</PanelRows>
        : <p>There is nothing that a job could use.</p>}
    </PanelSection>
  </>
}

/** The one job and output of a machine, as the server last showed them. */
export function MachineJob({ machine, nameOf, work, claimed, requests, state }: {
  machine: Machine
  nameOf: (recipeId: string) => string
  /** The whole powered work of a job, where the recipe alone tells it. */
  work?: { readonly seconds: number; readonly watts: number } | undefined
  /** The load with the output in it, or undefined when the panel cannot tell what the output holds. */
  claimed: (inventory: ResourceInventory, recipeId: string) => ResourceInventory | undefined
  requests: ShipRequests
  state: PanelState
}): ReactNode {
  const { self, blocked } = state, cargo = self?.cargo, ship = self?.ship
  const outputId = ship?.[machine].output?.jobId
  // The output goes with its button. The focus returns to the dialog.
  useEffect(() => { if (document.activeElement === document.body) document.querySelector<HTMLElement>('dialog[open]')?.focus({ preventScroll: true }) }, [outputId])
  if (!cargo || !ship) return null
  const { job, output } = ship[machine]
  const full = output && denialOf(() => {
    const load = claimed(inventoryOf(cargo), output.recipeId)
    if (load) resourceInventoryUsage(load, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG)
  })
  return <PanelSection title="Job and output" icon={<StatusIcon />}>
    <StatusMessage label="Machine status" priority={job?.paused ? 'error' : 'status'}>
      {output ? 'Complete · output ready to collect' : job ? job.paused ? 'Paused · not enough energy' : 'Working' : 'Ready · no job and no output'}
    </StatusMessage>
    {job && <>
      <Progress label={nameOf(job.recipeId)} value={Math.floor(job.progress * 100)} max={100} unit="%" />
      {(work || job.paused) && <p>{work && `${Math.floor(job.progress * work.seconds)} of ${work.seconds} s of work done at ${work.watts / 1000} kW. `}
        {job.paused && 'It goes on from here once there is energy.'}</p>}
    </>}
    {output && <PanelRows label="Output">
      <PanelRow icon={itemIcon(output.recipeId)} name={nameOf(output.recipeId)} detail="Stays here until you claim it">
        <Button variant="mechanical" unavailable={!!blocked} disabledReason={full} onClick={() => requests.send({ kind: 'claim-output', machine, jobId: output.jobId,
          carriedRevision: cargo.revision, shipRevision: ship.revision }, `${nameOf(output.recipeId)} moved to your inventory.`)}>Claim output</Button>
      </PanelRow>
    </PanelRows>}
  </PanelSection>
}
