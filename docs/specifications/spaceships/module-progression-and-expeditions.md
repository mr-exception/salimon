---
title: "Module progression, energy economy and expeditions"
domain: "specifications/spaceships"
status: mixed-contract
---

# Module progression, energy economy and expeditions

> **R1 approved future target:** [Unified item inventory](../inventory/unified-item-inventory.md) supersedes conflicting raw-gram quantities, raw-only storage, machine input buffers, gathering and per-mass fuel-yield assumptions. Retain compatible physical mass, power, ownership and delivered predecessor contracts.

Owner-approved J1–J4, 2026-12-11. Future target, not shipped. Read with [navigation](../navigation/navigation-design.md), [power](../navigation/flight-physics-and-power.md), [Jump Drive](../navigation/jump-drive-and-interstellar-travel.md), [construction](scout-and-modular-construction.md), and [Stasis Pod](../characters/stasis-pod-and-transfer.md).

## Module progression and wear

Independent levels per property: Core capacity/generation/durability; Thruster Ahead power/Reverse power/durability; Jump Drive N/durability; Fabricator speed/energy efficiency/durability; Resource Container capacity; Scanner range/resolution/durability; Stasis Pod efficiency/durability. Passive containers have no operational wear. Upgrade installed physical module via interaction dialog, separate from player inventory. Increasing material/component costs, per-property level limits and multiplicative scaling to be tuned. Funded upgrades continue offline, disable module while commissioning except established instant paid-material Core upgrades. Do not repair existing damage automatically or disable modules needed by safety-critical programs. No XP or universal ship level; discovery/blueprints/materials and physical constraints govern progression.

Thruster wear proportional to actual funded propulsion energy in either mode, Jump Drive wear proportional to committed energy, Core wear proportional to actual generated energy. Other active modules wear with actual use, not idle elapsed time. Preserve ordinary thrust conversion coefficient; power upgrades increase maximum power not efficiency. No gradual thruster performance loss; warning at 25%, critical at 10%, zero durability stops operation without removing module or resetting velocity. Forecast wear and safety margin for planetary operations. Physical damage independent of wear; preserve existing ship-wide combat damage scope, no new localized combat model. Repair physical inactive module with appropriate resources/crafted repair kits under existing repair rules, partial repair allowed, proportional costs, no separate tool initially. Broken module stays installed and repairable. Diagnostics, manual maintenance initially, no arbitrary aging or random failures. Offline wear follows actual execution.

## Energy economy

Under [R1](../inventory/unified-item-inventory.md#energy-core), eligible fuel items have a fixed yield in J/item. Choose the highest total yield among eligible waiting items, with stable ID/order tie-breaking. An active item is never preempted. Convert subject to available generation power and reserve headroom, preserve progress while paused at full reserve, and consume each item once. Exact active-item mass treatment remains an implementation gate. Generation upgrades change rate while yield stays fixed. Higher-density resources generally rarer/harder to extract, distributed by geology/chemistry/environment, finite deposits persistently depleted. Common resources stay useful. The shipped [browser fuel and energy ledger](../../implementation/browser-core-fabricator-vertical-slice.md#e03-deterministic-processing-and-power-api-875) still uses per-gram yields until authoritative migration. Numerical resource densities, N reduction, levels, recipes and caps are illustrative until validated. Early survival, local exploration, early jumps, nearby systems, deep-space and galaxy-wide journeys are natural progression not locked stages. Advanced equipment reduces repetitive gathering; support large-scale energy generation/storage and repair supplies. Validate end-to-end progression toward existing six-to-twelve-month journey goal. No purchasable propulsion power, energy, durability or jump efficiency.

## Expedition planning and protected reserve

Forecast duration, energy, wear, resources and trajectory hazards, recalculate on mass/equipment/queue changes, distinguish estimates from guarantees. Reserve scheduled maneuver energy and safety margin; protected emergency reserve is configurable within Core, not a second battery. Ordinary thrust, jumping and fabrication cannot draw protected allocation. Critical life support and authorized emergency maneuvers may; owner can release it, generation replenishes reserve first. Reconcile reservations and priority atomically; no double allocation. Exact thresholds and conflict ordering require tests.

Players may walk aboard, craft, plan, research, organize cargo and repair inactive modules while travelling. Funded navigation, conversion, fabrication and upgrades continue offline, no mandatory daily attendance and no time acceleration. Preserve existing safe pod logout semantics (no offline avatar); [D1](../characters/character-lifecycle-d1.md) requires offline permadeath on pod power loss or zero durability and at least ten days of starter pod endurance on a full starter Core with no other loads.

## Failure and rescue

Core depletion or broken thruster stops powered operation; gravity/momentum persist. Broken Jump Drive prevents jumps only. Failed navigation may trigger physically feasible recovery; life support failure follows established survival rules. Owner-configurable emergency braking, safe orbital insertion, protected energy usage, cancellation of dependent queue items and powered distress signal. Server executes authorized policy offline, records events. No free energy, repair, teleport or invulnerability. Ship may genuinely strand; self-recovery from remaining resources, other players may physically deliver resources/repair components. Detailed distress/rescue permissions and mechanics remain future design. Abandonment only through established character recovery/transfer rules; no new escape teleport, ownership transfer or resurrection. Old ships persist under established ownership. Optional future insurance remains separate design and must not bypass ordinary travel physics or sell progression advantages.

Durable ship journal: departure/arrival, maneuver outcomes, energy/wear, repair/upgrades, discoveries (respect secrecy), emergencies and offline events.

## Validation and dependencies

Build on N1–N4 authoritative physics, power, queue, checkpoint and offline contracts. Verify exact funded wear, zero-power wear, failure boundaries, partial repairs and upgrade damage preservation, atomic energy/repair transactions, queue admission, safe offline reconnect, protected reserve accounting and journal idempotency. Validate economy using canonical starting planet and representative interstellar distances. Exact repair costs, module thresholds, upgrade caps, numeric precision, rescue and insurance specifications remain open. No runtime or balance completion claim.
