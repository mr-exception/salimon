---
title: "Unified weight-based inventory, gathering and ship processing — top-down 2D"
domain: "specifications/inventory"
status: mixed-contract
---

# Unified weight-based inventory, gathering and ship processing — top-down 2D

> **R1 approved future target:** [Unified item inventory](unified-item-inventory.md) supersedes conflicting raw-gram quantities, raw-only storage, machine input buffers, gathering and per-mass fuel-yield assumptions. Retain compatible physical mass, power, ownership and delivered predecessor contracts.

**Historical status (2026-11-05):** the owner-approved weight-only revision replaced the prior dual 10 kg / 10 L design. At that point the browser used grams and one weight limit, with generic count-item registration, atomic add/remove and unified field inventory. Equipment UI and machine transfer panels were still pending.

**Fresh browser journeys:** [R1 whole-item cargo](unified-item-inventory.md#fresh-browser-inventory-playtest) governs gathering and Scout Storage. The HUD reports the remaining deposit count and next whole-item work cycle. The gram-based gathering and raw-only storage rules below describe their predecessor. The predecessor machine buffers retain their gram-based behavior only in their local/legacy scope; the shipped online machine panels use the R1 item model. The [playable Scout Storage interface](#playable-container-interface-785) describes inspection and transfer, including the separate **Your Inventory** companion during transfer. The older native physical-fragment system is historical. See [spacesuits, environmental hazards and gear storage](../characters/spacesuit-and-hazards.md).

In the live world the gathering tool is [an item](unified-item-inventory.md#gathering-tool-as-an-item).

The [R1 legacy deferral](unified-item-inventory.md#deferred-legacy-compatibility) covers source migration.

## Universal inventory quantities and limits

[R1](unified-item-inventory.md#item-and-inventory-model) is the governing inventory contract for live gameplay and fresh local expeditions. Every stackable resource, component, consumable or tool has a positive integer count, stable catalog ID, trusted integer-gram unit mass, and stack limit. Gear instances retain unique identities and installed-module custody. Grams and kilograms measure physical mass, not transferable quantities. No volume cap, fractional item credit, separate raw-resource slot scheme or physical fragment pickup. The starter player has 10 kg and 12 shared slots; both limits apply. Use catalog quantities to calculate mass exactly and display kg without changing stored counts. The earlier backpack/expansion proposals remain gated on their own approval.

## Player mining and harvesting

Use [R1 gathering](unified-item-inventory.md#gathering-and-construction) and [the live gathering-tool rule](unified-item-inventory.md#gathering-tool-as-an-item). A completed work cycle debits one whole item from a finite counted deposit and credits it atomically; partial work is not fractional inventory. If the next item cannot fit, stop without depleting it. Preserve reach, source identity, source-specific accrued work, interruptions, capacity and revision checks. Use catalog-defined work rates, not a universal kg/s rate. Geological deposits retain canonical source identity across streaming/reload; local gram-based generation and migration examples are predecessor evidence.

## Ship storage and equipment storage

Use R1 general-purpose Scout Storage (starter 50 kg and 12 shared slots) and the [utility locker](unified-item-inventory.md#gathering-and-construction) when built. Both accept eligible whole items and loose gear under their own trusted capacities/permissions. A stored suit includes its installed module mass and stable identities; worn gear follows [equipment custody](../characters/spacesuit-and-hazards.md#equipment-and-custody). No mandatory specialized drawers, raw-only storage, separate Fabricator input buffer or Core mass-buffer inventory. Retain the distinct player/module UI surfaces, whole-count transfers and exact revision-bound confirmation. See [live panels](../../implementation/current-client-status.md#online-ship-and-inventory-panels).

## Fabricator and Energy Core material handling

- [R1 Fabricator/Bench](unified-item-inventory.md#fabricator-and-gear-crafting-bench): source whole recipe counts from carried and eligible same-ship inventories, in approved order, deduct atomically into job custody, one active job and explicit output claim. No accessible raw-input buffer or arbitrary user-held reservation. Powered work pauses on shortage and continues without the player while authority is healthy.
- [R1 Core](unified-item-inventory.md#energy-core): individual unstacked fuel positions, fixed J/item, highest waiting yield first with stable ties, no preemption, untouched waiting fuel may be withdrawn, active fuel is not withdrawable. Use [live approved fuel values](../navigation/flight-physics-and-power.md#approved-starter-scout-balance-2026-12-23), not historical J/g rates.
- All cargo, gear and machine custody contribute mass exactly once according to their current holding/consumption rules. Energy is measured in joules and generation/draw in watts.

## Save format, authority and migration

The online server is authoritative for item counts, gear identities, source depletion, inventory/capacity and machine custody. See [backend persistence](../../architecture/backend/backend-persistence-recovery.md#4-critical-operations-commit-and-idempotency) and [R1 legacy compatibility](unified-item-inventory.md#deferred-legacy-compatibility): no import of gram-based legacy saves or local progress into live gameplay, and no rounding, discarding or minting residual mass. Historical local envelopes and raw-gram adapters below remain preserved evidence, not current schema requirements.

## Future Stasis Pod gear-loss and recoverable-loot boundary

[D1](../characters/character-lifecycle-d1.md) and [D2](../characters/loot-wreck-recovery-d2.md) own current lifecycle and loot custody. All carried counted stacks and unique equipment, including equipped gear and installed modules, are transferred or retained according to the actual authorized lifecycle event. Preserve exact counts, stable instances, physical mass, frame and committed receipts; do not use gram-quantity balances. Mission items follow D1/D2, not exemptions inferred from a legacy format.

## Outstanding decisions

Use the [pending decision register](../../pending/project-qa.md) and owning R1/progression contracts for remaining catalog, economy, salvage and expansion decisions. Do not revive superseded gram balances, storage types or machine-input buffers to resolve an open tuning question.

> **Historical implementation evidence (pre-R1):** All sections below retain their original local fixture schemas, commands and verification history. Their raw-gram quantities, raw-only storage, legacy rates, future-delivery wording and old item catalogs are not requirements for the live game or fresh counted journeys.

## Atomic multi-inventory foundation (#783)

`resourceLedger.ts` owns the validated raw-resource graph: player inventory,
fixed source IDs/materials and flat identified ship-side stores. A trusted
`ResourceStoreCatalog` declares each store's stable ID, ship ID and gram capacity;
saved metadata must match it exactly. The Scout enables `scout:storage`, a ship-local 50,000 g raw-only store. No
container slot count is introduced; #785 exposes the deposit/withdraw interface.

`transferResource` accepts an expected revision, typed source/destination,
resource ID and exact positive integer grams. Source → player/store, player ↔
store and store → store transactions either return a completely validated next
ledger at revision + 1 or throw without mutating inputs. Destination weight and
player shared-slot constraints are checked before constructing a debit. Unknown
IDs, material changes, negative/fractional/unsafe quantities, overflow, self
transfers, source refills and stale revisions are rejected. Every resource's
initial fixed-source mass equals its remaining source mass plus player/store
mass. The inventory's exact `addResource`/`removeResource` helpers never partially
succeed; only a complete ledger transaction may publish through the session.

`ResourceSession.transfer` uses the same production transaction as completed
mining intervals. It serializes the entire candidate envelope in one localStorage
replacement, under the existing lifetime Web Lock and raw-byte stale-write check.
Only successful persistence publishes source/inventory/stores/location at one
revision. Domain rejection leaves the session usable; storage failure cancels
mining and blocks further writes. The original storage key and catalog identity
are unchanged. Migration is in-memory until a successful normal commit; failed
migration writes preserve the original v1/v2 bytes. Unknown/corrupt/unsupported
save versions or store IDs/metadata block writes instead of resetting material.
Composition supplies the same trusted store declarations on reload. Schema v3
saves missing the newly introduced Scout container acquire it empty; schema v4
requires it, so a damaged current save cannot silently reset cargo. Existing
v1/v2 migration remains lossless and preserves original bytes until commit.

`resourceLedgerMass` exposes player grams, selected ship store grams and total
ship payload. `ResourceSession.payload` is used by `TopDownView`: stores count
once for their owning ship; player inventory counts once only while aboard.
Stores contain raw quantities, never nested player inventories or other stores.
Mass is recomputed from dry ship mass each frame, never accumulated per tick.
Gear mass beyond the existing item field and machine consumption/recipes are
still outside this foundation. Browser-local single-writer guarantees do not
establish multiplayer or backend authority.

## Scout Resource Container domain (#784)

`scoutResourceContainer.ts` binds the existing `scout:storage` anchor to the
50,000 g store on `ship:scout`. `ResourceSession.deposit` and `withdraw` require
raw resource ID, exact positive integer grams and expected revision. Requests
are all-or-nothing; a partial amount must be requested explicitly. No count
items, unknown raw IDs, volume cap or organizational slot cap are accepted.
Default sessions persist the identified container in the same atomic envelope
as player inventory/source depletion/location. Its mass counts once even while
the player is outside; onboard player mass remains separate. UI is described below.

## Scout Energy Core fuel buffer (#874)

`scout:core:fuel` is a separate 50,000 g raw store aboard the Scout. The
`ResourceSession.depositCoreFuel` and `withdrawCoreFuel` commands move exact
integer grams through player cargo using the same revision and capacity checks.
Fuel counts once toward Scout mass. Player cargo contributes while aboard.

Schema v15 saves fuel, exact reserve/budget/expenditure and converted gram totals together under the existing
localStorage key. Fresh sessions and v1–v13 migrations start with an empty
Core buffer and 500,000 J out of 2,000,000 J. Migration preserves source
depletion and revision, and writes only on the next successful commit.
Malformed Core data or a Core store declared in a legacy save blocks writes
and preserves the original bytes. The visible Core still supports inspection.
Processing and consumer power semantics are documented in the [E03 contract](../../implementation/browser-core-fabricator-vertical-slice.md#e03-deterministic-processing-and-power-api-875).

## Playable container interface (#785)

These gram-transfer rules are predecessor/fixture evidence. The shipped online Scout Storage and Utility Locker use R1 whole-item transfer; retain the distinct player/module surface composition and use the [shared in-game UI direction](../experience/hud-ui-style-guide.md), not the legacy raw-only restriction or gram-entry controls, when redesigning the online panels.

Right-click the existing `scout:storage` anchor and choose **Inspect** to see the
Scout’s stored contents and 50 kg weight meter. **Transfer** uses the existing
approach and reach rules. The nearby **Transfer** button and **E** open the same
dialog. Desktop transfer shows **Scout Storage** and **Your Inventory** in two
separately framed, titled surfaces with a gap. The surfaces share a modal,
backdrop, and focus boundary. Named tabs switch the inventory readout on narrow
screens while **Store** and **Take** remain available.

Equipment interactions that access carried inventory should use
`EquipmentTransferDialog` for this composition. Core and Fabricator can provide
their own module content and transaction controls while sharing the same
inventory companion layout. Inspection uses a single equipment dialog.
Amounts are entered in kg to three decimal places and converted to integer grams
before review. Carried count items and gear are listed separately alongside raw
resources; only raw resources can move through this panel.
The interface controller records an exact positive-gram draft and expected
revision; only confirmation calls `ResourceSession.deposit`/`withdraw`. It
consumes the confirmation before committing, so repeated input cannot replay it.
The modal shows exact kg derived from grams, remaining capacity and player slots;
no display rounding enters commands. Typed fields retain keys and the existing
gathering-tool context never changes a selected container into a mining target.

Escape/Close/focus loss/movement or reach/scene/cockpit changes discard only the
active draft. Successful transactions persist immediately and autonomous ship
state is retained. Invalid amount/resource, balance, weight/slots, revision and
save errors remain readable and non-destructive. Actual count-item content and
machine processing/transfers are still future work.

### Industrial equipment presentation (#829)

The production container uses the shared `EquipmentDialog` shell and scoped
Expedition Interface tokens. Paired carried/container capacity instruments show
kg, exact g and free capacity; the raw-resource table and whole-gram form remain
machine-specific. Pending review explicitly says nothing moved; committed feedback
appears only after the session publishes a saved transfer. Rejected/save-blocked
states explain failure in the live feedback region. Keyboard focus wraps within
the native modal, buttons include disabled reasons, and small desktop windows
scroll within the panel. Reduced motion removes the entry fade. Domain/save,
source depletion, interruption and all-or-nothing rules above are unchanged.
See [verification and original captures](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/reports/issue-829/README.md).

## Generic count-item integration (#786)

`registerCountItems` validates every definition, even unused types, and freezes a
copy of authored positive integer grams/item and stack size (plus optional name).
The production `ITEM_CATALOG` is empty. No suit, tool, ration or module weights,
items, equipped slots or effects are introduced. A future producer/consumer calls
`ResourceSession.changeItem(action, id, count, expectedRevision)`; valid add/remove
publishes only after the complete ledger save succeeds. Domain rejection leaves
state/revision/bytes unchanged; failed or stale persistence blocks further writes.
Removing the last copy deletes its entry and frees its exact mass and slots.

The field HUD reports raw kg, item counts, item total kg and slots per type,
combined kg/slot limits and an explicit empty item state. Stack size 1 consumes
one slot per copy; other types consume `ceil(count / stackSize)`. Gathering and
storage withdrawal use that same combined capacity; failed credit never depletes
a source. Player payload includes item mass once while aboard.

Schema v6 extends the v5 item envelope with survival state and retains the storage key and raw catalog identity. Saved item definitions
must match the trusted catalog exactly; malformed/unknown/changed definitions or
counts preserve bytes and block writes. Valid v1–v4 saves migrate in memory with
no items, preserving raw mass, stores, location and revision. Historical production
catalogs were empty: nonempty legacy item maps are invalid, never assigned guessed
weights. Future authored catalog changes require an explicit migration rather
than silently reinterpreting saved counts.

`tests/items.html` is an explicit non-shipping entry point with synthetic test-only
stack=1 and stack=4 definitions. It injects the production session adapter into
the real `TopDownView` under the normal Web Lock. Its controls and weights are
absent from the distributed build; ordinary query parameters cannot enable them.
