---
title: "Open product and design questions"
domain: "pending"
status: pending-register
---

# Open product and design questions

This is a routing register for unresolved decisions, not a backlog or a new source of requirements. [Delivery status](../STATUS.md) reports implementation and qualification. GitHub issues own tasks. Record owner-approved answers in the linked owning contract; remove or update the corresponding question here. Do not invent numerical parameters to unblock implementation.

## Approved navigation — implementation and validation remaining

N1–N4, J1–J4, R1, D1 and D2 product decisions are approved; do not reopen them wholesale. Implementation, provisional tuning and integrated acceptance remain distinct. See [navigation](../specifications/navigation/navigation-design.md), [progression](../specifications/spaceships/module-progression-and-expeditions.md), [R1](../specifications/inventory/unified-item-inventory.md), [D1](../specifications/characters/character-lifecycle-d1.md) and [D2](../specifications/characters/loot-wreck-recovery-d2.md).

### Decisions needed for the integration path

| Topic | Question / missing decision | Owner contract / issue |
| --- | --- | --- |
| Checkpoint and recovery | Benchmark chunk size limits and compression, specify canonical checksums and safe incomplete-candidate cleanup, authoritative operation sequence and expired-retry rejection, operational retry/clock-health/restore budgets (fail-closed recovery and operator-controlled backup restore are approved); preserve approved 5 s target, 30 s maximum verified age, initial global gameplay suspension, twelve verified checkpoints, immutable chunked manifests and approved receipt lifetimes | [Persistence §11](../architecture/backend/backend-persistence-recovery.md#11-implementation-decisions-still-open), [#1206](https://github.com/mr-exception/salimon/issues/1206), [#1207](https://github.com/mr-exception/salimon/issues/1207) |
| Starting zone | Starting-zone placement is approved and reconciled; qualify eligible published sites, starter resource/survivability criteria, support geometry, manifest and atomic reservation without disclosing Earth. Do not use a fixed Vesper fallback. | [Canonical planet generation](../specifications/universe/canonical-planet-generation.md), [D1](../specifications/characters/character-lifecycle-d1.md), [#1208](https://github.com/mr-exception/salimon/issues/1208) |
| Online cutover | Fresh-start/no-import is approved; retain valid backend accounts, isolate development fixtures and qualify version compatibility, mandatory auth, safe rollback and authoritative gameplay admission before cutover. | [B1 roadmap](../architecture/backend/backend-authentication.md#roadmap-and-isolation), [#1219](https://github.com/mr-exception/salimon/issues/1219) |
| Station docking | Station docking mechanics approved; implement/qualify station support identity and time-dependent frame transform, authored port mounts and clearance, funded contact and release envelopes, traversal/release races | [D2 docking](../specifications/characters/loot-wreck-recovery-d2.md#d231--docking), [#1225](https://github.com/mr-exception/salimon/issues/1225) |
| Flight and economy | Simulation-based balancing approach approved; qualify ship ratings, eligible starter planets, tolerances, rotation/orbital limits, auxiliary loads, ten-day isolated pod endurance, yield/cost/durability progression and jump safety. Present reproducible numerical candidates for owner approval. Do not promote test fixture values by assumption. | [Flight physics](../specifications/navigation/flight-physics-and-power.md), [Jump Drive](../specifications/navigation/jump-drive-and-interstellar-travel.md), [Progression](../specifications/spaceships/module-progression-and-expeditions.md), [#1214](https://github.com/mr-exception/salimon/issues/1214) |
| Public loot and stabilization | Initial grade lifetimes and legendary-item retention floor approved; qualify scoring weights/thresholds, storage-pressure policy, physical anchors and passage geometry under approved fail-closed custody rules, relative-motion/contact limits, stabilization geometry/range/power/count/wear/recipes under approved public-wreck and consent-based intact-target rules; hostile deployment deferred to PvP | [D2](../specifications/characters/loot-wreck-recovery-d2.md), [#1215](https://github.com/mr-exception/salimon/issues/1215) |
| Character lifecycle details | Pod arrival, departure-anchor policy and transfer rate limits approved; qualify exact geometry and integrated enforcement; preserve approved D1 power, claim, logout, grace and transfer rules | [D1](../specifications/characters/character-lifecycle-d1.md), [Stasis Pod](../specifications/characters/stasis-pod-and-transfer.md) |

## Other domains

- **Unique and mission-critical items:** D1.7 approved all physical items as droppable, tradable and lootable; no protected primary-item exception. Reconcile predecessor implementation before live delivery. Mission-critical items are non-expiring and their legitimate holder may use them regardless of original discoverer. Verified irreversible destruction and delayed physical rediscovery policy are approved; never duplicate active unique instances or replace merely abandoned/lost items. Specify finite/unique distribution, specific mission prerequisites, rediscovery delay, location/content selection and validation.
- **D3 / D4:** detailed component salvage mechanics and additional partition/recovery budgets remain open in [D1](../specifications/characters/character-lifecycle-d1.md) and [D2](../specifications/characters/loot-wreck-recovery-d2.md).
- **World and equipment content:** follow the explicit unanswered questions in [construction](../specifications/spaceships/scout-and-modular-construction.md), [suits/hazards](../specifications/characters/spacesuit-and-hazards.md), [planet environment](../specifications/experience/planetary-environment-art-direction.md), and [R1](../specifications/inventory/unified-item-inventory.md). A provisional item catalog is not final balance.
- **Public account policy:** owner-approved terms/privacy, minimum age, retention/export and public launch gates belong to [B1](../architecture/backend/backend-authentication.md) and its [handover](../architecture/backend/backend-b1-configuration.md). Real provider qualification is evidence, not a new design decision.
- Legacy M1 profiling (#722), native save/reload scope (#268) and prior historical questions remain in Git, not active browser prerequisites unless separately reopened.

Historical versions: [2026-12-21 pre-reconciliation register](https://github.com/mr-exception/salimon/blob/76d7a51f994855069481b9ef6dd4045db6507f81/docs/pending/project-qa.md); [pre-cleanup archive](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/docs/project-qa.md).
