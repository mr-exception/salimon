import { exactCraftingCounts } from './craftingSources.ts'
import { EquipmentTransferDialog } from './ui/EquipmentTransferDialog.tsx'
import * as q from './exact.ts'
import { countedRepairIngredients } from './countedMaintenance.ts'
import { gearName } from './equipment.ts'
import { GEAR_RECIPES, BENCH_WATTS, repairCost } from './gearBench.ts'
import { useState } from 'react'
import { RESOURCE_CATALOG } from './resourceSession.ts'
import { resourceInventoryUsage } from './resourceInventory.ts'
import type { ResourceContainerInteraction } from './resourceContainerInteraction.ts'
import { Button, EquipmentDialog, Progress } from './ui/primitives.tsx'
import type { InterfaceCue } from './audio/interfaceAudio.ts'
import { StatusMessage } from './ui/Feedback.tsx'
import './resourceContainer.css'

export function ResourceContainerPanel({ interaction, onClose, onChange, onCue }: { interaction: ResourceContainerInteraction; onClose: () => void; onChange: () => void; onCue: (cue: InterfaceCue) => void }) {
  const [resourceId, setResourceId] = useState('mineral'), [amount, setAmount] = useState('1000')
  const { session, pending } = interaction, inventory = session.snapshot.inventory
  const bench = interaction.equipment === 'bench'
  const title = interaction.title
  const store = session.snapshot.stores[interaction.storeId]
  const used = resourceInventoryUsage(inventory, RESOURCE_CATALOG, interaction.session.itemCatalog)
  const report = (accepted: boolean, cue: InterfaceCue = 'uiConfirm') => { onCue(accepted ? cue : 'uiReject'); onChange() }
  const review = (direction: 'deposit' | 'withdraw') => report(interaction.review(direction, resourceId, amount))
  const blockedReason = session.error ? 'Saving is blocked. Close and reload to inspect the saved expedition.' : undefined
  const tone = interaction.failed || session.error ? 'error' : pending ? 'pending' : interaction.message ? 'confirmation' : 'neutral'
  if (!store) return <div className="expedition-ui resource-container">
    <EquipmentTransferDialog children={null} open title={title} eyebrow="Scout / Engineering" onDismiss={onClose}
      moduleContent={<BenchTelemetry interaction={interaction} report={report} />}
      inventoryContent={<ul>{Object.entries(inventory.items).map(([id, count]) =>
        <li key={id}>{count} × {session.itemCatalog[id]?.name ?? id}</li>)}</ul>}
      feedback={<StatusMessage priority={tone === 'error' ? 'error' : 'status'}>{session.error || interaction.message}</StatusMessage>} />
  </div>
  const stored = interaction.bufferGrams
  return <div className="expedition-ui resource-container">
    <EquipmentDialog open title={title} eyebrow={bench ? "Scout / Engineering" : "Scout / Cargo bay"} onDismiss={onClose}
      status={<p className={`container-state container-state--${tone}`}>{tone === 'error' ? session.error ? 'Saving blocked · nothing moved' : bench ? 'Action rejected · nothing moved' : 'Transfer rejected · nothing moved' : pending ? 'Pending review · not committed' : tone === 'confirmation' ? bench ? 'Action committed' : 'Transfer committed' : bench ? 'Input transfer · ready' : 'Raw storage · ready'}</p>}
      feedback={<StatusMessage label="Container feedback" priority={tone === 'error' ? 'error' : pending ? 'pending' : tone === 'confirmation' ? 'confirmation' : 'status'}>{session.error || interaction.message || 'Choose a raw resource and amount. Committed transfers save immediately.'}</StatusMessage>}>
    {bench && <BenchTelemetry interaction={interaction} report={report} />}
    <div className="container-capacities">
      <div><strong>Carried</strong><p data-carried-capacity>{used.grams / 1000} / {inventory.capacityGrams / 1000} kg</p><Progress label="Carried weight" value={used.grams} max={inventory.capacityGrams} unit="g" /><small>{used.slots} / {inventory.capacitySlots} slots · {(inventory.capacityGrams - used.grams) / 1000} kg free</small></div>
      <div><strong>{bench ? 'Input buffer · includes reserved' : 'Container'}</strong><p data-container-capacity>{stored / 1000} / {store.capacityGrams / 1000} kg</p><Progress label="Container weight" max={store.capacityGrams} value={stored} unit="g" /><small>{(store.capacityGrams - stored) / 1000} kg free</small></div>
    </div>
    <table><caption className="container-sr-only">Available raw resources</caption><thead><tr><th>Raw resource</th><th>Carried · kg</th><th>{bench ? 'Unreserved · g / kg' : 'Container · kg'}</th></tr></thead><tbody>{Object.entries(RESOURCE_CATALOG).map(([id, entry]) => <tr key={id}><th scope="row">{entry.name}</th><td data-carried-raw={id}>{(session.materialGrams(id)) / 1000}</td><td data-container-raw={id}>{bench ? `${store.quantities[id] ?? 0} g / ${(store.quantities[id] ?? 0) / 1000} kg` : (store.quantities[id] ?? 0) / 1000}</td></tr>)}</tbody></table>
    {(bench) && <p className="container-note">Only unreserved ingredients can be withdrawn. Started jobs cannot be cancelled. Closing the console keeps the world and powered job running; closed tabs make no progress.</p>}
    <form onSubmit={event => { event.preventDefault(); if (pending && !session.error) report(interaction.confirm(), pending.direction === 'deposit' ? 'uiDeposit' : 'uiWithdraw') }}>
      <div className="container-fields"><label>Raw resource<select value={resourceId} onChange={event => { setResourceId(event.target.value); interaction.discard(); onChange() }}>{Object.entries(RESOURCE_CATALOG).map(([id, entry]) => <option key={id} value={id}>{entry.name}</option>)}</select></label>
      <label>Amount in grams<input autoFocus inputMode="numeric" value={amount} onChange={event => { setAmount(event.target.value); interaction.discard(); onChange() }} aria-describedby="container-amount-help" /></label></div>
      <p id="container-amount-help" className="container-note">1,000 g = 1 kg. Enter a positive whole gram amount; requests never transfer a smaller amount automatically.</p>
      {pending ? <div className="container-confirm"><p className="container-note">Pending draft · nothing has moved yet</p><p>{pending.direction === 'deposit' ? 'Deposit' : 'Withdraw'} <strong>{pending.grams} g ({pending.grams / 1000} kg)</strong> of {RESOURCE_CATALOG[pending.resourceId as keyof typeof RESOURCE_CATALOG].name}?</p><div className="container-actions"><Button type="submit" disabledReason={blockedReason}>Confirm {pending.direction}</Button><Button variant="secondary" onClick={() => { interaction.discard(); onChange() }}>Cancel transfer</Button></div></div>
        : <div className="container-actions"><Button disabledReason={blockedReason} onClick={() => review('deposit')}>Review deposit</Button><Button variant="secondary" disabledReason={blockedReason} onClick={() => review('withdraw')}>Review withdrawal</Button></div>}
    </form>
    </EquipmentDialog>
  </div>
}

function BenchTelemetry({interaction,report}:{interaction:ResourceContainerInteraction;report:(accepted:boolean)=>void}) {
 const [recipe,setRecipe]=useState('suit:basic'), [suitId,setSuitId]=useState(''), [repairHp,setRepairHp]=useState('1')
 const {bench:b}=interaction.session.snapshot,r=GEAR_RECIPES[recipe]!,job=b.job
 const suits=interaction.session.snapshot.inventory.equipment!.instances.filter(g=>g.definitionId==='suit:basic'&&g.location.kind==='inventory')
 const { session } = interaction
 const repair = session.wholeCargo ? session.maintenance.repair : undefined
 const tool = session.nextToolUpgrade
 const amount = () => repairHp.includes('/') ? q.encode(q.decode(repairHp)) : q.encode(q.decimal(Number(repairHp)))
 let repairMaterialCost: string | undefined
 if (repair) {
   try {
     const count = countedRepairIngredients(repair, amount())[repair.itemId]
     repairMaterialCost = `${count} × ${session.itemCatalog[repair.itemId]!.name ?? repair.itemId}`
   } catch { /* The command also validates the exact amount. */ }
 }
 const targetTicks = job?.repair ? Math.ceil(repairCost(job.repair) / BENCH_WATTS) : job ? GEAR_RECIPES[job.recipeId]!.ticks : 0
 const direct = session.usesDirectCrafting
 let recipeReason: string | undefined
 let counts: Readonly<Record<string, number>> | undefined
 if (direct) {
   try {
     counts = exactCraftingCounts({ mineral: r.mineral, biomass: r.biomass }, session.itemCatalog)
     if (Object.entries(counts).some(([id, count]) => session.availableCraftingItems(id) < count)) recipeReason = 'Insufficient carried and stored ingredients.'
   } catch { recipeReason = 'This recipe needs an approved whole-item cost.' }
 }
 const reason=interaction.machineBlocked||(job?'One bench job is active.':b.tray?'Claim the output tray first.':undefined)
 return <section aria-label="Gear bench job and output">
  <label>Equipment recipe<select value={recipe} onChange={e=>setRecipe(e.target.value)}>{Object.keys(GEAR_RECIPES).map(id=><option key={id} value={id}>{gearName(id)}</option>)}</select></label>
  {direct ? counts && <ul>{Object.entries(counts).map(([id, count]) => <li key={id}>
    {session.itemCatalog[id]?.name ?? id}: {count} required, {session.availableCraftingItems(id)} available
  </li>)}</ul> : <p>{r.mineral} g mineral + {r.biomass} g biomass · {r.ticks/60} s at {BENCH_WATTS} W</p>}
  <p>Recipe input minus equipment mass is consumed without byproducts.</p>
  <p data-bench-status>{b.tray?'Complete · output ready':job?job.powerPaused?'Paused · insufficient power':'Powered · crafting':'Ready'}</p>
  {job&&<><Progress label="Gear crafting progress" value={targetTicks-job.remainingTicks} max={targetTicks} unit="ticks"/><p>{job.remainingTicks} paid ticks remaining · {job.repair?'Suit repair':gearName(job.recipeId)}</p></>}
  <Button disabledReason={reason || recipeReason} onClick={()=>report(interaction.startBench(recipe))}>Start gear crafting</Button>
  {(!direct || repair) && <fieldset><legend>Repair a carried unequipped spacesuit</legend>
    <label>Spacesuit to repair<select value={suitId} onChange={e=>setSuitId(e.target.value)}><option value="">Choose a suit</option>{suits.map((g,i)=><option key={g.id} value={g.id}>Suit {i+1} · {q.number(q.decode(g.remaining))} / 1000 HP · {g.location.kind}</option>)}</select></label>
    <label>HP to restore<input value={repairHp} onChange={e=>setRepairHp(e.target.value)} inputMode="decimal" /></label>
    <p>{repair ? repairMaterialCost ? `From ${direct ? 'carried inventory and authorized storage' : 'carried inventory'}: ${repairMaterialCost}` : 'Enter a positive HP amount to see the item cost' : '1 g mineral per HP, rounded up'} · 20 HP/s at 2 kW. Modules stay attached unchanged.</p>
    <Button disabledReason={reason||(!suitId?'Choose an unequipped suit.':undefined)} onClick={()=>{try{report(interaction.repairSuit(suitId,amount()))}catch{interaction.failed=true;interaction.message='Enter a positive HP amount or exact fraction.';report(false)}}}>Start suit repair</Button>
  </fieldset>}
  {tool && <fieldset><legend>Gathering tool upgrade</legend>
    <ul>{Object.entries(tool.ingredients).map(([id, count]) => <li key={id}>{count} × {session.itemCatalog[id]!.name ?? id}</li>)}</ul>
    <Button disabledReason={interaction.machineBlocked} onClick={() => report(interaction.upgradeTool(tool.id))}>Upgrade gathering tool</Button>
  </fieldset>}
  <p data-bench-tray>Output tray: {b.tray?b.tray.repair?'Repaired spacesuit':gearName(b.tray.recipeId):'Empty'}</p>
  {b.tray&&<Button disabledReason={interaction.machineBlocked} onClick={()=>report(interaction.claimBench())}>Claim equipment</Button>}
 </section>
}
