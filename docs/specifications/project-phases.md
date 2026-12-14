---
title: "Project Phases"
domain: "specifications"
status: mixed-contract
---

# Project Phases

> **Current design (2026-12-08):** [Navigation and orbital flight](navigation/navigation-design.md) governs future 3D world-view and programmed flight. Current browser capabilities are described in [implementation status](../implementation/current-client-status.md). Historical native evidence is in the [archive](../decisions/2d-migration-register.md).


> The roadmap is intentionally incremental. Exact phases will be finalized after the first design questions are answered.
## Active browser 2D progression (2026-11-23)

Old native Phase 0 and Rust completion notes below are historical, not the current playable delivery timeline. The browser world supports overhead Scout/planet walking, cargo/cockpit crossing, panoramic observation, weight-only mining and local source/inventory saves; #783 added a ledger domain, **not** a usable ship storage console. See [current status](../implementation/current-client-status.md) and [the migration register](../decisions/2d-migration-register.md).

Resource Container, cargo UI, count-item transactions, survival and hazard domains are delivered in the browser. Planetary exploration V1 adds published geology, continuous walking, illustrated regions, deposits, field marks and atomic regional persistence (#847–#853). [Cross-feature QA](../engineering/browser-planetary-qa.md) defines its browser acceptance; required CI remains pending until reported for the delivered revision. Climate, ecology, underground, water, procedural resource types, full chart and multiplayer remain future work. Core conversion, the paid single-job Fabricator and deployable field marker are delivered by #874–#879. [E08 acceptance](../implementation/browser-core-fabricator-vertical-slice.md#e08-built-production-acceptance-880) joins mining, storage, power, fabrication, use and cockpit/reload; current-head smoke/full CI outcomes await the user report. No entire-game phase is declared finished.

## Future narrative/experience initiative (2026-10-21)

A grounded cinematic Scout vertical slice, opening memory-loss narrative, Archive/Data Recovery, player-known charting, and eventual Absenat gate/Hall are specified in [experience roadmap](../implementation/experience-implementation-map.md). Work is split into scoped issues #463–476 and reused existing dependencies. The future homeworld replaces historical Earth-start requirements when migrated; the currently shipped prototype is not retroactively changed. Backend-powered Hall is a later implementation stage, completely undiscoverable in all pre-completion player UI.

## Current browser scope

The default `/` delivers the 2D Scout/planet slice: walking, seamless doorway
frames, panoramic cockpit and weight-only gathering with local persistence. See
[code-verified status and future decisions](../implementation/current-client-status.md) and
[playable acceptance](../implementation/playable-2d-foundation.md). Cloud/browser checks qualify
routine 2D work; native/M1 gates remain historical or separately owned. No new
numbered phase or completed full universe is implied.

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

N1 interactive world view and cartography; N2 flight programming; N3 takeoff, orbital insertion and landing; N4 physical-model migration, energy reconciliation and server integration. N1–N4 design approved 2026-12-10; implementation and numerical validation remain. See [navigation decisions](navigation/navigation-design.md).

## Backend delivery and authentication

The existing [backend architecture](../architecture/backend/backend-architecture.md), [persistence](../architecture/backend/backend-persistence-recovery.md), [B1 authentication](../architecture/backend/backend-authentication.md) and [external configuration](../architecture/backend/backend-b1-configuration.md) remain authoritative. Coordinate navigation work with the existing issue queue.


Historical implementation notes, superseded examples and original wording: [pre-cleanup version](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/docs/project-phases.md). They are not current implementation or new requirements.

J1 spatial jumping; J2 module progression and maintenance; J3 energy economy; J4 expeditions and emergency recovery: approved 2026-12-11. See [Jump Drive](navigation/jump-drive-and-interstellar-travel.md) and [progression](spaceships/module-progression-and-expeditions.md).

R1 unified item inventory approved 2026-12-11; [implementation and migration gates](inventory/unified-item-inventory.md) precede dependent economy and module progression work.
