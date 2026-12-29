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
one-chair reservation and power/view transitions. The Core/Fabricator resource slice has since delivered paid processing; see its [contract](../../implementation/browser-core-fabricator-vertical-slice.md). the Scout Resource Container domain (#784) and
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

### Browser resource gathering (#757)

Historical local raw-gram implementation evidence; current live and fresh local item quantities follow [R1](../../specifications/inventory/unified-item-inventory.md). Do not use the historical schema, raw-buffer rules or transfer amount form as production requirements.

`resourceInventory.ts` owns exact integer-gram arithmetic, the 10 kg / 12-slot
player inventory and count-item per-type stack limits. Volume is not a limit.
`resourceLedger.ts` owns complete source/player/store conservation and exact
revision-checked transfers; trusted store declarations validate saved identity
and gram capacity. The default session declares the 50 kg Scout store in `scoutResourceContainer.ts`.
`resourceSession.ts` composes the existing world interaction/tick path, a versioned
sample gram/source catalog, atomic v5 inventory/item-definition/store/depletion/location saves with v1/v2/v3/v4 migration, validated
restore and derived player/ship resource payload. `TopDownView.tsx` owns tool/UI
actions and the exclusive browser save lock. Resource state never enters the
SVG art or collision owners. Unit/integration coverage is in
`resourceInventory.test.ts`/`resourceSession.test.ts`; `tests/gathering.spec.ts`
drives the built production entry and retains repeat screenshots in existing CI.
See [the resource contract](../../specifications/inventory/resource-inventory-and-gathering.md) for save/failure
semantics and unsupported machine/server features.

The Scout raw-store declaration is owned by `scoutResourceContainer.ts`, bound to
the existing `scout:storage` ship-local anchor and 50,000 g metadata. Default
ResourceSession commands persist it atomically in schema v7; v3 saves acquire
the previously absent container empty, while v4 missing data fails closed.
`resourceContainerInteraction.ts` owns reachable world admission, revision-bound
drafts and consume-once confirmation (arrival location is checkpointed before
a draft captures its revision); `ResourceContainerPanel.tsx` owns the native
modal and exact gram/derived kg presentation. TopDownView integrates cancellation
with the existing input/focus/scene path while retaining simulation state.


Hazard arithmetic (#788) is owned by the shared `core/src/survival/hazards.ts` and reduced rational
`core/src/crafting/exact.ts`. `core/src/survival/survival.ts` applies hazard damage inside the sole 60 Hz loop before healing;
`resourceSession.ts` commits exact HP/exposure/budgets in schema v7 before
publication. See [browser hazard invariants](../../implementation/browser-hazards.md) and the explicit,
separately built `tests/hazards.html` fixture; normal gameplay has no sources or
modules. Equipment, planetary sampling and unspecified categories remain future.

Generic count items (#786) use `registerCountItems` for immutable, fully validated
trusted definitions and `ResourceSession.changeItem` for revision-checked exact
add/remove under the same atomic persistence boundary. The session catalog flows
through gathering, storage capacity previews, payload and the unified HUD.
Schema v5 binds saved definitions to trusted authored metadata; older valid saves
have no count items and migrate without guessing weights. `countItemSession.test.ts`
and the non-shipping `tests/items.html`/`items.spec.ts` cover these paths. The
production catalog remains empty pending content approval.

## Future orbital navigation

[Navigation design](../../specifications/navigation/navigation-design.md) and [flight physics and power](../../specifications/navigation/flight-physics-and-power.md) govern the new target. Place physics, flight programs, energy settlement and durable state in authoritative backend domains; renderer and client commands cannot bypass them. Preserve deterministic state boundaries and verified single-clock integration.


Historical implementation notes, superseded examples and original wording: [pre-cleanup version](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/docs/technical-architecture.md). They are not current implementation or new requirements.
