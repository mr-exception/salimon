---
title: "Technical architecture and AI maintenance"
domain: "architecture/client"
status: mixed-contract
---

# Technical architecture and AI maintenance

> **Current design (2026-12-08):** [Navigation and orbital flight](../../specifications/navigation/navigation-design.md) governs future 3D world-view and programmed flight. Current browser capabilities are described in [implementation status](../../implementation/current-client-status.md). Historical native evidence is in the [archive](../../decisions/2d-migration-register.md).

**Approved presentation boundary (2026-11-26):** [Browser rendering evaluation](browser-rendering-architecture.md) and [art production](../../engineering/art-production-guide.md) govern forward presentation work. PixiJS is conditional on comparative evidence; simulation, persistence, React HUD and Three.js navigation remain authoritative and unchanged.


See the [active browser launch/landing contract](../../implementation/browser-launch-landing.md) for the delivered
production loop, supported sample sites, safety/save boundaries and QA coverage.

## Active browser world and navigation

The default browser `/` starts outside the Scout in one continuous 2D world.
The [playable foundation guide](../../implementation/playable-2d-foundation.md) owns its full journey,
local QA commands and mining reuse boundary.
The cockpit opens reusable [panoramic observation](../../implementation/panoramic-navigation-design.md); the orthographic radar remains an isolated flight fixture.
`coordinates.ts` owns split positions; `simulation.ts` owns deterministic SI ship
transitions; `contact.ts` owns conservative sphere contact and observations;
`scanner.ts` owns catalog indexing and temporary detection; `navigationRuntime.ts`
composes them. `TopDownView.tsx` retains the world, runtime and session-local
`ObservationCameraState` and advances the sole navigation clock in either view.
`PanoramicNavigation.tsx` mounts presentation with `advanceSimulation={false}`;
Three/R3F owns only observation rendering and camera input. No React/GPU type
enters the simulation. View quaternion/FOV survive cockpit visits but are not
authoritative save or multiplayer state.

`topDownFrames.ts` owns planet-fixed/ship-local anchor conversion and abstract
poses, avoiding astronomical Number cancellation. `topDownRuntime.ts` owns stable
IDs, fixed-step walking/facing, camera follow and layered draw lists.
`topDownTraversal.ts` owns doorway handoff and detached exact location snapshots.
`scoutDoor.ts` projects the authoritative `ScoutLocation.boardingDoor` onto its
interaction, illustrated threshold/closed panel and swept collision footprint.
`ResourceSession.toggleBoardingDoor` commits the door and player location atomically;
flight commands reuse physical admission plus live seat/revision/survival and
exterior-occupant/conflicting-work checks. Neither failed admission nor door operation
advances the clock. Opening requires a validated grounded site; flight and maneuvers
retain the sealed barrier. Open-top cutaway artwork has no pressure meaning.
`topDownInteraction.ts` owns swept collision and stable-ID nearby selection/reach;
entity-local footprints match the artwork. `cockpit.ts` owns local owner control,
one-chair reservation and power/view transitions. The Core/Fabricator resource slice has since delivered paid processing; see its [R1 machine contract](../../specifications/inventory/unified-item-inventory.md#energy-core). Scout Storage and
confirmed transfer UI (#785) are enabled. Mining and durable local saves use the resource owners below;
Server authority remains future work.

`TopDownIllustration.tsx` retains the authored illustrated SVG shapes.
`topDownSprites.tsx` rasterizes them once at fixed density into cached PNG blob
references; camera/pose/view changes reuse those assets rather than rerasterizing
vector edges at changing subpixel transforms. `TopDownView.tsx` composes them in
the same SVG layer/coordinate adapter. Assets have padded art bounds, independent
of collision and gameplay anchors. Initialization exposes renderer readiness;
read-only simulation ticks live on the main observation element. Action traces,
original captures and explicit state JSON retain evidence without repeatedly
serializing immutable image assets into DOM snapshots. No screenshot threshold,
mask or approved navigation reference changes.

The isolated development inspection fixture remains `/?scene=top-down`;
`/?scene=radar` runs standalone navigation. `surfaceSite.ts` owns physical body-fixed address → stable region identity, local
tangent basis, sparse non-resource patches, saved trusted terrain anchors and
landing clearance. `planetarySite.ts` retains the original Vesper entities and
unique sources; `ResourceSession` owns v11 visited site snapshots and the one
global resource ledger. `scoutLocation.ts` owns the shared site/body/frame/physical grounded anchor.
The world and cockpit runtime consume that same value. `landing.ts` admits
scanner-detected, <=20 m/s surface-relative approaches and captures a bounded
rotating-frame trajectory. The sole navigation clock samples it and publishes
validated automatic touchdown; `ResourceSession.advance` materializes the saved
site on that same tick. `scoutSave.ts` validates the optional landing plan and
sampled state before resume. See the [landing domain contract](../../../client/README.md#assisted-landing-domain-843).
The production runtime preserves the grounded anchor until an authorized launch
enters its deterministic maneuver, then integrates physical free flight.
`NavigationRuntime.pilotInput` holds only transient steering; the world consumes
it on the sole fixed clock. Panoramic observation never zeroes selected throttle
or ticks a second simulation. Reset is inert for the production ship. Ticks, scanner and payload mass remain live. This pure
TypeScript boundary is separate from React and can later consume server state. See [the client guide](../../../client/README.md)
for controls, fixtures and cloud checks. The native sections below are historical
contracts, not a claim of migrated native gameplay. The
[architecture baseline](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/docs/architecture-baseline.md) records historical priorities.

## Proposed authoritative backend (not implemented)

Historical heading retained for compatibility. Backend foundations now exist; the default browser route is not yet migrated to authoritative gameplay. See [delivery status](../../STATUS.md#backend).

The approved NestJS/TypeScript + MongoDB modular-monolith design,
including server-only authoritative game state, 60 Hz fixed-step simulation
targets, 2D client prediction, versioned WebSocket contracts and single-process
ownership, is documented in [backend architecture](../backend/backend-architecture.md).
Durable gameplay transactions, a strict checkpoint-staleness policy and
crash/reconnect reconstruction are specified in
[backend persistence and recovery](../backend/backend-persistence-recovery.md).
The proposed future [Stasis Pod contract](../../specifications/characters/stasis-pod-and-transfer.md) now owns
safe/unsafe logout, single-use one-hour approved multiplayer transfer,
per-run pod binding and terminal offline pod loss; it supersedes old last-frame
reconnect and broad offline-passenger death assumptions. Verification remains
**5 s checkpoint target and 30 s maximum verified age with strict suspension**.
These are **design contracts**, not completed online features; the browser
currently retains local simulation and local saves.

## Implemented architecture

### Browser inventory, gathering and machines

[R1](../../specifications/inventory/unified-item-inventory.md) governs whole-item inventory and stable equipment identities. Quantities are positive whole counts; grams are physical mass only. For online operations, the [panel and command registry](../../implementation/current-client-status.md#online-ship-and-inventory-panels) identifies the actual server-authoritative integrations. Local test journeys use the resource session and atomic ledger, with exact source work and capacity checks; do not treat local save schemas as live backend requirements.

Hazard arithmetic is owned by shared `core/src/survival/hazards.ts` and reduced rational `core/src/crafting/exact.ts`. See [spacesuits and hazards](../../specifications/characters/spacesuit-and-hazards.md) and [browser hazard invariants](../../implementation/browser-hazards.md).


## Future orbital navigation

[Navigation design](../../specifications/navigation/navigation-design.md) and [flight physics and power](../../specifications/navigation/flight-physics-and-power.md) govern the new target. Place physics, flight programs, energy settlement and durable state in authoritative backend domains; renderer and client commands cannot bypass them. Preserve deterministic state boundaries and verified single-clock integration.


Historical implementation notes, superseded examples and original wording: [pre-cleanup version](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/docs/technical-architecture.md). They are not current implementation or new requirements.
