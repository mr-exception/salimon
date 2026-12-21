---
title: "Project Phases"
domain: "specifications"
status: mixed-contract
---

# Project Phases

> **Current design (2026-12-08):** [Navigation and orbital flight](navigation/navigation-design.md) governs future 3D world-view and programmed flight. Current browser capabilities are described in [implementation status](../implementation/current-client-status.md). Historical native evidence is in the [archive](../decisions/2d-migration-register.md).


> The roadmap is intentionally incremental. Exact phases will be finalized after the first design questions are answered.
## Active browser 2D progression (2026-11-23)

Historical milestone heading retained for compatibility. The current playable scope, source owners and implementation gaps are in [delivery status](../STATUS.md) and [browser implementation](../implementation/current-client-status.md). The [migration register](../decisions/2d-migration-register.md) retains native history.

## Future narrative/experience initiative (2026-10-21)

The [narrative contract](narrative/narrative-and-lost-journey.md), [Archive](narrative/archive-recovery-and-navigation.md) and [Absenat/Hall](narrative/absenat-and-hall.md) own the memory-loss opening, player-known navigation and eventual Hall. The Hall remains undiscoverable in all pre-completion player UI. Delivery belongs to GitHub issues.

## Current browser scope

See [delivery status](../STATUS.md#browser) and [playable acceptance](../implementation/playable-2d-foundation.md). The normal local browser stays independent until B8.

## Phase rules
Every phase should:
- Have **one primary playable goal**.
- Be small enough to reason about and finish without bundling many unrelated systems.
- Have explicit **entry assumptions** and **completion criteria**.
- Contain a limited set of tasks linked to the GitHub issues.
- End with something that can be run, demonstrated, or tested.
- Avoid implementing future-scale complexity before it is required.
## Phase template
### Phase N — Name
**Goal:** What becomes possible for the player after this phase?
**Scope:** The smallest systems required for that goal.
**Out of scope:** Related features intentionally deferred.
**Completion criteria:** Observable conditions proving the phase is finished.
**Tasks:** Managed in GitHub issues.
**Notes / decisions:** Links to relevant specifications.

## Navigation redesign (planning)

N1–N4 define interaction, flight programs, planetary operations, physical-model migration and energy/server integration. J1–J4 and R1 extend the approved travel, economy and inventory contracts. See [navigation](navigation/navigation-design.md), [progression](spaceships/module-progression-and-expeditions.md), [inventory](inventory/unified-item-inventory.md) and [delivery status](../STATUS.md).

## Backend delivery and authentication

The existing [backend architecture](../architecture/backend/backend-architecture.md), [persistence](../architecture/backend/backend-persistence-recovery.md), [B1 authentication](../architecture/backend/backend-authentication.md) and [external configuration](../architecture/backend/backend-b1-configuration.md) remain authoritative. Coordinate navigation work with the existing issue queue.


Historical implementation notes, superseded examples and original wording: [pre-cleanup version](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/docs/project-phases.md). They are not current implementation or new requirements.

J1 spatial jumping; J2 module progression and maintenance; J3 energy economy; J4 expeditions and emergency recovery: approved 2026-12-11. See [Jump Drive](navigation/jump-drive-and-interstellar-travel.md) and [progression](spaceships/module-progression-and-expeditions.md).

R1 unified item inventory approved 2026-12-11; [implementation and migration gates](inventory/unified-item-inventory.md) precede dependent economy and module progression work.
