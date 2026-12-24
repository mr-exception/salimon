import type { ReactNode } from 'react'
import { RESOURCE_CATALOG, WHOLE_ITEM_CATALOG } from '../../../core/src/crafting/catalog.ts'
import { resourceInventoryUsage, type ResourceInventory } from '../../../core/src/crafting/resourceInventory.ts'
import type { Machine, OwnState } from './panelServer.ts'
import { StatusMessage } from '../ui/Feedback.tsx'
import { Button, Progress } from '../ui/primitives.tsx'
import { denialOf, inventoryOf, itemName } from './cargo.ts'
import type { PanelState, ShipRequests } from './shipRequests.ts'

type Ingredients = Readonly<Record<string, number>>

/** Whole items that a job may use: the character's own load, then the ship's storage while that is in use. */
export const available = ({ cargo, ship }: OwnState, id: string) =>
  (cargo?.items[id] ?? 0) + (ship && !ship.modules.storage.upgrading ? ship.stock[id] ?? 0 : 0)

export const missingFor = (self: OwnState, ingredients: Ingredients) =>
  Object.entries(ingredients).some(([id, count]) => available(self, id) < count) ? 'Not enough carried and stored ingredients.' : undefined

/** What a job takes, beside what there is. */
export const IngredientList = ({ self, ingredients }: { self: OwnState; ingredients: Ingredients }) =>
  <ul className="online-stock" aria-label="Ingredients">{Object.entries(ingredients).map(([id, count]) =>
    <li key={id}><span>{itemName(id)}</span><span>{count} needed · {available(self, id)} available</span></li>)}</ul>

/** Why nothing new can start in a machine. */
export function occupied(self: OwnState, machine: Machine) {
  const { job, output } = self.ship![machine]
  return job ? 'One job is active.' : output ? 'Claim the output first.' : undefined
}

/** The one job and output of a machine, as the server last showed them. */
export function MachineJob({ machine, nameOf, claimed, requests, state }: {
  machine: Machine
  nameOf: (recipeId: string) => string
  /** The load with the output in it, or undefined when the panel cannot tell what the output holds. */
  claimed: (inventory: ResourceInventory, recipeId: string) => ResourceInventory | undefined
  requests: ShipRequests
  state: PanelState
}): ReactNode {
  const { self, blocked } = state, cargo = self?.cargo, ship = self?.ship
  if (!cargo || !ship) return null
  const { job, output } = ship[machine]
  const full = output && denialOf(() => {
    const load = claimed(inventoryOf(cargo), output.recipeId)
    if (load) resourceInventoryUsage(load, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG)
  })
  return <>
    <StatusMessage label="Machine status" priority={job?.paused ? 'error' : 'status'}>
      {output ? 'Complete · output ready to collect' : job ? job.paused ? 'Paused · not enough energy' : 'Working' : 'Ready'}
    </StatusMessage>
    {job && <Progress label={nameOf(job.recipeId)} value={Math.floor(job.progress * 100)} max={100} unit="%" />}
    {output && <div className="fabricator-claim">
      <strong>{nameOf(output.recipeId)}</strong>
      <Button unavailable={!!blocked} disabledReason={full} onClick={() => requests.send({ kind: 'claim-output', machine, jobId: output.jobId,
        carriedRevision: cargo.revision, shipRevision: ship.revision }, `${nameOf(output.recipeId)} moved to your inventory.`)}>Claim output</Button>
    </div>}
  </>
}
