---
title: "Game Systems Overview"
domain: "specifications"
status: mixed-contract
---

# Game Systems Overview

> **Current design (2026-12-08):** [Navigation and orbital flight](navigation/navigation-design.md) governs future 3D world-view and programmed flight. Current browser capabilities are described in [implementation status](../implementation/current-client-status.md). Historical native evidence is in the [archive](../decisions/2d-migration-register.md).

## Delivery status

Use [current browser status](../implementation/current-client-status.md) for implementation; [navigation design](navigation/navigation-design.md) for future flight and [backend architecture](../architecture/backend/backend-architecture.md) for shared simulation. No historical Rust feature is automatically migrated.

## Purpose
This page is the high-level index of Salimon's major gameplay and simulation systems. Detailed behavior belongs in dedicated specifications as each area is refined.
The approved future starting state is the unknown alien homeworld, not Earth. Player-known navigation must rediscover Earth and the Solar System. See [lost journey](narrative/narrative-and-lost-journey.md) and [Archive and navigation](narrative/archive-recovery-and-navigation.md); Phase 0 Earth-start references are historical only.

## Long-term system areas

This list mostly describes long-term direction. See the [current browser status](../implementation/current-client-status.md) for delivered systems.

1. **Exploration & navigation** — realistic-distance travel through a universe-scale world, seamless space-to-surface movement, long-term travel toward Absenat.
2. **Player character** — strict top-down 2D walking, future EVA, planetary exploration, physical interaction, health and survival state.
3. **Spaceship flight** — owner-controlled navigation accessed from the physical cockpit desk, with an interactive 3D world view and physically funded navigation programs; pilot remains seated in the shared 2D world; propulsion upgrades and physically located ship systems remain.
4. **Ship construction** — modular rooms/hull expansion while landed/docked plus interior module placement during flight.
5. **Ship simulation** — power/Core, propulsion, oxygen, pressure, thermal state, hull, sensors, weapons, damage, maintenance and environmental protection.
6. **Survival** — oxygen, food, water, temperature, sleep, health, radiation, pressure and stamina; permadeath resets the player's run.
7. **Unified inventory & cargo** — 12 shared player slots and one 10 kg weight cap for integer-gram raw resources and count-based items with per-item weight/stack sizes; no volume constraints. Ship Resource Containers hold only raw resources, and dedicated suit/module storage has its own tiered slot capacities.
8. **Mining & gathering** — direct credit of integer grams (1 kg/s current sample) to the unified inventory, with exact persistent source depletion rather than carryable fragments.
9. **Processing & crafting** — refining raw resources, repair kits, survival supplies, construction materials, ammunition, equipment and modules.
10. **Research & progression** — technologies that improve propulsion, modules, weapons, tools and environmental survivability, allowing farther travel.
11. **World simulation** — real astronomical data where practical, realistic orbital motion, fictional fill content, sectors/snapshots and deterministic catch-up.
12. **Persistence** — persistent world changes including character location, ship, inventory, NPC state, economy, mined resources and partially modified objects.
13. **NPC simulation** — autonomous AI-backed NPCs with shared global memory, relationships, travel, factions, quests and free-form dialogue.
14. **Economy & factions** — local supply/demand, local pricing, trade, resource regeneration and faction control/influence.
15. **Multiplayer** — persistent shared world, natural encounters and ship boarding; on disconnect release interactions and apply [Stasis Pod rules](characters/stasis-pod-and-transfer.md), including death on loss of the assigned pod for offline players.
16. **Combat** — ship combat and on-foot PvE/PvP with backend-authoritative outcomes.
17. **Networking & authority** — local state broadcasting, server validation, protected canonical world state and anti-cheat-sensitive actions.
18. **Performance & streaming** — browser presentation and bounded local resource streaming; larger spatial hierarchies, LOD, asset streaming and region scheduling remain future work.
19. **Audio, UI & feedback** — top-down HUD, compass/home-ship marker, ship instrumentation, environmental feedback and physical interaction affordances.
## Design principle
Game systems should be independently understandable and versioned domains. Their public contracts, invariants, persistence rules and authority boundaries must be explicit so autonomous AI agents can safely change one area without reasoning over the entire codebase.
## Technical architecture
Implementation strategy is documented in [Technical Architecture & AI Maintenance](../architecture/client/technical-architecture.md).
Current architecture: React/TypeScript browser domain models and renderer-only navigation presentation. Future NestJS/TypeScript and MongoDB authority is specified in [backend architecture](../architecture/backend/backend-architecture.md). Use [flight physics and power](navigation/flight-physics-and-power.md) for retained rules.

## Approved future travel systems — not implemented

The future [single-clock and Spatial Jump Drive design](navigation/jump-drive-and-interstellar-travel.md) refines exploration, navigation, ship/Core propulsion and Fabricator module progression without changing current binary behavior. Ordinary thrusters use **Core-funded impulse** (future 1 N·s/J baseline, implementation issue [#493](https://github.com/mr-exception/salimon/issues/493)); continuous flight, local braking, coasting and offline movement remain meaningful. A reusable fabricated **Spatial Jump Drive** instead converts Core energy into forward **displacement**: energy per light-second = current ship mass * 20% of the remaining speed-to-c gap / 1 N·s/J; actual velocity remains unchanged. Six panel fields provide equivalent light-distance (years/months/days/hours/minutes/seconds), engine-**off** is a hard interlock, and a quantum-themed staging scene hides destination loading. The shared world advances 1:1 in real time, no player-specific time dilation and no automatic offline jumps. Do not confuse this with the narrative's still-unverified wormhole, a universal unrestricted search, or shipped gameplay; detailed costs and edge decisions remain in the canonical design.
