---
title: "R1 — Unified item inventory and resource management"
domain: "specifications/inventory"
status: approved-future
---

# R1 — Unified item inventory and resource management

Owner-approved 2026-12-11. Fresh browser expeditions use the R1 whole-item cargo playtest. Future machine and progression contracts below apply as their respective features are implemented. This contract supersedes incompatible raw-resource storage, gathering, crafting and energy-quantity assumptions in older contracts.

## Item and inventory model

All raw resources, components, consumables, tools and equipment are whole countable items with a stable catalog ID, positive integer unit mass in grams, maximum stack size and optional fixed energy yield in joules per item. Inventory quantities are positive integer counts; grams are physical mass only. Derive stack and payload mass from trusted unit mass times count; retain exact mass accounting. Unique equipment has stable instance identity, condition and appropriate nonstacking rules. Shared inventory domain, item transfer operations and UI for all storage locations. No volume limits. Preserve player 12 slots and 10 kg starting capacity. Replace raw-only Resource Container with general-purpose Storage Container, configurable slot and mass limits, retaining the 50 kg starter weight target. The fresh playtest uses twelve slots. General containers accept suits and protection modules; no mandatory specialized drawer/module-storage inventory types. Equipped items retain existing ownership/slot semantics. Preserve separate player and module dialogs.

## Gathering and construction

Finite canonical deposits store whole resource counts and persistent depletion. Gather whole items on completed work cycles, data-driven work per item, tool upgrades reduce work duration; preserve partial work across interruptions without fractional item credit. Stop when next whole item cannot fit slots or weight. Atomic debit/credit and stable source identities. Construction placeholders and upgrades/repairs require item counts; preserve existing manual contribution and repair-kit contracts, no automatic construction sourcing unless separately approved. Catalog masses, deposit counts, mining times, recipes and stack sizes require explicit balancing; examples in discussion are not production values.

Fresh **New Journey** expeditions enable this provisional catalog under [#1101](https://github.com/mr-exception/salimon/issues/1101). These values exercise the loop and remain open for balancing.

| Playtest recipe | Carried inputs | Effect and rationale |
| --- | --- | --- |
| Utility locker | 2 mineral + 1 biomass (2,500 g) | Five seconds of foreground mechanical assembly at one existing-cabin wall mount. The material mix takes 150 rested gathering ticks before travel. The completed locker holds up to 5 kg in two count-item slots. |
| Basic suit repair | 1 mineral per up to 1,000 requested HP | Preserves the existing full-repair material mass, suit identity, exact requested HP and exact power cost. Partial repairs also spend a whole unit, so small repairs have a material tradeoff during the playtest. |
| Gathering tool upgrade | 2 mineral | Increases rested work from 16 to 24 units per tick. A mineral cycle falls from 60 to 40 ticks and biomass from 30 to 20. The earlier 120 ticks of mineral gathering are recovered in six subsequent mineral cycles at the rested pace. Existing partial work remains source-bound. |

See the [locker build contract](../spaceships/scout-and-modular-construction.md#browser-utility-locker-playtest). Recipes in production still reference stable IDs for saved receipts. All three interactions use carried counts and the same expedition revision as the inventory and deposit ledgers.

## Energy Core

Replace 50 kg fuel buffer with five individual unstacked item positions including active conversion item. Accept only catalog items with energy yield. Choose highest total J/item first among waiting eligible items, stable ID/order tie-breaking; do not preempt active conversion. Convert continuously subject to actual generation power and reserve headroom, preserve progress at full reserve; waiting untouched items withdrawable, active item cannot be withdrawn. Track remaining yield and exact funded generation, consume physical item once, no duplication or free energy. Active-item mass treatment must conserve mass and reconcile the existing conversion contract; specify precise accounting before implementation. Queue capacity independently upgradeable. Preserve power network, protected reserves, wear and offline authority.

## Fabricator and Gear Crafting Bench

Remove independent raw input buffers and user-managed reserved storage. At job start source recipe counts from initiating player's inventory first, then authorized containers aboard the same ship, deterministically across multiple containers; show available totals and reject insufficient materials atomically. No cross-ship or unauthorized sourcing. Deduct all inputs once on start; committed ingredients are job-internal mass-bearing state, not accessible inventory or a deposit buffer. Preserve one active job and existing output tray/explicit claim, pause on power shortage, resume without duplicating progress, powered jobs continue offline in authoritative target. Existing cancellation policy remains unless separately changed. Apply same sourcing to Gear Crafting Bench; preserve its equipment/repair-specific requirements. Container sourcing must validate permissions, revision and ship identity at commit.

## Validation

Validate backend/client compatibility and concurrent transfers, crafting, source depletion, mixed stacks, queue conversion/withdrawal, partial conversion, power interruption, offline replay, mass and energy conservation. Derive equivalent unit yields for the chosen catalog and validate progression before using predecessor J/kg or J/g ratings as a tuning input. Final catalog balance remains open. The fresh playtest values below were approved for initial use.

### Deferred legacy compatibility

The owner deferred legacy-save compatibility, migration and old-data recovery until explicitly requested after public launch. This work is outside [#1100](https://github.com/mr-exception/salimon/issues/1100) and [#1101](https://github.com/mr-exception/salimon/issues/1101), including source migration. Validate the counted format using fresh isolated expeditions. Existing save bytes remain intact when the current reader rejects an earlier format. Any future migration must preserve original save bytes until verified success, conserve exact mass and reject unsupported states. Legacy gram balances may not divide by chosen unit masses, so a future policy must account for any remainder without silently rounding, discarding, minting or creating fractional gameplay items.

### Isolated foundation

The [item ledger](../../../client/src/itemInventory/ledger.ts) validates caller-supplied catalog definitions and models shared stock and instance transfers with exact mass, packed stack slot accounting, permissions and optimistic revisions. The isolated ledger serializes operations in one process. A durable adapter must validate permissions and revisions inside the atomic write. The standalone fixture uses this ledger for stock and loose instances. The browser uses the existing expedition transaction and equipment ownership model for shared cargo.

The existing [synthetic legacy preflight](../../../client/src/itemInventory/legacyPreflight.ts) only reads fixture bytes. Its schema requires canonical nonnegative base-10 integer strings for grams. It reports exact quotients and residuals and flags active conversion as unresolved. It is historical fixture evidence for the deferred work.

The [Core inventory fixture](../../../core/test/item-inventory/fixture.mts) reuses the ledger with separate MongoDB location records and one aggregate revision. It checks trusted fixture principals against stored location permissions inside a snapshot transaction and commits both records with the revision using majority writes. A retry with an already committed revision is rejected as stale. This validates the isolated persistence invariant. Production authority, operation receipts, recovery from ambiguous commit and catalog tuning remain open.

### Fresh browser inventory playtest

The normal **New journey** menu starts with the [trusted whole-item catalog](../../../client/src/resourceCatalog.ts). Mineral is 1,000 g with five per stack. Biomass is 500 g with ten per stack. The player has twelve slots and 10 kg. Scout Storage has twelve shared slots and 50 kg, including stored equipment and its attached module mass. Ten full material stacks reach 50 kg, with the additional slots available to lighter mixed cargo. Equipment keeps its existing identity, durability, weight and installation rules.

[Expedition transactions](../../../client/src/resourceLedger.ts) commit both cargo locations, source depletion and machine material accounting with the same revision. Gathering awards one whole item per work cycle without fractional credit. The provisional work catalog keeps the existing 60 base ticks per mineral and 30 per biomass independently of unit mass. Work remains source-bound between attempts. Fresh authored deposits start with 60 mineral or 30 biomass. Fresh procedural deposits take the whole-item portion of the provisional generator distribution, with the same canonical placement and identity. The count is the initial stock and remaining counts are persisted. Derive grams only for mass accounting and existing render/machine boundaries. Source counts, cycle times, tool progression and recipe balance remain open. The [built browser check](../../../client/tests/inventory-expedition.spec.ts) starts from the real menu, gathers, walks to Scout Storage, transfers between its separate surfaces and verifies failed-write behavior and reload.

The existing Core, Fabricator and bench still use their gram-based machine buffers, with whole units admitted from player cargo. A machine can return amounts divisible by the item mass. Unspent remainders stay in the machine under its existing rules. This preserves Core energy rates, conversion order, reserve and powered job behavior. The future R1 Core queue, sourcing, energy balance and machine design have their own qualification. The fresh playtest does not introduce legacy-save conversion.
