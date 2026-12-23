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

The [local J3 economy model](../../../client/src/jumpEconomy.ts) uses whole-item budgets, exact jump quotes, and a lower bound on generation and gathering time. Its Vesper qualification uses the published orbital and interstellar distances and the provisional Scout ratings. Both baseline distances exceed the fixture Core capacity and sampled stock. The interstellar baseline also exceeds the six-to-twelve-month target on generation time alone. The fixture reserves maintenance items explicitly and never treats hypothetical tiers, source mappings or repair recipes as approved values.

## Expedition planning and protected reserve

Forecast duration, energy, wear, resources and trajectory hazards, recalculate on mass/equipment/queue changes, distinguish estimates from guarantees. Reserve scheduled maneuver energy and safety margin; protected emergency reserve is configurable within Core, not a second battery. Ordinary thrust, jumping and fabrication cannot draw protected allocation. Critical life support and authorized emergency maneuvers may; owner can release it, generation replenishes reserve first. Reconcile reservations and priority atomically; no double allocation. Exact thresholds and conflict ordering require tests.

The [J4 qualification path](../../../core/test/flight-program/authority.mts) applies owner configuration on the same revision as flight reservation commands. Raising the target earmarks existing free charge up to that target, and generation fills any shortfall first. Lowering the target releases only the excess protected charge. Neither change touches flight reservations. Eligibility for emergency and life-support draws is supplied by the trusted composing authority.

The forecast replays the same transitions from the current mass, equipment, queue and charge. It estimates time to clear the queue, funded energy and wear, first power shortage, and the lowest protected charge including before replenishment. It uses a bounded horizon and an optional finite generation offer with fixed auxiliary requests. A contact, rejected motion, or missing epoch coverage ends the projection at the last qualified tick. A completed horizon gives evidence only for its modeled inputs. This uses synthetic sources and charge profiles. Production fuel prediction, steering around hazards, reserve sizing and emergency policy remain unqualified.

Players may walk aboard, craft, plan, research, organize cargo and repair inactive modules while travelling. Funded navigation, conversion, fabrication and upgrades continue offline, no mandatory daily attendance and no time acceleration. Preserve existing safe pod logout semantics (no offline avatar); [D1](../characters/character-lifecycle-d1.md) requires offline permadeath on pod power loss or zero durability and at least ten days of starter pod endurance on a full starter Core with no other loads.

## Failure and rescue

Core depletion or broken thruster stops powered operation; gravity/momentum persist. Broken Jump Drive prevents jumps only. Failed navigation may trigger physically feasible recovery; life support failure follows established survival rules. Owner-configurable emergency braking, safe orbital insertion, protected energy usage, cancellation of dependent queue items and powered distress signal. Server executes authorized policy offline, records events. No free energy, repair, teleport or invulnerability. Ship may genuinely strand; self-recovery from remaining resources, other players may physically deliver resources/repair components. Detailed distress/rescue permissions and mechanics remain future design. Abandonment only through established character recovery/transfer rules; no new escape teleport, ownership transfer or resurrection. Old ships persist under established ownership. Optional future insurance remains separate design and must not bypass ordinary travel physics or sell progression advantages.

Durable ship journal: departure/arrival, maneuver outcomes, energy/wear, repair/upgrades, discoveries (respect secrecy), emergencies and offline events.

The [local J4 qualification](../../../client/src/offlineEmergency.ts) applies owner-selected policies on verified fixture ticks. A qualified maneuver pays the shared ledger for angular and linear thrust, settles exact thruster wear, and can cancel the named dependent jumps and release their reservations. Orbit capture checks a local single-primary safety envelope. A distress receipt records one funded transmission from ordinary charge; a recipient, rescue or running service is outside the fixture. The [ship journal](../../../client/src/shipJournal.ts) validates versioned travel, maintenance, discovery and offline receipts. The local browser qualification saves travel and journal together and verifies the unique arrival after reload. Contact stops this fixture's flight advancement for lifecycle handling by its existing owner.

The [offline regression](../../../client/src/offlineEmergency.test.ts) verifies that reconnect ends an active braking maneuver and rejects replay of the same alert without a second reserve debit or receipt. The full browser regression runs the [jump console fixture](../../../client/tests/jump-console.spec.ts) in the cockpit project. An interrupted storage write leaves the jump staged after reload. Retrying records one departure and one arrival, even when verification is submitted again.

## Validation and dependencies

Build on N1–N4 authoritative physics, power, queue, checkpoint and offline contracts. Verify exact funded wear, zero-power wear, failure boundaries, partial repairs and upgrade damage preservation, atomic energy/repair transactions, queue admission, safe offline reconnect, protected reserve accounting and journal idempotency. Validate economy using representative eligible canonical starting planets and interstellar distances under the [approved simulation-based balancing approach](../navigation/flight-physics-and-power.md). Compare meaningful upgrade improvements, actual resource availability, energy and maintenance budgets; present candidate numerical balance for owner approval. The starter Scout's repair cost, wear and upgrade caps are [approved below](#approved-scout-module-balance-2026-12-23). Values for modules it leaves out, numeric precision, rescue and insurance specifications remain open. No runtime or balance completion claim.

### Approved Scout module balance (2026-12-23)

The owner approved these values. Core keeps them in the
[Scout module catalog](../../../core/src/ship/scout-modules.ts).

Full starter condition is 1,000 points. Modules wear only through use.

| Module | From full to broken |
| --- | --- |
| Energy Core | 600 GJ generated |
| Thrusters, Ahead and Reverse together | 200 GJ of funded thrust |
| Stasis Pod | 60 occupied days, at a draw of 2 W while occupied |

One mineral restores up to 100 points. A smaller repair still uses a whole mineral. For a pod, 100 points
are six days. Repairs are instant and use no energy.

Each upgrade has three levels, which give 1.5, 2 and 3 times the starter value. Level 3 is the cap for now.

| Level | Mineral | Biomass | Work time at 5 kW |
| --- | --- | --- | --- |
| 1 | 4 | 2 | 1 min |
| 2 | 6 | 4 | 2 min |
| 3 | 8 | 4 | 3 min |

The upgrades are Core capacity, generation and durability, thruster durability, pod durability, and Storage
Container capacity in both weight and slots. Core upgrades are instant and use no energy. All levels are known
from the start until blueprints can be discovered. A durability upgrade keeps the condition the module has and
does not fill the added room.

Core keeps a pod usable during its upgrade, and the work waits while someone is inside. This choice was not part of
the approval. Thrusters and storage are out of use until their work is done.

Left out until they matter: thruster power, pod efficiency, Fabricator wear and upgrades, Jump Drive, scanner and
crafted repair kits. The [study](../../../core/test/ship-balance/modules.test.mts) checks the values against the
[approved ship balance](../navigation/flight-physics-and-power.md#approved-starter-scout-balance-2026-12-23) and
the outcrops of the live starting zone. It runs with `npm run test:ship-balance` in `core/`.

### J2 domain qualification

The [module domain](../../../core/src/ship/module-progression.ts) tracks installed identity, independent property levels, exact remaining durability, and pending upgrade work. The composing authority supplies trusted definitions and access decisions. Upgrade and repair results are candidates for a single revision-bound write with their whole-item debits and material mass. A normal commissioning candidate starts after full provision and safety admission. It cannot operate while commissioning or advance without its required funding. A Core candidate applies the configured level immediately without changing charge or reservations. Upgrades retain exact remaining durability, including zero. Repair restores only the requested amount, bounded by the missing durability and paid in whole units of the configured kit or resource. Passive storage has no operational wear. The 25% and 10% warnings apply to thrusters.

The [flight authority fixture](../../../core/test/flight-program/authority.mts) caps funded propulsion at the remaining wear budget and settles wear with energy and motion. Its [fenced offline fixture](../../../core/test/flight-program/offline.mts) uses the same transition and carries the module in the published ship state. These tests use isolated module definitions and exercise persisted flight state. Production module catalogs, installation and repair interactions, construction staging and refunds, and other module-to-machine wiring remain with their owning integrations. The domain introduces no new browser values or save migration. The live region [wears each Scout's Core and thrusters](../../architecture/backend/backend-architecture.md#live-ship-modules) with the approved values.
