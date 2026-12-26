---
title: "Feature maintenance map"
domain: "implementation"
status: implementation-record
---

Online client (#1217): `client/src/online/connection.ts` owns the socket, entry,
reconnect and requests. `world.ts` reads snapshots, `prediction.ts` and
`interpolation.ts` place characters between them, and `session.ts` joins these for
each display frame. `OnlineWorld.tsx` owns input and notices, `OnlineScene.tsx` the
picture, `groundArt.ts` the stones, `landingSite.ts` and `LandingSites.tsx` the choice of a landing site, `MeetingTargets.tsx` the choice of a ship to meet,
`OnlinePlay.tsx` the start screen and sign-in. `main.tsx` opens it at every
address, and `vite.config.ts` keeps the local game out of the build (#1219).
`online/notebook.ts` reads the private notebook and `OnlineNotebookPanel.tsx` shows it (#1302).
`core/src/ship/utility-locker.ts` owns the locker's build rules and `OnlineLockerPanel.tsx` shows them (#1326). Coverage:
`onlineConnection.test.ts`, `onlinePrediction.test.ts`, `onlineLandingSite.test.ts`, `onlineNotebook.test.ts` and built
`tests/online-world.spec.ts` and `tests/online-cutover.spec.ts`.

Equipment/storage and hazard presentation (#920): `EquipmentPanel.tsx` reuses the
shared industrial dialog; `equipmentUi.ts` owns confirmation drafts and read-only
admission explanations. `equipmentHud.ts` derives stable committed readouts and
sole-clock notices, rendered by memoized `EquipmentHud.tsx`. Production context
routing stays in `topDownActions.ts`, `topDownCommands.ts`, `TopDownView.tsx`.
`equipmentUi.test.ts` and `tests/equipment-ui.spec.ts` own focused coverage.

Spacesuit repair (#919): `gearBench.ts` owns exact repair requests/receipts and
final power charges; `resourceSession.ts` owns exclusive suit custody and atomic
restoration/claim. `scoutEquipment.ts` locks attached modules while reserved.
`suitRepair.test.ts` and production `REPAIR-919` cover the contract.

Gear Crafting Bench (#918): `gearBench.ts` owns trusted recipes/receipts and exact
work; `resourceSession.ts` owns schema v19, atomic reservations/claims and ordered
shared power. `ResourceContainerPanel.tsx` and its interaction adapter reuse the
industrial shell. Coverage: `gearBench.test.ts` and built `tests/gear-bench.spec.ts`.

Live planetary hazards (#917): `ResourceSession.currentEnvironment` owns physical
safe boundaries and the sole-clock bridge to `hazards.ts`; `equipment.ts` owns
identity/durability and destruction locations. `liveHazards.test.ts` and built
`tests/live-hazards.spec.ts` cover physical sampling, pause, wear and rollback.

# Feature maintenance map

## Browser session and world-view modules

`resourceSession.ts` retains the public single-writer facade and atomic storage
commit. `resourceCatalog.ts` owns trusted starter metadata and save/storage types;
`resourceSave.ts` owns fresh saves and versioned decoding, with physical location,
site and mining validation in `resourceSaveLocation.ts`. Read-only payload helpers
live in `resourcePayload.ts`. Inventory, machine, marker and Scout commands live
in `resourceInventoryCommands.ts`, `resourceMachineCommands.ts`,
`resourceMarkerCommands.ts` and `resourceScoutCommands.ts`; every write still
returns through the session commit. `resourceDeposits.ts` owns disposable deposit
projection; `resourceTick.ts` retains the existing ordered power, survival, hazard,
gathering and rollback sequence on the sole world clock. Existing imports from
`resourceSession.ts`, save versions and local-storage keys remain compatible.

`TopDownView.tsx` composes the writer, controllers and world UI. `useTopDownLoop.ts`
owns the existing RAF/input lifecycle; `TopDownScene.tsx` owns SVG presentation
and camera pointer input. `TopDownHud.tsx`, `TopDownHelp.tsx` and
`TopDownCockpit.tsx` own the HUD, controls dialog and lazy panoramic presentation.
These adapters do not create a second simulation clock or persistence writer.
The existing `TopDownScene` export through `TopDownView.tsx` remains available.

`worldView/` owns the approved N1 camera, scene and viewport. The online cockpit
(`online/OnlineCockpitView.tsx`, `online/cockpitWorld.ts`) and the isolated
`tests/world-view` and `tests/landing-preview` pages use it.


Adaptive metric UI (#910): `client/src/metricFormat.ts` owns display-only distance
and speed formatting, including the deliberate Bm (SI Gm) convention. Navigation
and contact components consume it; physics/storage/input units stay with their
existing owners. See [readout rules](../specifications/experience/hud-ui-style-guide.md#adaptive-metric-readouts-910),
`metricFormat.test.ts` and METRIC-910 browser coverage.

Browser mouse-first command UX (#894): `commandFeedback.ts` derives the compact
readout and `TopDownView.tsx` owns Cancel and Surface Help. `topDownCommands.ts`
marks approach routes with their object receipt sequence so later ground clicks
cannot show stale object results. `tests/command-feedback.spec.ts` owns the combined
built mouse journey and HUD/input/capacity negatives; see the
[mouse interaction contract](../specifications/experience/mouse-driven-2d-interactions.md#command-feedback-and-validation-894).

Browser object menus (#892): `topDownActions.ts` owns capability/action contracts and
live invocation guards; `ObjectContextMenu.tsx` owns clamping, keyboard navigation
and dismissal/focus. `topDownNavigation.interactiveAt` shares render ordering and
visibility with the scene; `TopDownView.tsx` dispatches to existing domain adapters.
`topDownActions.test.ts` and built `tests/object-context.spec.ts` own coverage.
Automatic approach/execution (#893): `topDownCommands.ts` owns bounded legal
endpoints, lifecycle/revalidation and consumed menu receipts. The existing
`cancelGroundMovement` path also cancels queued object commands; `TopDownView.tsx`
advances them after the ResourceSession update on the sole fixed clock. Domain
transaction and confirmation owners remain authoritative. Coverage belongs to
`topDownCommands.test.ts` and built `tests/auto-approach.spec.ts`; see the client
[command guide](../../client/README.md#automatic-approach-and-execution-893).

2D camera controls (#891): `topDownCamera.ts` owns presentation-local zoom,
bounded manual pan, follow restoration and the single-pointer drag lifecycle.
`TopDownView.tsx` owns SVG screen-CTM input, capture cleanup and focus priority;
`topDownRuntime.ts` retains the 60 Hz exponential follow and frame/chart handoff.
`topDownNavigation.ts` restores follow on movement requests and shares the live
camera projection. See `topDownCamera.test.ts`, `tests/camera.spec.ts` and the
[client camera guide](../../client/README.md#2d-camera-controls-891).

Core/Fabricator cross-feature QA (#880) belongs to `tests/vertical-slice.spec.ts`;
`tests/fabricatorFixtures.ts` shares valid prior-expedition seeds/control helpers
with console/marker visual negatives. See [acceptance and limits](browser-core-fabricator-vertical-slice.md#e08-built-production-acceptance-880).

Usable field markers (#879): `fieldMarker.ts` validates durable deployment and
bounded local guidance; `resourceSession.ts` owns atomic kit removal/placement and
v17 migration, and `resourceLedger.ts` conserves claimed = carried + deployed.
`MarkerDeployment.tsx` owns inventory review/cancel and `ExplorationHud.tsx` owns
flag projection, free rename and guidance selection. `fieldMarker.test.ts` covers
save/authority/receipts; `tests/fabricator-console.spec.ts` extends the built
mine-to-fabrication journey through deployment, guidance, negative/repeat captures
and reload. Evidence stays in ignored test output and CI artifacts.

Browser Fabricator console (#878): `ResourceContainerInteraction.ts` shares
reachable admission, draft transfers and cancellation across storage/Core/input,
then invokes `ResourceSession` start/claim. `ResourceContainerPanel.tsx` reads
trusted recipe/job/reservation/tray and Core receipts in the shared industrial
shell. `tests/fabricator-console.spec.ts` owns the built actual-control journey,
negative transactions/focus and three-viewport repeated captures in ignored output.
See [controls](../../client/README.md#reachable-fabricator-console-878).

Browser Energy Core console (#876): `ResourceContainerPanel.tsx` shares the
industrial transfer form/shell with storage and reads `ResourceSession` Core
state/receipts; `resourceContainerInteraction.ts` binds the reachable Core fixture
to its independent fuel store. Conversion-normalized draft signatures allow the
sole world clock to run while confirming exact live grams. Domain rejection and
atomic saves remain authoritative. `tests/core-console.spec.ts` owns built gather,
transfer/reload and 960/1280/1920 state/repeat/negative captures in ignored output.


Browser Core processing (#875): `scoutEnergyCore.ts` owns exact 60 Hz energy,
fuel ranking and consumer receipts; `resourceLedger.ts` validates converted gram
totals; `resourceSession.ts` commits schema v15 and prevents tick replay.
See [E03 contracts](browser-core-fabricator-vertical-slice.md#e03-deterministic-processing-and-power-api-875),
`corePower.test.ts` and built `tests/core-power.spec.ts`.

Combined planetary QA (#854): `tests/planetary-journey.spec.ts` owns restored Vesper multi-region mining/mark/storage/reload and corrupt-save UI. `npm run test:planetary` selects the affected existing domain browser owners; see [acceptance routing](../engineering/browser-planetary-qa.md).

Browser field exploration (#852): `exploration.ts` owns physical landmark identity,
explicit versioned field-mark commands and local walking-fix policy;
`ExplorationHud.tsx` owns the notebook, projected known-place cues and on-demand
Scout guidance. `topDown.css` reserves a separate bottom column while guidance
is visible; the viewport geometry and repeat captures in `tests/exploration.spec.ts`
guard it against interaction/command panel overlap (#902).
`ResourceSession.fieldMarks` reads durable schema-v13 observations;
`walkingFix` retains its session-local uncertainty policy. `expeditionJournal.ts`
owns bounded physical visits and strict observation replay (#853). Tests: `exploration.test.ts` and built
`tests/exploration.spec.ts`. See [surface contract](browser-planet-surface.md#field-exploration-and-local-scout-guidance-852).


Cross-phase browser flight QA (#845): `tests/flight-loop.spec.ts` owns the fresh
built-route loop; `tests/landing.spec.ts` owns synthetic approach negatives and
sample-body revisit. `scripts/negative-navigation.mjs` verifies broken launch and
touchdown transitions fail the real loop. See the [active contract](browser-launch-landing.md).

> **Current browser scope:** Start with [code-checked implementation and validation routing](current-client-status.md). Native crate, tooling and build sections below are historical; they require the archived revision and do not gate routine 2D work.

Production landing presentation (#844) belongs to `landingHud.ts` (scanner-only
identity, surface-relative telemetry and real-plan progress), `PanoramicNavigation.tsx`
(compact accessible control), and the `TopDownView.tsx` session command adapter.
`ResourceSession.scoutActionDenial` shares domain/site checks without mutation;
verified touchdown returns the observing pilot to the ship interior and saves the
matching surface. Whole-ship destruction blocks walking and interaction.
See `landingHud.test.ts` and `tests/landing.spec.ts`; the domain planner and
2D destination/door owners remain below.

Assisted landing (#843) belongs to `client/src/landing.ts`: scanner/speed/range
admission, captured rotating-frame trajectory and continuous analytic safety
bounds. `scoutLocation.ts` supplies validated sites, `navigationRuntime.ts` owns
sampling/automatic touchdown on the sole clock, `scoutSave.ts` validates resume,
and `resourceSession.ts` restores saved local terrain on arrival. See the
[landing contract](../../client/README.md#assisted-landing-domain-843).
`landing.test.ts` and `tests/flight.spec.ts` LANDING-843 cover the domain and
production interruptions/reload; #844 owns landing presentation.

Surface-site mapping (#842) belongs to `client/src/surfaceSite.ts` (body-fixed
metres, versioned physical regions, tangent basis, sparse patch and safe footprint).
`planetarySite.ts` remains the authored Vesper source owner. `scoutLocation.ts` /
`scoutSave.ts` / `navigationRuntime.ts` share the saved target/departure address;
`resourceSession.ts` owns v11 site snapshots and unique resource depletion.
See the [surface contract](../../client/README.md#deterministic-surface-sites-842)
and [save continuity](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/docs/save-contract.md#browser-surface-region-continuity-842).

Browser canonical surface (#847): `planetDefinition.ts` owns frozen publications
and compatibility; `authoredSurface.ts` owns physical Vesper overrides;
`surfaceCoordinates.ts` owns body-fixed regions, tangent charts and neighbors;
`planetSurface.ts`/`surfacePhysics.ts` own authoritative samples and shared
collision. `surfaceSite.ts` adapts #842 landing and legacy saves without rekeying.
P02 `planetGeology.ts` owns revision-2 relief/provinces and bounded swept slope/landing probes; `GeneratedGround.tsx` reads that same data for a bounded physical preview. `resourceSession.ts` binds one revision per body/save. See [browser planet surface](browser-planet-surface.md), `planetGeology.test.ts`, `planetSurface.test.ts` and `tests/terrain.spec.ts`.

Browser mineable deposits (#851): `planetDeposits.ts` owns the supplemental
resource publication and bounded immutable candidates; `resourceSession.ts` owns
source registration, canonical initial-mass validation, exact depletion deltas
and the existing atomic ledger/work loop. `tests/deposits.spec.ts` covers generated
source cues, mining, eviction and reload. See [surface resource contracts](browser-planet-surface.md#geology-driven-mineral-deposits-851).

Browser continuous walking (#849): `regionStream.ts` owns bounded immutable
region/sample residency, prefetch and counters; `topDownRuntime.rechartWalking`
and `topDownFrames.walkingFrames` own physical chart handoff and Scout projection.
`resourceSession.ts` preserves/validates optional player chart metadata without
putting baseline caches into saves. `tests/streaming.spec.ts` owns built keyboard
out/back/reopen evidence; see [surface contracts](browser-planet-surface.md#continuous-regional-walking-and-cache-849).

Browser cross-view interaction/feedback (#830): `ui/interaction.ts` owns utility
and modal Escape ordering and safe focus return; `ui/Feedback.tsx` and
`ui/feedback.ts` own accessible priority/deduplication and modal warning mirrors.
Domain owners still provide authoritative condition/transaction state. Local
originals/logs use ignored `client/test-results/`; new delivery summaries belong
in the PR and existing CI artifacts, not committed report folders.


Browser shared UI visual QA (#831): `tests/expedition-captures.spec.ts` extends the
existing Playwright setup with gallery, built cross-view and sensor/bright-context
captures. `scripts/ui-reference.ts` enforces registered, hash-bound reference
comparisons using the existing pixel policy; `scripts/negative-ui.mjs` proves real
CSS and focus defects fail. `tests/expedition-baselines/` owns reviewable reference
fixtures, while original/repeat/diff/state evidence stays in ignored test output.
See the [client command and reference workflow](../../client/README.md#cross-view-expedition-interface-visual-regression-831).


[Architecture baseline and ownership audit](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/docs/architecture-baseline.md) records measurable refactoring priorities (#638).

Responsive edge tracks and actual scanner/FOV/velocity readouts (#907) belong
to `PanoramicNavigation.tsx` / `panoramic.css`; compact contact selection and
full-viewport marker projection remain in `PerspectiveContacts.tsx`.
`tests/panoramic.spec.ts` HUD-907 owns responsive geometry/hit-target, repeat
and negative-overlap evidence. See the [instrument guide](../../client/README.md#responsive-panoramic-instruments-907).

The production cockpit presentation is `PanoramicNavigation.tsx`, composed by
`TopDownView.tsx` with a shared `NavigationRuntime` and session-local
`ObservationCameraState`. The 2D owner runs the sole production navigation clock;
the panoramic component receives `advanceSimulation={false}`. Production flight
(#841) consumes `NavigationRuntime.pilotInput` from that world clock; cockpit
Take off admission reads `ResourceSession.scoutCommandDenial` and dispatches its
revision-bound transition. Observation unmount releases held steering, preserving
selected throttle and the trajectory. Observation input
belongs to `ObservationCamera.tsx`, physical sky to `OpticalSky.tsx`/`opticalSky.ts`,
catalog-kind art swatches to `bodyPalette.ts` (shared with `terrainIllustration.ts`),
scanner-gated markers/actions to `PerspectiveContacts.tsx`/`contactCommands.ts`,
and compact orientation UI to `OrientationCompass.tsx`. #908 scanner marker states
belong to `PerspectiveContacts.tsx` / `sensorMarkers.css`; active landing supplies
the optional destination ID and existing contact warnings supply danger text.
See the [marker contract](panoramic-navigation-design.md#targeting-and-orientation-refinement-908). `App.tsx`,
`CameraControls.tsx`, `ContinuousContacts.tsx` and `ShipVectorGuides.tsx` remain
isolated orthographic flight fixture owners at `/?scene=radar`.
Panoramic acceptance (#816) extends the existing navigation-captures project in
`tests/panoramic-captures.spec.ts`, optical/sensor regressions and the existing
negative scripts; `scripts/negative-panoramic.mjs` proves one expected-image
mutation fails. References share the existing manifest and human-approval gate.
Panoramic styling consumes the shared `ui/tokens.css` and `ui/primitives.css`
presentation classes; native control handlers and domain owners stay in place.
`HUD-STYLE`/`HUD-BRIGHT` cover viewport contrast and focused warning summaries;
see [#828](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/reports/issue-828/README.md).
See the [browser verification contract](../../client/README.md#deterministic-navigation-regression-750).
`scoutLocation.ts` owns the shared live lifecycle, registered surface binding and
explicit maneuver endpoints (#838); `scoutSave.ts` validates durable ship/scanner
snapshots. `NavigationRuntime.clock.state` delegates to that same location rather
than storing another pose. `ResourceSession.transitionScout` admits powered-seat,
revision-bound commands and publishes them only with an atomic resource save.
The 2D fixed-step adapter advances navigation once per world tick. Detached frames
reject cross-frame conversion and filter planetary rendering, reach and collision.
`scoutFlight.test.ts` and `tests/flight.spec.ts` exercise the lifecycle and reload.
`takeoff.ts` owns the deterministic 360-tick launch profile, finite thrust/mass
admission and swept collision preflight (#840). `ScoutLocation.launch` persists
its admitted tick and mass; `scoutSave.ts` validates the sampled pose on reload.
`NavigationRuntime` samples the trajectory on its existing sole clock and hands
off automatically; pilot `finish-takeoff` is rejected. Domain tests live in
`takeoff.test.ts`; `tests/flight.spec.ts` exercises the production tick after an
authorized domain command, cockpit exit and blur. Command/progress UI is L04.
`scoutDoor.ts` owns the saved aft door projection, operation and threshold guard
(#839); `scoutLocation.takeoffDenial` owns physical launch admission, and
`ResourceSession` adds live cockpit/revision/survival/occupant/work authorization.
`scoutDoor.test.ts` covers denials, atomicity and migration;
`tests/boarding-door.spec.ts` repeats the built keyboard/mouse journey and captures
open/closed/occupied feedback. Original artifacts stay in ignored test output.
The shared 2D world is owned by `topDownRuntime.ts`/`topDownFrames.ts`, collision
and reach by `topDownInteraction.ts`, doorway ownership/location snapshots by
`topDownTraversal.ts`, Scout artwork/labels by `scoutLayout.ts`,
walking step, swept collision, aft threshold and Scout footprints by the shared
`core/src/movement/` (tested in `core/test/movement/`),
fixed site/source identity and outdoor spawn by `planetarySite.ts`,
local cockpit occupancy/power/control by `cockpit.ts`,
whole-litre/gram resource arithmetic by `resourceInventory.ts`, gathering/save
transactions and payload by `resourceSession.ts`,
original illustration authoring by `TopDownIllustration.tsx`, fixed-resolution
sprite caching by `topDownSprites.tsx`, and SVG/input/gameplay composition by
`TopDownView.tsx`. Tests live in `topDown.test.ts`,
`planetarySite.test.ts`, `topDownTraversal.test.ts`, `cockpit.test.ts`,
`resourceInventory.test.ts`, `resourceSession.test.ts`, `tests/gathering.spec.ts`,
`tests/top-down.spec.ts` and `tests/cockpit.spec.ts`. See the client guide for fixture boundaries.
`core/src/survival/survival.ts` owns active ticks, meter bounds, starvation, recovery and movement/action policy; `ResourceSession` persists schema v10 and launch credit. `TopDownView` owns pause/HUD. See [browser survival](browser-survival.md), `survival.test.ts` and `tests/survival.spec.ts`.

`core/src/survival/hazards.ts` owns temperature/exposure/protection arithmetic and events; `exact.ts`
owns reduced rational state. `survival.ts` advances hazard damage on its sole
60 Hz clock; `resourceSession.ts` commits exact health/exposure/budgets atomically.
See [browser hazards](browser-hazards.md), `hazards.test.ts` and the separately
built non-shipping `tests/hazards.spec.ts` fixture.
The rules shared by the browser and Core live in `core/src/`, and the client files
of the same names re-export them. `core/src/flight/` owns the funded N4 kernel,
rotation, relative flight and the Vesper kernel. `core/src/survival/` owns hazards,
hunger, fatigue and health. `core/src/ship/module-progression.ts` owns module wear,
upgrades and repair, using item costs from `core/src/crafting/counted-maintenance.ts`.
Compiled checks are in `core/test/flight/`, `core/test/survival/` and
`core/test/ship/module-progression.test.cjs`; detailed cases stay beside the client
re-exports. The live region runs health, hunger and fatigue in `core/src/online/vitals.ts`.
`core/src/flight/scout-flight.ts` owns the takeoff and landing programs, `core/src/flight/meeting.ts` the way to another ship or the station and to its port, `core/src/flight/spin.ts` turning with real torque, `core/src/world/station.ts` the station's published motion, and `core/src/online/flights.ts` runs them
live and keeps docked pairs together. `core/src/stabilization/scout-units.ts` holds the values and physics of stabilizers, `core/src/ship/stabilizer-custody.ts` moves units between a storage and a hull, and `core/src/online/stabilizing.ts` runs them live. `core/src/online/crashes.ts` turns a destroyed Scout into a wreck. `core/src/wrecks/orbital-wreck.ts` holds the values of the wreck in orbit, and `core/src/online/orbital-wrecks.ts` brings it. `core/src/online/walking.ts` moves people on the ground, aboard Scouts and in wrecks. `core/src/online/loot.ts` shows public loot from its canonical records, and `core/src/loot/deliberate-drop.ts` creates it when a player drops something. `core/src/loot/scout-policy.ts` holds the live grades, and `core/src/online/lifetimes.ts` ends what has lain there long enough. `core/src/online/scanner.ts` finds ships, wrecks, planets and stars, and its power is part of `core/src/ship/machines.ts`. The region wears the Core and thrusters. `core/src/world/environment.ts` publishes the conditions of a planet, and `core/src/online/exposure.ts` applies them to characters and their suit modules.
`simulation.ts`, `contact.ts`, `takeoff.ts` and `landing.ts` remain the browser's
unlimited-energy prototype.
Resource conservation is owned by `resourceLedger.ts` (validated graph, exact
transfer, store mass); `resourceInventory.ts` owns shared player constraints;
`resourceSession.ts` owns schema v10, trusted count-item registration/transactions, lossless v1–v5 migration and atomic publication.
`scoutResourceContainer.ts` declares the stable Scout store; its domain tests cover
50 kg capacity, migration and production transfers. `resourceContainerInteraction.ts`
owns shared-world admission, draft/confirmation and cancellation;
`ResourceContainerPanel.tsx`/`resourceContainer.css` own the machine content; shared `ui/primitives.tsx` EquipmentDialog owns its
industrial shell, modal focus and scoped presentation.
`tests/storage.spec.ts` covers the built gather/store/reload loop and errors. Tests are colocated; `tests/gathering.spec.ts` covers the built mining/save adapter.
`observationCamera.ts` owns captured one-shot camera interpolation and cancellation;
`contactCommands.ts` owns scanner/grounding/flight command guards, and
`PerspectiveContacts.tsx` renders live command availability and observation help.
`ObservationCamera.tsx` routes manual view cancellation; `simulation.ts` retains
ship-only alignment and steering cancellation. See `contactCommands.test.ts`,
`observationCamera.test.ts` and `tests/look-at.spec.ts` (shared grounded Scout and
standalone flying fixtures). Production panoramic composition remains #815.
The crate map below describes the removed native architecture at historical revisions.

Browser acceptance uses [review in the active Codex chat](../engineering/independent-game-qa.md)
and the existing Navigation client functional/visual CI. The automated #752
handoff/status/scheduled-review runtime is retired; do not restore extra review
jobs or require separate-agent identity records.

For historical native work, start with the affected row, then read that crate's `README.ai.md`,
`architecture.md` and `invariants.md`. Paths below are repository-root-relative;
Rust tests are generally inline `#[cfg(test)]` modules. Run focused checks while
iterating and the [applicable validation gates](../engineering/validation.md) before completion.

| Feature | Owner and source entry points | Contracts/tests | Native scenarios |
| --- | --- | --- | --- |
| Durable active run | persistence `src/storage.rs`; runtime `src/checkpoints.rs`, `session/persistence.rs`, `app.rs` | [Save contract](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/docs/save-contract.md); fault injection, 60s/event scheduling, native restart/fallback, 500 fragments | Normal play startup/exit; E2E/benchmark isolated; expanded signoff #375/#376 |
| Lifecycle, resize, recovery, clocks | runtime `src/app.rs`, `app/native.rs`, `frame_clock.rs`, `update_clock.rs`, `main.rs` | runtime invariants; inline clock/native tests | `landed-earth.json`, `orbit-earth.json`; root native smoke for resize/minimize/close |
| Rendering, depth, lighting, instruments | renderer `src/lib.rs`, `spheres.rs`, `ship_mesh.rs`, `cockpit_instruments.rs`, `overlay.rs`, adjacent WGSL | renderer invariants, `sphere-rendering.md`, inline tests and CPU/shader layout; single `Monitor_Wide` contract and cached 1536×256 dashboard | `lower-cockpit-windows.json`, `cockpit-nose-starboard.json`; `evidence/cockpit-wide-monitor{,-space}.json` and visual tour |
| Shared vector arithmetic | math `src/lib.rs`; character/ship and runtime fragment/carrying consumers | math architecture/invariants; arithmetic/handedness/precision tests; domain normalization/quaternion tests | Existing movement, flight and fragment scenarios |
| Terrain definitions/contact/streaming | world src/terrain/ and mining.rs; runtime terrain.rs, terrain_patches.rs, resource_presentation.rs; renderer terrain.rs/terrain.wgsl; character state.rs/controller/surface.rs; ship terrain_landing.rs; physics lib.rs/sleep.rs | [terrain contract](https://github.com/mr-exception/salimon/blob/8f112bb6e6be9f813174efb47d706a8601930d04/client/world/terrain-contract.md), [integration/budgets/validation](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/docs/terrain-validation.md); golden, slope/jump, footprint, contact/sleep, border/topology/precision/cache regressions | terrain suite: Earth/Moon/Mars plain/crater, touchdown, mining/carrying/streaming and steep-site rejection; reference terrain-render-smoke |
| Coordinates, catalog, landing geometry | world `src/lib.rs` facade; `coordinates.rs`, `catalog.rs`, `geometry.rs`, `proximity.rs` | world invariants, `solar-system-layout.md`, `coordinate-strategy.md`, inline catalog/coordinate/geometry/proximity tests | `orbit-earth.json`; F2/N/1–6 precision tour |
| Precision fixtures and engineering camera | world `src/precision.rs`, `camera.rs`; root public reexports in `lib.rs` | world coordinate strategy/invariants; inline precision and deterministic camera-tour tests | F2/N/1–6 precision tour |
| Flight, assists, cockpit authority, airlock | ship `src/lib.rs` facade, `state.rs`, `orientation.rs`, `controller/{mod,flight,steering,assist,door,cockpit,telemetry}.rs`; runtime `session.rs`, `session/interaction.rs`, `app/input.rs`, `app/interaction.rs`, `app/scene.rs`, `action_bar.rs` compose | ship architecture/invariants, inline motion/assist/door tests | `orbit-earth.json`, `space-airlock.json`, `lower-cockpit-windows.json` |
| Modular structural foundation | ship `src/structure/{mod,grid,persistence,assembly,tests}.rs`; `src/mass.rs` namespace | [Structure architecture](https://github.com/mr-exception/salimon/blob/8f112bb6e6be9f813174efb47d706a8601930d04/client/ship/architecture.md#portable-structural-foundation-541), ship invariants; headless six-face, multi-deck, removal, damage, identity, mass and save tests | No live runtime composition in #541; placement/construction integration remains #542–#550 |
| Walking, gravity, hull collision, EVA | character `src/controller/{mod,interior,doorway,surface,eva,camera}.rs`, `collision.rs`, `layout.rs`, `queries.rs`; runtime `session.rs`, `session/frames.rs` compose ship snapshots | character architecture/invariants; mode-local collision/gravity/EVA tests and `controller/collision_tests.rs`; generated `spatial_contracts.rs` | `cockpit-nose.json`, `space-airlock.json`, `moving-eva.json`, `nearby-eva.json` |
| Fabricator recipes, storage, queue, tray and consumables | fabrication `src/{mass,recipes,machine,inventory}.rs`; runtime `session/{fabrication,crafting_ui,consumable_wheel}.rs`, `app/input.rs` | fabrication architecture/invariants; `tests/fabricator.rs`; integer/atomic/FIFO/power/mass regressions | Runtime scenarios are #347; native signoff #348 |
| Resource identities/generation/streaming | world `src/resources.rs`, `resource_distribution.rs`, `resource_generation.rs`, `mining.rs` | `resource-contracts.md`, world invariants; inline generation/session tests | `resource-deposits.json`, `resource-streaming.json` |
| Equipment toolbar state/input | runtime `equipment.rs`, `session.rs`, `app/input.rs`, `automation.rs` | five-slot/loadout/selection tests, carrying-lockout and view-gating tests; runtime invariants | `carrying.json` five-slot selection, empty-slot mining rejection and F pickup/drop; synchronized evidence captures equipped/empty/carrying/post-drop states |
| Equipment toolbar HUD | runtime `equipment.rs` presentation mapping / `app.rs` redraw; renderer `equipment_toolbar.rs`, `overlay.rs`, `lib.rs` | renderer DTO/raster/cache/DPI/stacking tests; runtime mapping tests | `evidence/equipment-toolbar.json`; native resize/F2 |
| Mining and resource UI | world `src/mining.rs`, `spherical_mining.rs`, `sphere_session.rs`, `resource_fragments.rs`; runtime `equipment.rs` equip authority, `mining.rs`, `reticle.rs`, `resource_context.rs`, `resource_presentation.rs`, `action_bar.rs`; renderer `held_item.rs` / `held_item.wgsl`, `overlay.rs` / `overlay.wgsl` | world extraction/mass tests; runtime input/presentation and scenario contracts | `mining.json`, `mining-emission.json` (continuous cap/release), `resource-loop.json`; evidence `mining-tool.json`, `world-prompts.json` |
| Carrying, transfer, fragment motion/contact | world `src/carrying.rs`, `mining.rs`, `resource_fragments.rs`; runtime `session.rs` F priority, `mining.rs` resource/cargo owner and tool input, `carrying.rs`, `fragment_physics.rs` adapters; physics `src/lib.rs` / `src/broad_phase.rs` / `src/convex.rs` / `src/sleep.rs` rules | world identity/mass/one-object invariants; physics motion/contact/step tests; runtime frame/placement/session tests | `carrying.json`, `fragment-transfer.json`, `resource-loop.json` |
| Automation, staging, packaged input | runtime `src/automation.rs`, `e2e.rs`; `scripts/salimon_test.py`, `build_game.py`, `packaged_smoke.py` | runtime protocol/scenario tests; `scripts/test_*.py`; scripts README/BUILDING/PACKAGED_SMOKE | default suite, `--group resource-collection`, `--group ship-eva`; packaged smoke |
| Asset authoring and spatial contracts | `models/tools/`, `models/assets/ships/salimon-scout/{export,validate,spatial_contracts}.py`; renderer `ship_mesh.rs`; generated character layouts | models contracts/manifest, scout preservation metadata, `models/tests/`, asset README | cockpit/door/lower-window routes and applicable evidence variants |
| Observational diagnostics | diagnostics `src/lib.rs` facade/DTOs, `aggregation.rs` window/cadence/statistics, `format.rs` rows/units, `raster.rs` font/RGBA; runtime `app/diagnostics.rs` snapshot/frame mapping | diagnostics architecture/invariants and owner-local tests | F3 native smoke; never authoritative gameplay state |

All `src/` paths in the table are under the named `client/<crate>/` unless stated
otherwise. Scenario paths are under `scenarios/`; screenshots are in corresponding
`scenarios/evidence/` routes. Evidence proves a recorded revision, not future
behavior or hardware performance.

## Broad source files

`runtime/src/session.rs` owns portable gameplay commands, snapshots and update order.
`runtime/src/app.rs` coordinates native events, presentation snapshots,
automation dispatch and renderer recovery. Private `runtime/src/app/{input,interaction,scene,diagnostics,native}.rs`
own key translation, prompt mapping, renderer DTO mapping, observational
diagnostics and window/cursor helpers respectively. Portable frame adapters and
interaction gates live in `session/`.
Helper tests live with these owners; update order remains in `session.rs`; frame/interaction gates live in `session/`.
Clocks, E2E protocol, mining/carrying,
fragment frame/session adapters and resource presentation have separate internal modules.
Physical-object rules live in `physics/src/lib.rs`, not the native composition layer.
Route changes to these modules before growing the event-handler composition.

`character/src/lib.rs` is the public facade. Typed controls and environmental
contracts live in `input.rs` and `state.rs`. `controller/mod.rs` owns private
state and update dispatch; `controller/{interior,doorway,surface,eva,camera}.rs`
own mode behavior and look/snapshots, with adjacent regression tests.
`layout.rs`, `collision.rs`, `queries.rs` and `math.rs` own shared geometry,
sweep/sliding, sight/placement and character vector policy. Controller collision
regressions and shared fixtures are in `controller/collision_tests.rs` and
`controller/test_support.rs`. Generated anchor/engine layouts remain at their
existing paths and come from the scout exporter. Keep portable movement here
and native events in runtime.

`ship/src/lib.rs` is the public facade and constants. `ship/src/state.rs` owns
pose/snapshot DTOs; `orientation.rs` owns ship-local quaternion/normalization
policy. `controller/mod.rs` owns private authoritative state, construction,
update dispatch and snapshot composition. Child `controller/{flight,steering,assist,door,cockpit,telemetry}.rs`
own direct flight/collision, ramped rotations, captured assist paths/interlocks,
airlock permissions/animation, authority/messages and instrument observation.
Existing regression tests live alongside those owners, including all-body assist
timing and quaternion boundaries. Ship may consume world/math contracts; it does
not own renderer meshes, native input or character movement.

Ship/character/fragment render interpolation: `client/runtime/src/session/presentation.rs`,
`fragment_physics.rs` and `app.rs`; tests live with presentation and the fragment
adapter. See the [coherent presentation contract](https://github.com/mr-exception/salimon/blob/8f112bb6e6be9f813174efb47d706a8601930d04/client/runtime/architecture.md#bounded-gameplay-ticks-and-fragment-interpolation-159).

Frame/size boundaries: see the [typed boundary inventory](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/docs/technical-architecture.md#position-boundaries-and-resource-dimensions-311).
Character `points.rs` / `state.rs` own the narrow position DTO/conversion API;
runtime anchor storage/presentation and physics/renderer mesh-scale consumers must
be migrated together. World owns analytic fragment radius/diameter.

Historical implementation notes, superseded examples and original wording: [pre-cleanup version](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/docs/maintenance-map.md). They are not current implementation or new requirements.
