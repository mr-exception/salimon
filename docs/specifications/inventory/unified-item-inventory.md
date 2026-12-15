---
title: "R1 — Unified item inventory and resource management"
domain: "specifications/inventory"
status: approved-future
---

# R1 — Unified item inventory and resource management

Owner-approved 2026-12-11. Future target; current browser gram-based implementation remains delivered predecessor until migration. This contract supersedes incompatible raw-resource storage, gathering, crafting and energy-quantity assumptions in older contracts.

## Item and inventory model

All raw resources, components, consumables, tools and equipment are whole countable items with a stable catalog ID, positive integer unit mass in grams, maximum stack size and optional fixed energy yield in joules per item. Inventory quantities are positive integer counts; grams are physical mass only. Derive stack and payload mass from trusted unit mass times count; retain exact mass accounting. Unique equipment has stable instance identity, condition and appropriate nonstacking rules. Shared inventory domain, item transfer operations and UI for all storage locations. No volume limits. Preserve player 12 slots and 10 kg starting capacity. Replace raw-only Resource Container with general-purpose Storage Container, configurable slot and mass limits, retaining existing 50 kg starter weight target; exact starter slot count requires tuning. General containers accept suits and protection modules; no mandatory specialized drawer/module-storage inventory types. Equipped items retain existing ownership/slot semantics. Preserve separate player and module dialogs.

## Gathering and construction

Finite canonical deposits store whole resource counts and persistent depletion. Gather whole items on completed work cycles, data-driven work per item, tool upgrades reduce work duration; preserve partial work across interruptions without fractional item credit. Stop when next whole item cannot fit slots or weight. Atomic debit/credit and stable source identities. Construction placeholders and upgrades/repairs require item counts; preserve existing manual contribution and repair-kit contracts, no automatic construction sourcing unless separately approved. Catalog masses, deposit counts, mining times, recipes and stack sizes require explicit balancing; examples in discussion are not production values.

## Energy Core

Replace 50 kg fuel buffer with five individual unstacked item positions including active conversion item. Accept only catalog items with energy yield. Choose highest total J/item first among waiting eligible items, stable ID/order tie-breaking; do not preempt active conversion. Convert continuously subject to actual generation power and reserve headroom, preserve progress at full reserve; waiting untouched items withdrawable, active item cannot be withdrawn. Track remaining yield and exact funded generation, consume physical item once, no duplication or free energy. Active-item mass treatment must conserve mass and reconcile the existing conversion contract; specify precise accounting before implementation. Queue capacity independently upgradeable. Preserve power network, protected reserves, wear and offline authority.

## Fabricator and Gear Crafting Bench

Remove independent raw input buffers and user-managed reserved storage. At job start source recipe counts from initiating player's inventory first, then authorized containers aboard the same ship, deterministically across multiple containers; show available totals and reject insufficient materials atomically. No cross-ship or unauthorized sourcing. Deduct all inputs once on start; committed ingredients are job-internal mass-bearing state, not accessible inventory or a deposit buffer. Preserve one active job and existing output tray/explicit claim, pause on power shortage, resume without duplicating progress, powered jobs continue offline in authoritative target. Existing cancellation policy remains unless separately changed. Apply same sourcing to Gear Crafting Bench; preserve its equipment/repair-specific requirements. Container sourcing must validate permissions, revision and ship identity at commit.

## Migration and validation

Replace parallel raw gram/count ledgers with unified count transactions, preserve unique instances, source depletion, inventory ownership, jobs, tray contents and exact mass once. Legacy arbitrary gram balances may not divide by chosen unit masses: design an explicit lossless migration/remainder policy before release; never silently round, discard, mint or create fractional gameplay items. Preserve original save bytes until successful verified migration; reject unsupported states safely. Validate backend/client compatibility and concurrent transfers, crafting, source depletion, mixed stacks, queue conversion/withdrawal, partial conversion, power interruption, offline replay, mass and energy conservation. Do not silently use old J/kg or J/g numbers as J/item: derive equivalent unit yields for the chosen catalog then validate progression. New catalog numerical tuning and migration policy are implementation gates, not approved defaults.

### Isolated foundation

The [item ledger](../../../client/src/itemInventory/ledger.ts) validates caller-supplied catalog definitions and models shared stock and instance transfers with exact mass, packed stack slot accounting, permissions and optimistic revisions. The isolated ledger serializes operations in one process. A durable adapter must validate permissions and revisions inside the atomic write. Equipped gear, machine jobs and the shipped game still use the predecessor domain. The fresh synthetic UI below uses this ledger for stock and loose instances.

The [synthetic preflight](../../../client/src/itemInventory/legacyPreflight.ts) only reads fixture bytes. In this synthetic schema, `grams` must be a JSON string containing a canonical nonnegative base-10 integer (for example, `"0"` or `"2350"`). JSON numbers, signs, leading zeros, fractions, exponents, and whitespace are rejected. It reports exact quotients and residuals for inspection, and flags active conversion as unresolved. It neither writes a save nor determines if a migrated layout will fit. Catalog balancing, durable concurrency, lossless migration policy, active conversion and integration remain tracked by [#1100](https://github.com/mr-exception/salimon/issues/1100).

The [Core inventory fixture](../../../core/test/item-inventory/fixture.mts) reuses the ledger with separate MongoDB location records and one aggregate revision. It checks trusted fixture principals against stored location permissions inside a snapshot transaction and commits both records with the revision using majority writes. A retry with an already committed revision is rejected as stale. This validates the isolated persistence invariant. Production authority, operation receipts, recovery from ambiguous commit, catalog tuning and migration remain open.

### Fresh inventory qualification before launch

The owner deferred legacy-save migration and old-data recovery until explicitly requested for public rollout. The prelaunch inventory work does not read or mutate existing browser saves. The future lossless migration requirements above remain the rollout boundary.

The [fresh storage session](../../../client/src/itemInventory/storageSession.ts) takes a versioned caller-supplied catalog and storage policy and commits complete whole-item transfers through a caller-provided exclusive record store. The [isolated browser entry point](../../../client/tests/inventory-preview.html) uses fresh synthetic stock, separate storage and player surfaces, and a dedicated local record. It does not activate R1 in the game menu or choose production material ratings. The current browser game, machine buffers, and existing saves are unchanged.
