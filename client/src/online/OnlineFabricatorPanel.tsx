import { useState } from 'react'
import { RESOURCE_CATALOG, WHOLE_ITEM_CATALOG } from '../../../core/src/crafting/catalog.ts'
import { exactCraftingCounts } from '../../../core/src/crafting/craftingSources.ts'
import { addCountItem } from '../../../core/src/crafting/resourceInventory.ts'
import { FABRICATOR_RECIPES, FABRICATOR_TICKS, FABRICATOR_WATTS, type FabricatorProductId } from '../../../core/src/crafting/scoutFabricator.ts'
import { EquipmentTransferDialog } from '../ui/EquipmentTransferDialog.tsx'
import { WrenchIcon } from '../ui/icons.tsx'
import { itemIcon } from '../ui/itemIcons.tsx'
import { Choices, PanelColumn, PanelSection } from '../ui/panels.tsx'
import { Button } from '../ui/primitives.tsx'
import { itemName } from './cargo.ts'
import { enoughFor, IngredientList, MachineJob, MachineStock, missingFor, occupied } from './MachineJob.tsx'
import { PanelFeedback, RetryAction, UnavailablePanel, usePanel, type OnlinePanelProps } from './usePanel.tsx'

const title = 'Fabricator', eyebrow = 'Scout / Manufacturing'
const work = { seconds: FABRICATOR_TICKS / 60, watts: FABRICATOR_WATTS }
const recipes = (Object.keys(FABRICATOR_RECIPES) as FabricatorProductId[]).map(id =>
  ({ id: id as FabricatorProductId, name: itemName(id), icon: itemIcon(id), grams: FABRICATOR_RECIPES[id].grams, ingredients: exactCraftingCounts(FABRICATOR_RECIPES[id].materials, WHOLE_ITEM_CATALOG) }))

export function OnlineFabricatorPanel({ requests, onClose, onCue }: OnlinePanelProps) {
  const state = usePanel({ requests, onCue })
  const [recipeId, setRecipeId] = useState<FabricatorProductId>(recipes[0]!.id)
  const { self, blocked } = state, cargo = self?.cargo, ship = self?.ship
  if (!cargo || !ship) return <UnavailablePanel title={title} eyebrow={eyebrow} state={state} onClose={onClose} />
  const { name, grams, ingredients } = recipes.find(({ id }) => id === recipeId)!
  const busy = occupied(self, 'fabricator'), missing = missingFor(self, ingredients)
  const module = <PanelColumn>
    <MachineJob machine="fabricator" nameOf={itemName} work={work} requests={requests} state={state}
      claimed={(load, id) => addCountItem(load, id, 1, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG)} />
    <PanelSection title="Recipe" icon={<WrenchIcon />}>
      <Choices label="Recipe" selected={recipeId} onSelect={setRecipeId} options={recipes.map(recipe => {
        const times = enoughFor(self, recipe.ingredients)
        return { ...recipe, detail: Object.entries(recipe.ingredients).map(([id, count]) => `${count} ${itemName(id)}`).join(' and '),
          value: times ? `Enough for ${times}` : 'Not enough material' }
      })} />
      <IngredientList self={self} ingredients={ingredients} />
    </PanelSection>
  </PanelColumn>
  return <div className="expedition-ui online-panel">
    <EquipmentTransferDialog wide open title={title} eyebrow={eyebrow} onDismiss={onClose} moduleContent={module}
      inventoryContent={<MachineStock self={self} ingredients={busy || missing ? undefined : ingredients} />}
      feedback={<PanelFeedback state={state} />} actions={<>
        <RetryAction requests={requests} state={state} />
        {/* An output that waits is the main action until it is claimed. */}
        <Button variant={ship.fabricator.output ? 'secondary' : 'mechanical'} unavailable={!!blocked} disabledReason={busy ?? missing}
          onClick={() => requests.send({ kind: 'start-job', machine: 'fabricator', recipeId, carriedRevision: cargo.revision, shipRevision: ship.revision },
            `${name} started.`)}>Start fabrication</Button>
      </>}>
      1 × {name} of {grams / 1000} kg in {work.seconds} s at {work.watts / 1000} kW
    </EquipmentTransferDialog>
  </div>
}
