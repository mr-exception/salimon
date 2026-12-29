---
title: "R1 — Unified item inventory and resource management"
domain: "specifications/inventory"
status: approved-future
---

# R1 — Unified item inventory and resource management

Owner-approved 2026-12-11. R1 governs the shipped live inventory and machine interactions and fresh local browser expeditions; local playtest balance and live approved balance remain separate. Future progression contracts apply as their respective features are implemented. This contract supersedes incompatible raw-resource storage, gathering, crafting and energy-quantity assumptions in older contracts.

## Item and inventory model

All raw resources, components, consumables, tools and equipment are whole countable items with a stable catalog ID, positive integer unit mass in grams, maximum stack size and optional fixed energy yield in joules per item. Inventory quantities are positive integer counts; grams are physical mass only. Derive stack and payload mass from trusted unit mass times count; retain exact mass accounting. Unique equipment has stable instance identity, condition and appropriate nonstacking rules. Shared inventory domain, item transfer operations and UI for all storage locations. No volume limits. Preserve player 12 slots and 10 kg starting capacity. Replace raw-only Resource Container with general-purpose Storage Container, configurable slot and mass limits, retaining the 50 kg starter weight target. The fresh playtest uses twelve slots. General containers accept suits and protection modules; no mandatory specialized drawer/module-storage inventory types. Equipped items retain existing ownership/slot semantics. Preserve separate titled player and module surfaces within the shared equipment-transfer dialog and focus boundary, as specified by the [HUD/UI layout guide](../experience/hud-ui-style-guide.md#owner-approved-stasis-pod-reference-and-shared-layout-direction-2026-12-29). This is layout only: keep R1 item custody and confirmation rules.

Stackable inventory commands (gather, store, withdraw, loot, drop, trade, craft contributions and fuel loading) use item IDs and whole counts, or a specific fuel position; unique equipment uses stable instance IDs. A quantity input is an item count, not kg or grams. Mass readouts may use kg with gram precision and must never be converted into a fractional item credit. Live protocol and catalog ownership are described in [online panel status](../../implementation/current-client-status.md#online-ship-and-inventory-panels).

Players exchange items under the [direct trading contract](../multiplayer/multiplayer-and-npc-interaction.md#direct-trading-approved-2026-12-27), with the limits of this model.

## Gathering and construction

Finite canonical deposits store whole resource counts and persistent depletion. Gather whole items on completed work cycles, data-driven work per item, tool upgrades reduce work duration; preserve partial work across interruptions without fractional item credit. Stop when next whole item cannot fit slots or weight. Atomic debit/credit and stable source identities. Construction placeholders and upgrades/repairs require item counts; preserve existing manual contribution and repair-kit contracts, no automatic construction sourcing unless separately approved. Catalog masses, deposit counts, mining times, recipes and stack sizes require explicit balancing; examples in discussion are not production values.

Fresh **New Journey** expeditions enable this provisional catalog under [#1101](https://github.com/mr-exception/salimon/issues/1101). These values exercise the loop and remain open for balancing.

| Playtest recipe | Carried inputs | Effect and rationale |
| --- | --- | --- |
| Utility locker | 2 mineral + 1 biomass (2,500 g) | Five seconds of foreground mechanical assembly at one existing-cabin wall mount. The material mix takes 150 rested gathering ticks before travel. The completed locker holds up to 5 kg in two count-item slots. |
| Basic suit repair, also for a [stabilizer](../navigation/flight-physics-and-power.md#stabilizers-approved-2026-12-25) | 1 mineral per up to 1,000 requested HP | Preserves the existing full-repair material mass, suit identity, exact requested HP and exact power cost. Partial repairs also spend a whole unit, so small repairs have a material tradeoff during the playtest. |
| Gathering tool upgrade | 2 mineral | Increases rested work from 16 to 24 units per tick. A mineral cycle falls from 60 to 40 ticks and biomass from 30 to 20. The earlier 120 ticks of mineral gathering are recovered in six subsequent mineral cycles at the rested pace. Existing partial work remains source-bound. |

### Gathering tool as an item

**Owner-approved 2026-12-28 ([#1360](https://github.com/mr-exception/salimon/issues/1360)).** These values follow the existing items and recipes and add no new pace. They hold in the live world only. The local development game keeps its implicit tool.

| Question | Rule |
| --- | --- |
| Item | `gathering-tool`, 1 kg, a counted item that never stacks. It has no condition and no identity of its own. |
| In hand | A tool in hand stays part of the load and keeps its slot and mass. |
| First tool | Every character gets one tool when it first enters the world, once ever. |
| Characters from before | They get theirs in the same way, at their first entry after the update. No separate migration runs. If a full load has no room, the tool stays owed until a later entry finds room. |
| Loss | It is stored, dropped, traded and looted like any other item. Unsafe logout, Stasis Transfer and death leave it in the loot. Nothing replaces it by itself. |
| New tool | The Fabricator makes one from 1 mineral, in the time and with the power of its other recipes. |
| Upgrade | What the upgrade recipe gives is learned by the character. It works with every tool, does not travel with one, and cannot be traded. The approved pace of 16 and 24 units per tick is unchanged. |

A character without a tool and without mineral cannot gather the material for a new one. It can take or trade for a tool or a mineral, for example from its own Scout Storage, from another player or from a wreck. There is no slower gathering by hand, because that would be a new balance value for the owner to decide.

See the [locker build contract](../spaceships/scout-and-modular-construction.md#browser-utility-locker-playtest). Recipes in production still reference stable IDs for saved receipts. All three interactions use carried counts and the same expedition revision as the inventory and deposit ledgers.

## Energy Core

Replace 50 kg fuel buffer with five individual unstacked item positions including active conversion item. Accept only catalog items with energy yield. Choose highest total J/item first among waiting eligible items, stable ID/order tie-breaking; do not preempt active conversion. Convert continuously subject to actual generation power and reserve headroom, preserve progress at full reserve; waiting untouched items withdrawable, active item cannot be withdrawn. Track remaining yield and exact funded generation, consume physical item once, no duplication or free energy. For the interim browser playtest, keep the full active item mass in ship payload until conversion completes. Account for energy already generated by the active item separately from energy attributed to completed items. On completion, retire the whole item once and transfer its delivered energy to the completed ledger. The ship uses its existing payload-to-mass calculation. Queue capacity independently upgradeable. Preserve power network, protected reserves, wear and offline authority.

## Fabricator and Gear Crafting Bench

Remove independent raw input buffers and user-managed reserved storage. At job start source recipe counts from initiating player's inventory first, then authorized containers aboard the same ship, deterministically across multiple containers; show available totals and reject insufficient materials atomically. No cross-ship or unauthorized sourcing. Deduct all inputs once on start; committed ingredients are job-internal mass-bearing state, not accessible inventory or a deposit buffer. Preserve one active job and existing output tray/explicit claim, pause on power shortage, resume without duplicating progress, powered jobs continue while the player is disconnected and the authority is healthy. Existing cancellation policy remains unless separately changed. Apply same sourcing to Gear Crafting Bench; preserve its equipment/repair-specific requirements. Container sourcing must validate permissions, revision and ship identity at commit.

### #1102 browser machine playtest

Fresh New Journey uses five counted fuel positions. The 10 kW browser generation cap and starter reserve remain at their existing settings. Interim yields derive directly from the signed-off mass-based rates and current whole-item masses: 500,000 J/mineral and 1,000,000 J/biomass. These are continuity values for the browser playtest. The live world uses the [approved yields](../navigation/flight-physics-and-power.md#approved-starter-scout-balance-2026-12-23). A full reserve pauses without banking unused work. Waiting fuel remains withdrawable; an item becomes active when it first delivers energy.

The fresh crafting route counts carried items and eligible same-ship stock from Scout Storage and the installed utility locker. It sources carried stock first and reserves the entire recipe atomically. Ingredient buffers are absent in this route. The Fabricator retains its approved marker recipe. The Gear Bench uses the following provisional whole-item catalog for every craft. Existing craft times, 2 kW paid advancement, and explicit tray claims carry forward.

| Gear Bench craft | Mineral | Biomass | Time | Bench energy |
| --- | ---: | ---: | ---: | ---: |
| Temperature and Poison Tier 1 | 1 | 1 | 15 s | 30 kJ |
| Radiation Tier 1 | 1 | 0 | 15 s | 30 kJ |
| All Tier 2 modules | 2 | 1 | 30 s | 60 kJ |
| All Tier 3 modules | 3 | 2 | 60 s | 120 kJ |
| Basic suit | 2 | 2 | 60 s | 120 kJ |

These costs round each positive predecessor ingredient to the next whole unit where necessary. This keeps each ingredient's role and preserves increasing material and power demand across module tiers. At the current rested mining pace, the Tier 1 material work is 60–90 ticks, Tier 2 is 150, and Tier 3 is 240, before travel. The bench counts the entire committed input as job mass, then transfers only the equipment's declared mass to the tray. The difference is consumed without byproducts. The counted catalog defines the costs of persisted receipts for this playtest. Future rebalance needs distinct recipe identity or explicit preservation of existing receipt costs. Earlier bench-buffer saves continue interpreting receipts under their original costs.

The [#1101](https://github.com/mr-exception/salimon/issues/1101) suit repair recipe uses the same authorized stock selection and preserves exact HP restoration, suit identity and power requirements. Browser reload restores committed progress and the foreground clock can replay deterministic batches. The historical local playtest advances only on its foreground clock; live powered jobs advance while the player is absent and the authority is healthy, not through an authority outage.

Core and the browser share the [recipes and repair costs](../../../core/src/crafting/gear-recipes.ts). The [ship machine rules](../../../core/src/ship/machines.ts) advance one ship's Core, Fabricator and Gear Bench by one paid tick and settle fuel, start, claim and suit repair requests without changing total mass. The [live region](../../architecture/backend/backend-architecture.md#live-ship-machines) runs these rules for every ship. Core's [bench](../../../core/src/crafting/gear-bench.ts) holds a suit under repair and finished gear itself, because the machine and the character are separate custody on the server. A [parity test](../../../client/src/shipMachines.test.ts) compares both sides tick by tick.

### Authoritative offline qualification remaining

The [fenced flight fixture](../../../core/test/flight-program/offline.mts) commits one verified clock tick at a time. It uses its own fuel and fabrication records, with no persisted Gear Bench or counted recipe custody. The [checkpoint fixture](../../../core/src/checkpoint-qualification/region.ts) reanchors at the last verified tick during recovery. To qualify the counted machines against elapsed time, the authority needs a verified ship snapshot binding the counted inventory, fuel positions, job and tray receipts to one tick and power ledger. It must reconcile the browser's conversion-before-draw sequence with the authoritative ledger's draw-before-generation order and protected/flight reservations, and commit the conversion and funded work with that tick under the same owner fence. Follow the [backend catch-up and publication contract](../../architecture/backend/backend-persistence-recovery.md#6-crash-recovery-state-machine), including replay after restart and rejection of duplicate, stale or failed writes. This integration remains part of [#1102](https://github.com/mr-exception/salimon/issues/1102).

The [counted machine settlement adapter](../../../client/src/countedMachineSettlement.ts) proposes one next-tick snapshot for a Scout against trusted catalog, source and store definitions. It uses the shared power ledger's draw-before-generation order and treats Fabricator and Gear Bench as whole-tick ordinary loads. The same counted fuel and job transitions apply the grants, and material custody is validated before and after.

The [disposable counted-machine fixture](../../../core/test/counted-machines/counted-machines.test.mts) publishes the resulting snapshot and power receipts atomically under the existing checkpoint fence. It compares a bounded batch from an active authority clock with single-tick publication, including across a client disconnect. It tests rollback, stale owner rejection, restart from committed state, and retries of the existing tray claim operations. Jobs enter the fixture already reserved. Tray claims commit a receipt keyed by region, ship and stable operation ID in the same transaction as the counted snapshot change. The receipt binds the machine, job and expected revision to the committed revision, verified tick and owner fence. A matching retry can recover that result after reconnect or restart, and conflicting reuse or failed publication changes neither inventory nor receipts. This disposable qualification retains the receipts for the lifetime of the fixture.

The internal [ship command composition](../../../core/src/ship/fabricator-boundary.ts) can load an explicitly provisioned counted Core from the acting character and return untouched fuel to that character. It requires a separate trusted Core interaction check and the current settled clock. The queue, carried inventory and slot-bound receipt commit together. The [fenced tick](../../../core/src/ship/fabricator-settlement.ts) settles counted fuel and a funded Fabricator job in draw-before-generation order. The fuel snapshot pins the playtest J/item catalog and records a separate generation rate. Fuel progress, completed item counts, retired mass per tick, power and Fabricator custody commit together. A verified clock rebind carries fuel progress forward without conversion during downtime. Gear Bench equipment custody, other simultaneous loads and production authority composition remain open.

**Prototype authority outages ([owner decision, December 16](https://github.com/mr-exception/salimon/issues/1102#issuecomment-7783507385)).** Pause counted machine work during a server outage and resume from the last committed machine state. No fuel conversion, energy settlement, or job progress accrues for downtime. An absent player does not pause eligible machine work while the authority clock is healthy.

The disposable fixture leaves the shared region recovery and flight epoch unchanged. It binds the recovered fenced clock anchor to the durable machine tick in a transaction. That transaction only records the binding. Fuel, power, inventory, jobs, trays, tick receipts, and claim receipts retain their committed values. Direct settlement across an unbound gap still fails closed. Only subsequent live tick increments advance the machine sequence and settle its funded work. Tests cut the owner process after publication at tick 300, with machine custody both aligned and one tick behind. The successor restores exact custody, returns the prior claim receipt to a matching retry, and advances one paid tick even with no player connected.

Outage catch-up still needs a durable, versioned authority record binding the digests of the verified region checkpoint and counted snapshot, a reconciled committed-operation watermark, and an exact epoch range to the authoritative versions and inputs for every intervening tick. Check that evidence and apply it atomically under the current verified fence; qualify restart equivalence and rejection of missing, stale, gapped, conflicting or unbound evidence. The synthetic track checkpoint contains a tick, fixture catalog tag and capture timestamp. Those fields do not attest missed inputs or the target epoch, and the tray claim receipts do not supply a committed-operation sequence. The [persistence contract](../../architecture/backend/backend-persistence-recovery.md#3-periodic-checkpoint-publication) requires a real committed-sequence barrier, and [epoch time-source and clock health policy](../../architecture/backend/backend-persistence-recovery.md#11-implementation-decisions-still-open) remain open. Recovery of other operation histories, production command admission and production receipt retention also remain open.

## Validation

Validate backend/client compatibility and concurrent transfers, crafting, source depletion, mixed stacks, queue conversion/withdrawal, partial conversion, power interruption, offline replay, mass and energy conservation. Derive equivalent unit yields for the chosen catalog and validate progression before using predecessor J/kg or J/g ratings as a tuning input. Final catalog balance remains open. The fresh playtest values below were approved for initial use.

### Deferred legacy compatibility

The owner deferred legacy local-save format conversion until explicitly requested. The [approved B8 cutover](../../architecture/backend/backend-authentication.md#roadmap-and-isolation) is a fresh start: do not import local saves, inventory or character/ship progress into authoritative gameplay. This work is outside [#1100](https://github.com/mr-exception/salimon/issues/1100) and [#1101](https://github.com/mr-exception/salimon/issues/1101), including source migration. Validate the counted format using fresh isolated expeditions. Existing save bytes remain intact when the current reader rejects an earlier format. Any future migration must preserve original save bytes until verified success, conserve exact mass and reject unsupported states. Legacy gram balances may not divide by chosen unit masses, so a future policy must account for any remainder without silently rounding, discarding, minting or creating fractional gameplay items.

### Isolated foundation

The [item ledger](../../../client/src/itemInventory/ledger.ts) validates caller-supplied catalog definitions and models shared stock and instance transfers with exact mass, packed stack slot accounting, permissions and optimistic revisions. The isolated ledger serializes operations in one process. A durable adapter must validate permissions and revisions inside the atomic write. The standalone fixture uses this ledger for stock and loose instances. The browser uses the existing expedition transaction and equipment ownership model for shared cargo.

The existing [synthetic legacy preflight](../../../client/src/itemInventory/legacyPreflight.ts) only reads fixture bytes. Its schema requires canonical nonnegative base-10 integer strings for grams. It reports exact quotients and residuals and flags active conversion as unresolved. It is historical fixture evidence for the deferred work.

The [Core inventory fixture](../../../core/test/item-inventory/fixture.mts) reuses the ledger with separate MongoDB location records and one aggregate revision. It checks trusted fixture principals against stored location permissions inside a snapshot transaction and commits both records with the revision using majority writes. A retry with an already committed revision is rejected as stale. This validates the isolated persistence invariant. Production authority, operation receipts, recovery from ambiguous commit and catalog tuning remain open.

### Fresh browser inventory playtest

The normal **New journey** menu starts with the [trusted whole-item catalog](../../../client/src/resourceCatalog.ts). Mineral is 1,000 g with five per stack. Biomass is 500 g with ten per stack. The player has twelve slots and 10 kg. Scout Storage has twelve shared slots and 50 kg, including stored equipment and its attached module mass. Ten full material stacks reach 50 kg, with the additional slots available to lighter mixed cargo. Equipment keeps its existing identity, durability, weight and installation rules.

[Expedition transactions](../../../client/src/resourceLedger.ts) commit both cargo locations, source depletion and machine material accounting with the same revision. Gathering awards one whole item per work cycle without fractional credit. The provisional work catalog keeps the existing 60 base ticks per mineral and 30 per biomass independently of unit mass. Work remains source-bound between attempts. Fresh authored deposits start with 60 mineral or 30 biomass. Fresh procedural deposits take the whole-item portion of the provisional generator distribution, with the same canonical placement and identity. The count is the initial stock and remaining counts are persisted. Derive grams only for mass accounting and existing render/machine boundaries. Source counts, cycle times, tool progression and recipe balance remain open. The [built browser check](../../../client/tests/inventory-expedition.spec.ts) starts from the real menu, gathers, walks to Scout Storage, transfers between its separate surfaces and verifies failed-write behavior and reload.

Earlier saves retain the predecessor machine paths. Fresh journeys use the [counted machine playtest](#1102-browser-machine-playtest). Final energy balance and authoritative offline work have their own qualification. This playtest does not introduce legacy-save conversion.

### D1 possessions in the shared domain

The [possessions module](../../../core/src/crafting/possessions.ts) treats every carried item alike. Unsafe logout, Stasis Transfer and death move all counted items and equipment into the recoverable loot; safe logout keeps them. The former character-bound protected catalog (#1165) has been removed. Its production catalog was always empty, so no stored items need migration.

Under the owner-approved [D1.7 revision](../characters/character-lifecycle-d1.md#d17--primary-items), all physical items use R1 inventory and transferable custody, including rare, unique and main-mission items. Use stable nonstacking instance identity where applicable. Before live delivery, verify exact custody, ordinary mass/slot limits, and contested loot without duplication in the integrated game.

[D2](../characters/loot-wreck-recovery-d2.md) governs public recovery of
all recoverable dropped items and wreck contents. Apply the recipient's R1 stack,
slot and mass limits to each recovery transaction.
