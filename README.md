# Salimon

> **2D documentation:** [Current browser status](docs/current-client-status.md) and [complete migration register](docs/2d-migration-register.md). Rust gameplay/3D model notes in the historical section are not the active client.

The browser client opens the expedition menu. A journey takes place in a
continuous overhead Scout and planetary world, with panoramic observation from
the cockpit. The built client also serves an [About Salimon page](client/about.html).
Start with [the client guide](client/README.md) and
[the playable foundation guide](docs/playable-2d-foundation.md) and
[current implementation and contract routing](docs/current-client-status.md).
Development issues follow the [acceptance policy](docs/acceptance-policy.md) and
include an evidence report and review in the active chat before merge.
With Node >=22.18:

```sh
cd client
npm ci
npm test
npm run build
npm run dev
```

Walking, doorway traversal, cockpit seating, gram-based mining and browser-local
inventory/depletion/location saves are implemented. Browser ship motion, scanner
and simplified contacts are implemented; the sample
catalog is illustrative and energy is unlimited. The text below preserves the
historical native architecture and does not describe migrated browser gameplay.

The current 2D world also supports player gathering: **Equip gathering tool**,
approach a mineral outcrop or plate colony, then **E / Gather** for up to 1 kg/s.
One 10 kg weight cap and 12 shared slots apply; no volume limit. Completed transfers,
source depletion and player location save locally in this browser. See the
[resource guide](docs/resource-inventory-and-gathering.md) for controls, interruptions
and save behavior. Ship processing and multiplayer remain future work.

## Run the browser client with Docker

Requires **Docker Engine/Desktop with Docker Compose v2**. From the repository
root, build the React/Vite client and serve its production static files through
Nginx:

```sh
docker compose up --build -d
```

Open **http://localhost:8080**. The host port defaults to `8080`; to use
another port (for example, `3000`):

```sh
SALIMON_PORT=3000 docker compose up --build -d
```

Check server output with `docker compose logs -f client`. Stop the service
with `docker compose down`. Repeat `docker compose up --build -d` after making
client changes to rebuild the production bundle.

The root [`docker-compose.yml`](docker-compose.yml) builds
[`docker/Dockerfile.client`](docker/Dockerfile.client) with `client/package-lock.json`, then
serves the resulting `client/dist/` from Nginx on container port `80`.
The runtime container does not run Node/Vite, does not hot-reload source and
does not include a game backend. For live development, use the Node commands
above. `docker/nginx.conf` supports client-side routes and returns 404 for
missing compiled assets.

## Historical native reference

Everything below describes the archived Rust client, including its build commands
and hardware context. It does not govern routine browser work. Removed source
links point to a pinned historical revision; use the current routing guide above.


Salimon is a space exploration game built around a custom Rust runtime. The
current implementation extends the **Phase 0 — Technical Feasibility Showcase**
with mining, physical fragments, carrying and EVA: a native-first, client-only
prototype using a custom `wgpu` renderer. See [current scope](docs/project-phases.md).
Native build scripts target
macOS, Windows, and Debian-based Linux; web remains a later target. The reference performance machine is an Apple M1 iMac
(`iMac21,1`, model `Z12X002L9GR/A`) with 8 CPU cores, 8 integrated GPU cores,
and 16 GB unified memory.

The custom scout has a broad living cabin, panoramic side/rear windows,
a central Energy Core, warm materials and detailed aft thrusters. Its compact
nose and shorter cockpit glazing keep the exterior silhouette streamlined.
One center cockpit console carries one wide monitor showing persistent velocity
direction/speed, heading angle, signed throttle/acceleration, total mass, Core
energy, nearby-body relative speed and reverse-braking estimates. A bounded flight
preview shows approximate contact or minimum altitude, numerical difference and
age, with held-input/power validity warnings; it never steers the ship. See the
[navigation contract](docs/universe-navigation.md). A separate
physical Core monitor shows conversion, consumption, depletion and warnings. Routes on both sides
let the player walk past the console into the cockpit nose. Loose fragments can
be dropped on the cabin deck and pile up; the separate cargo module is removed. See
the [ship asset guide](https://github.com/mr-exception/salimon/blob/8f112bb6e6be9f813174efb47d706a8601930d04/client/assets/ship/README.md).
The native client starts outside the custom
Salimon scout landed on Vesper in Nacre Reach (over 30 light-years from Earth), with portable character/ship state, runtime-loaded
GLB geometry, walking, free mouse look, jumping, cockpit interaction, a landed/open-space
door, and radial surface traversal.

## Source of requirements

Verification follows the [cloud and human workflow](docs/verification-workflow.md):
AI runs reproducible cloud checks and delivers a PR; instructed human reviews
return evidence to Codex. Routine feature delivery does not require M1 access.
Hardware-specific performance and platform claims retain their actual context.

The [project documents](docs/README.md) and
[GitHub issues](https://github.com/mr-exception/salimon/issues) are the source of
truth. Start with the [current scope](docs/project-phases.md),
[technical architecture](docs/technical-architecture.md), and the active issue's
linked contracts. Check an issue's
**Blocked by** section before work. [AGENTS.md](https://github.com/mr-exception/salimon/blob/8f112bb6e6be9f813174efb47d706a8601930d04/AGENTS.md) describes the
contributor workflow. The checked-in [Phase 0 evaluation](docs/phase-0-evaluation.md)
records the go-with-revisions decision, benchmark evidence, limitations, and
required follow-up before Phase 1.

## Repository boundaries

```text
salimon/
├── Cargo.toml          # Workspace metadata, members, and shared lints
├── Cargo.lock          # Committed dependency resolution
├── models/            # Offline 3D authoring workspace and shared contracts
├── core/
│   └── README.md       # Future backend boundary; no backend implementation
└── client/
    ├── runtime/        # salimon-client lifecycle and composition executable
    ├── math/           # Dependency-free shared f64 component arithmetic
    ├── physics/        # Portable fragment motion/contact rules
    ├── renderer/       # salimon-renderer GPU library and presentation
    ├── world/          # Catalog, coordinates, resource generation, mining and carrying
    ├── character/      # Portable first-person movement and gravity transitions
    ├── ship/           # Portable ship pose, cockpit authority, motion, and door state
    ├── platform/       # Future native window/input/platform adapters
    ├── assets/         # Runtime exports and legacy editable sources
    └── diagnostics/    # Engineering metrics and overlay rasterization
```

`client/runtime/`, `client/renderer/`, `client/world/`, `client/character/`,
`client/ship/`, `client/math/`, `client/physics/` and `client/diagnostics/` are Cargo packages. World owns portable coordinate
and camera state; the runtime drives native lifecycle and maps typed snapshots;
diagnostics aggregates and rasterizes the engineering view; the renderer owns
camera-relative GPU conversion, reverse-Z depth, `wgpu` resources, and
presentation. Assets owns the custom scout's checked-in glTF interchange,
packaged GLB, texture and runtime metadata; `models/` owns its Blender source,
export adapter and validation tools. The renderer loads that checked-in GLB without depending on ship state. See
[client/README.md](client/README.md) for the dependency boundaries.

The [3D authoring workspace](https://github.com/mr-exception/salimon/blob/8f112bb6e6be9f813174efb47d706a8601930d04/models/README.md) defines shared contracts for future
Blender-authored ships, resources, items, structures, props, characters, and
vehicles. Editable new sources belong in `models/`; validated runtime exports
belong in `client/assets/`. The scout uses Blender source with shared
export/validation and a ship category adapter that also derives spatial Rust
layouts from authored proxies/markers. Blender is optional for authoring and
is never required by normal client builds.

## macOS setup

1. Install Apple's Command Line Tools if needed: `xcode-select --install`.
   Check the selected tools with `xcode-select -p`.
2. Install Rust through [rustup](https://rustup.rs/), then open a new terminal so
   `cargo` and `rustup` are on `PATH`.
3. From this repository, install or update the stable tools:

   ```sh
   rustup toolchain install stable --profile minimal --component rustfmt --component clippy
   rustc --version
   cargo --version
   ```

`rust-toolchain.toml` selects stable Rust and the formatting/linting components.
The workspace uses Rust 2024 and requires Rust 1.89 or newer. The stable channel
is intentionally not an exact compiler pin; record compiler versions when
reporting validation or performance. The dated
[reference evaluation](docs/phase-0-evaluation.md) records Rust/Cargo 1.89.0
on native Apple Silicon macOS (`aarch64-apple-darwin`); it does not certify
other machines or current revisions. The first build may need network access to
download the locked `winit`
and `wgpu` dependency graph. Running the client needs no external account connection.

## Build and run

For standalone native debug/release executables on macOS, Windows, and Debian
Linux, use `python3 scripts/build_game.py --profile release` (`python` on
Windows). See [native build documentation](https://github.com/mr-exception/salimon/blob/8f112bb6e6be9f813174efb47d706a8601930d04/scripts/BUILDING.md) for prerequisites,
output locations, failure handling, and the single Ubuntu source-build CI check.
[Nightly verification and weekly benchmarks](docs/periodic-ci.md) publish Actions
summaries and a history dashboard without adding slow PR checks.

Run declarative native E2E scenarios with `scripts/salimon-test suite` or
`scripts/salimon-test run scenarios/landed-earth.json`; see
[runner documentation](https://github.com/mr-exception/salimon/blob/8f112bb6e6be9f813174efb47d706a8601930d04/scripts/README.md) for the scenario format and JSON results.
Use `scripts/salimon-test run scenarios/cockpit-nose.json` to check the new
walking routes on both sides and unified console.

Run these commands from the repository root:

```sh
cargo build --workspace --locked
cargo run --locked -p salimon-client
```

The run command opens the native **Salimon** journey window. A responsive
menu reads, catches up and verifies the checkpoint, then prepares the current
region before Continue is available. A fresh journey starts beside the landed
Scout on Vesper. Enter Continue captures the cursor for mouse look. Use **WASD** to walk, the mouse to look, and
**Space** to jump. During open-space EVA, **WASD** translates relative to the
view (including pitch), **Space** ascends, and **Left Shift** descends. Release
translation input to stop assisted relative movement while retaining inherited
ship velocity. Press **E** near the cockpit to enter or leave
control instantly; press **E** near the aft door to open/close it while landed or in open space beyond the nearby-body threshold.
Gameplay **1–5** selects one of five equipment slots (slot 1: mining tool;
slots 2–5: empty). Pickup clears selection; carrying blocks selection, and
dropping leaves it deselected until you explicitly press **1–5** again.
The toolbar appears at bottom center with no initial selection.
While seated, **B** toggles engines; off coasts and preserves selected throttle.
Default funded propulsion is 1 N·s/J: 1000/500 m/s² dry at 100/50 MW.

Brand-new runs start with two food rations, one medkit and Fabricator reserves
for one more ration. Saves retain spent supplies; restarting after death grants
the new run its supplies once. See the [supply contract](docs/save-contract.md#starting-supplies-379).

Slot 1 equips the mining tool; selecting an empty slot stows it and stops mining.

Press **1** to equip the handheld mining tool on the surface; aim at a deposit
within 4 m and hold left mouse to extract at 2 kg/s. Press **2–5** to stow.
Aim at a physical fragment within 3 m and press **F** to pick it up. You can
carry one world object at a time; equipped gear remains separate. Press **F**
again to release it from your hand. F only grabs/drops and never starts mining. Release F before another action. E operates cockpit/door and mechanical Core intake interactions. Gravity and contact make fragments fall and pile up.
Object-specific prompts appear just above their cockpit, door, deposit or fragment.
They follow the target as you look or move and hide outside the view or behind
closer geometry. Flight/tool guidance and short blocked-action feedback remain
at the bottom of the screen.
Face the open door and walk forward through it to transition over 0.25 seconds
to the active solid body's radial gravity and inspect the ship exterior. There is no sprint or crouch. Press
**F1** to release the captured cursor for window controls; click the game
view to capture it again. **Escape** opens the full simulation pause menu;
**Enter** or **Escape** resumes with fresh controls.

Press **F2** to switch to the engineering Solar System precision tour. Six textured spheres show the static
compressed bodies during the automatic far-space-to-Earth-surface transition.
The Sun is explicitly visual-only; the other five bodies have disjoint `1.15R`
landing volumes. Three separate meter-scale markers remain near Earth's positive-Z
surface for precision inspection. The spheres have original generated materials,
unshadowed Sun illumination, and an emissive Sun; there are no atmospheres,
clouds, dynamic shadows, or post effects.

In the precision tour, press **P** to pause or resume the automatic transition, **R** to restart it at
the selected body's far endpoint, and **N** to jump to the exact 12 m near-surface dwell and
pause there for inspection. Only the initial physical key press is acted on;
repeats and releases are ignored.

In precision-tour view, press **1–6** to restart the approach for **Sun, Mercury, Venus, Earth, Moon,
Mars**, respectively. Earth is selected on entering the explicit tour. Selection is an engineering
camera fixture; it does not move bodies or implement flight/landing gameplay.

At health zero, the **Journey Ended** screen shows cause, active survival time,
travel distance and final location. Click **Restart Game** or press **Enter/R**
to archive the run and start fresh after its checkpoint verifies. Failure keeps
the terminal screen and lets you retry. Click the new game view to recapture controls.

The compact upper-left survival HUD shows health, hunger and fatigue icons with
thin bars. Press **H** for status details and exact active movement/interaction
penalties; use **[** / **]** to page through effects and H to close. It does not
pause gameplay. Recovery briefly shows +Health/+Hunger feedback. Crafting and
engineering diagnostics take overlay priority; focus/capture loss closes details.

Press **F3** to toggle the engineering diagnostics overlay. It is hidden by
default and updates at a throttled cadence while frame observations continue to
be collected. The view includes FPS/frame time, real world-update and
CPU-side render time, GPU pass time when timestamp queries are supported, scene
and total draw/object counts, optional GPU allocator totals, camera
position/altitude/transition state, and memory-pressure warnings. Rows for
player/ship position and ship velocity/speed/thruster report live domain
snapshots in gameplay view. The nearby-body row reports the closest
of six nonnegative camera-to-surface observations.

The coordinate/depth approach and its measured precision limits are documented
in [client/world/coordinate-strategy.md](https://github.com/mr-exception/salimon/blob/8f112bb6e6be9f813174efb47d706a8601930d04/client/world/coordinate-strategy.md).
In brief, CPU world positions stay in `f64` meters, the renderer subtracts the
camera origin in `f64` before narrowing relative offsets to GPU `f32`, and an
infinite-far reverse-Z `Depth32Float` projection avoids a far clipping plane.

For an optimized native build:

```sh
cargo build --workspace --locked --release
cargo run --locked --release -p salimon-client
```

Cargo builds for the host architecture by default; outputs go to the ignored
root `target/` directory. No application bundle or installer exists yet.

### Historical engineering fixture smoke check

This checklist targets the explicit prototype/F2 fixtures. Current ordinary
canonical acceptance is automated by the universe/offline routes and recorded
in the [U36 audit](https://github.com/mr-exception/salimon/blob/8f112bb6e6be9f813174efb47d706a8601930d04/reports/issue-441/README.md) and U34 evidence. It does not
prescribe a compressed Earth startup for new journeys.

Rendering and diagnostics require an interactive check on macOS in addition to
automated tests:

1. Launch the client and confirm its initial drawable is 1920×1080 and it starts inside the
   landed ship facing the cockpit. Inspect the warm cabin, walk both routes
   around the central Energy Core, and look through the side/rear windows and
   forward from behind the lowered chair. Follow the routes on both sides past the
   single center console into the shortened cockpit nose. Inspect its wide
   multifunction monitor and the separate Core-local status screen.
   Check seated forward and downward visibility through the shortened glazing,
   and inspect the exterior silhouette without the former port cargo module.
   Check −100%, −1%, 0%, 1%, and 100%
   during flight; cross the 3 Mm nearby threshold; confirm approaching, receding,
   zero, and out-of-range states; and confirm readings remain live after leaving
   the seat. Jump and check the
   invisible interior collision boundaries. Confirm the shortened nose has no
   severe 0.05 m near-plane clipping.
2. Use E for instant cockpit entry/exit and to open the aft door. Face the door
   and hold W to walk outside; confirm movement stays outward throughout the
   doorway blend and does not pull you back inside. Also check sideways and
   backward crossings and re-entry while moving toward the cabin. Outside,
   push against both sides, the nose, and rear windows with the gate open:
   all remain solid. Slide around an aft corner and re-enter through the gate;
   confirm the jambs still require full body clearance.
   Confirm the 0.25-second gravity transition is smooth, inspect the custom
   exterior/material variation, confirm its feet rest on Earth and its non-gear hull has 2 m clearance
   without visible foot sinking or floating, then re-enter and close the door.
3. From cockpit control, approach Mercury, Venus, Earth, Moon, and Mars from
   representative non-polar directions. Confirm `Press L to land` appears only
   inside `1.15R`; press L at high speed/poor orientation, leave the cockpit,
   and confirm landing still aligns and completes at the approached surface.
   Walk outside on each body and confirm radial full-sphere movement. Return,
   leave the door open, and confirm L reports `Close door before takeoff`; close
   it, start takeoff, leave the cockpit, and confirm the ship clears the landing
   volume before normal flight resumes without a loading screen.
4. Press F2 and confirm the far view contains distinct textured spheres
   for exactly Sun, Mercury, Venus, Earth, Moon, and Mars, with visibly distinct
   compressed sizes and no other celestial bodies.
5. Let the fixture traverse far and near scales; confirm there is no visible
   position jitter, premature far clipping, depth inversion, or coplanar flicker
   in the intentionally separated markers.
6. Press N and confirm the exact 12 m Earth-surface view and its three markers remain
   stable while paused; press P to resume, then R and confirm the camera restarts
   at the far endpoint.
   Repeat with keys 2, 3, 5, and 6 to inspect Mercury, Venus, Moon, and Mars
   through their complete approach/retreat. Check the lit curved silhouettes,
   smooth material filtering, and surface detail at N; use 4 to return to Earth.
7. Press F3 and confirm the panel identifies Earth as the nearest body at the
   12 m dwell, while camera altitude/phase, CPU/GPU states, and scene counts
   update truthfully; hide it again without affecting the scene.
8. Resize repeatedly, including to a very small size, and confirm projection and
   depth follow the drawable size without a panic or validation error.
9. Minimize and restore, then confirm rendering/animation resume without a time
   jump or paused interval contaminating diagnostics.
10. Close the window, launch the client again, and confirm both shutdown and
   relaunch are clean.

For performance evaluation, use a release build at fixed 1920×1080 on the
reference Apple M1 iMac and enable F3. Record FPS, average/p95 presented-frame
intervals, CPU/GPU timings, scenario, drawable size, machine, and revision in
the task report. The overlay reports rolling statistics and cannot prove a
per-frame 60 FPS floor. The dated [Phase 0 evaluation](docs/phase-0-evaluation.md)
did not establish that strict historical target; the smoke check validates
behavior, while performance claims require evidence for the measured revision.
See [validation policy](docs/validation.md#native-graphical-gates).

## Development workflow

Use the [ownership map](docs/maintenance-map.md) to route changes, follow the
[coding conventions](docs/coding-conventions.md), and run the affected checks in
the [validation matrix](docs/validation.md), including Python/model checks.
Store task outcomes and applicable images in [reports/](reports/README.md).

Read the current GitHub issue and its linked specifications before changing
behavior. Keep current client implementation under `client/`; leave `core/` as a
documentation-only boundary.

```sh
cargo fmt --all -- --check
cargo clippy --workspace --all-targets --locked -- -D warnings
cargo test --workspace --locked
```

Use `cargo fmt --all` to apply formatting. Automated tests cover logic that does
not require a live native surface; the native launch, drawing, overlay toggle,
resize, minimize, restore, and close behavior still require the smoke check
above. The renderer provides textured sphere presentation, Sun lighting, and
per-body inspection. [Sphere rendering](https://github.com/mr-exception/salimon/blob/8f112bb6e6be9f813174efb47d706a8601930d04/client/renderer/sphere-rendering.md) records the
precision technique, LOD budget, material source, and future terrain path.
The runtime loads the authored scout GLB through a renderer-owned mesh path and
keeps behavior in separate character/ship crates. Validate and regenerate its model using the
commands in the [ship asset documentation](https://github.com/mr-exception/salimon/blob/8f112bb6e6be9f813174efb47d706a8601930d04/client/assets/ship/README.md).
Mining, carrying, fragment motion/contact, ship flight and assisted landing,
airlock access, and EVA are implemented. Modified deposits and physical fragments
are retained in memory across local streaming during the current session.
Core storage, physical conversion, assisted-flight reservations and power loss/
restoration, survival, paid upgrades, disk checkpoints and canonical orbital/offline
progression are implemented. Backend persistence, networking and manual power
management retain their separate future scope.

Add future crates explicitly to the root workspace and inherit its package
metadata and lints. Keep `Cargo.lock` committed; validate normal changes with
`--locked`, and regenerate the lockfile intentionally when adding/updating
dependencies. Cargo's [workspace documentation](https://doc.rust-lang.org/cargo/reference/workspaces.html)
and [lockfile guide](https://doc.rust-lang.org/cargo/guide/cargo-toml-vs-cargo-lock.html)
describe these conventions.

Optional survival feedback: pause with **Escape**, then **S** opens accessibility
settings. **C** toggles camera motion, **A** condition audio, **V** the health
vignette. Preferences persist across runs. Linux audio needs `paplay` or `aplay`.

Portable universe foundations include [offline missing-data inference](docs/universe-inference.md)
with versioned heuristic priors and conservative physical screens. These offline
catalog tools do not replace the playable six-body world or establish native
real-scale universe acceptance.

The portable [canonical fictional-system builder](docs/universe-fiction-builder.md)
also supplies stable offline catalogs and compact minor-population recipes from
reviewed density/age/metallicity regions. Synthetic distribution/storage checks
do not constitute production universe publication or playable-world migration.


The [permanent awakening definition](docs/universe-starting-system.md) freezes
Nacre Reach / Vesper, its >=30 ly Earth-distance proof and versioned starting
surface/resources. Reproduce its manifest/audit with the portable `starting_system`
example; real-scale playable startup and native verification remain downstream.

Cabin controls: aim + E operates furniture; X sits/lies or gets up; U secures/releases the restraint. See [cabin mechanisms](docs/cabin-mechanisms.md).

Room appearance: aim at galley/door controls and use V to select group, O to cycle color, Z to reset. O/Z on bunk, seat, table or locker controls that item. See [room finishes](docs/room-finishes.md).

Core upgrades: aim at Core, I switches Fuel/Upgrade Materials; E contributes, Y applies a complete upgrade instantly, N recovers a pending fragment. See [tiers and material costs](docs/core-upgrades.md).


Optional construction: C → 7 places a utility processor; feed 3 kg iron with E and wait 60 active seconds. Aim at its completed case with C open and press G to plan an upgrade or restoration. Fully funded maintenance disables its recovery bonus until commissioning. See [costs, power and saved downtime](docs/non-core-modules.md).

Canonical cockpit scanner: automatic five-second powered scans feed the physical
3D console hologram. Press **M** in the cockpit to select the next fresh contact;
the hint shows sampled distance/age and identifies the logarithmic display scale.
No catalog entry is visible before discovery. See [scanner behavior and limits](docs/universe-scanner.md).

Press **P** in the canonical cockpit to switch the projector to the durable
player-known chart, **M** to select an entry, and **Enter** to record an observed
same-frame route. Charting never activates flight controls. Unverified leads keep
their uncertainty; Earth has no default chart entry or route.


## Regional climate and weather (#615)

Follow the [climate contract](docs/planetary-climate.md) for immutable geology-bound climate inputs,
strict versioned publication and stateless TT epoch queries. World owns pressure,
temperature, coherent storm/cloud/precipitation metadata and body-fixed tangent wind;
presentation cannot rewrite them. Vacuum has no airborne effects. Existing terrain,
resource identities, saves and drag physics remain unchanged. Weather visuals are #616.


## Active geological sources (#617)

The [active geology contract](docs/active-geology.md) owns explicit heat/mechanism inputs,
stable terrain-bound sites, strict publication restore and shared-TT source levels.
Spatial queries cannot create/rekey sources. Vacuum permits ballistic plumes and
contact coupling, never atmospheric wind/sound. Source radii do not add colliders.


## Rare biospheres and ecological regions (#618)

Follow the [ecology contract](docs/planetary-ecology.md) for independent fixed life decisions,
geology/climate-bound potential, continuous realms and stable patch/grammar IDs.
Suitability never grants life; observed bodies retain no procedural life claim
and Vesper stays sterile. Strict catalog/save bindings reject incompatible
publications. Organism meshes, physical instances and harvesting remain #619–#621.


Current universe and offline behavior is mapped in the [U36 audit](https://github.com/mr-exception/salimon/blob/8f112bb6e6be9f813174efb47d706a8601930d04/reports/issue-441/README.md)
and [motion/resume contract](docs/universe-offline-propagation.md). Disk checkpoints,
canonical gravity, closed chronological work and verified resume are implemented;
scientific full-Gaia coverage and hardware/platform release qualification retain
their separately tracked limits. Historical six-body walkthroughs below the tour
controls are engineering-fixture checks, not ordinary Vesper startup acceptance.
