import { useState } from 'react'
import { RESOURCE_CATALOG, WHOLE_ITEM_CATALOG } from '../../../core/src/crafting/catalog.ts'
import { exactCraftingCounts } from '../../../core/src/crafting/craftingSources.ts'
import { addCountItem } from '../../../core/src/crafting/resourceInventory.ts'
import { FABRICATOR_RECIPES, FABRICATOR_TICKS, FABRICATOR_WATTS, type FabricatorProductId } from '../../../core/src/crafting/scoutFabricator.ts'
import { EquipmentTransferDialog } from '../ui/EquipmentTransferDialog.tsx'
import { Button } from '../ui/primitives.tsx'
import { CarriedCargo } from './CarriedCargo.tsx'
import { itemName } from './cargo.ts'
import { IngredientList, MachineJob, missingFor, occupied } from './MachineJob.tsx'
import { PanelFeedback, RetryAction, UnavailablePanel, usePanel, type OnlinePanelProps } from './usePanel.tsx'
import '../fabricatorPanel.css'
import '../resourceContainer.css'

const title = 'Fabricator', eyebrow = 'Scout / Manufacturing'
const recipeIds = Object.keys(FABRICATOR_RECIPES) as FabricatorProductId[]

export function OnlineFabricatorPanel({ requests, onClose, onCue }: OnlinePanelProps) {
  const state = usePanel({ requests, onCue })
  const [recipeId, setRecipeId] = useState<FabricatorProductId>(recipeIds[0]!)
  const { self, blocked } = state, cargo = self?.cargo, ship = self?.ship
  if (!cargo || !ship) return <UnavailablePanel title={title} eyebrow={eyebrow} state={state} onClose={onClose} />
  const { materials, grams } = FABRICATOR_RECIPES[recipeId]
  const ingredients = exactCraftingCounts(materials, WHOLE_ITEM_CATALOG)
  const module = <>
    <section className="fabricator-readout" aria-label="Job and output">
      <MachineJob machine="fabricator" nameOf={itemName} requests={requests} state={state}
        claimed={(load, id) => addCountItem(load, id, 1, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG)} />
    </section>
    <section className="fabricator-readout" aria-label="Recipe">
      <label>Recipe<select value={recipeId} onChange={event => setRecipeId(event.target.value as FabricatorProductId)}>
        {recipeIds.map(id => <option key={id} value={id}>{itemName(id)}</option>)}
      </select></label>
      <IngredientList self={self} ingredients={ingredients} />
      <p>Makes 1 × {itemName(recipeId)} of {grams / 1000} kg in {FABRICATOR_TICKS / 60} s at {FABRICATOR_WATTS / 1000} kW.</p>
      <Button unavailable={!!blocked} disabledReason={occupied(self, 'fabricator') ?? missingFor(self, ingredients)}
        onClick={() => requests.send({ kind: 'start-job', machine: 'fabricator', recipeId, carriedRevision: cargo.revision, shipRevision: ship.revision },
          `${itemName(recipeId)} started.`)}>Start fabrication</Button>
    </section>
  </>
  return <div className="expedition-ui online-panel resource-container fabricator-console">
    <EquipmentTransferDialog open title={title} eyebrow={eyebrow} onDismiss={onClose} moduleContent={module} inventoryContent={<CarriedCargo cargo={cargo} />}
      feedback={<PanelFeedback state={state} />} actions={<RetryAction requests={requests} state={state} />}>{null}</EquipmentTransferDialog>
  </div>
}
