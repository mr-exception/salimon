---
title: "Spaceship, Building & Survival"
domain: "specifications/spaceships"
status: mixed-contract
---

# Spaceship, Building & Survival

Inventory and machine quantities follow [R1](../inventory/unified-item-inventory.md).

> Future target: [approved J1–J4 progression and expeditions](module-progression-and-expeditions.md) supersedes conflicting future wear, upgrades, protected reserve and authorized offline operation assumptions; existing browser/native implementation descriptions remain historical or delivered-scope evidence.

> **Navigation target updated:** [orbital navigation and interactive 3D world view](../navigation/navigation-design.md) and [flight physics/power](../navigation/flight-physics-and-power.md) supersede earlier future ship-camera and flight-control assumptions. Preserve compatible construction, ship systems, art and discovery requirements. Historical tuning is not a promise of balanced orbital flight.

## Current 2D implementation boundary

The online client uses [R1 inventory and machines](../inventory/unified-item-inventory.md) and the [live panel implementations](../../implementation/current-client-status.md#online-ship-and-inventory-panels). Use R1 whole-item quantities, 10 kg / 12 starting shared player slots, no volume and general-purpose Scout Storage. Preserve actual gear, equipment, hull and module rules from their owning contracts; a decorative sprite is not a running machine.


> Historical native evidence is available in the [archive](../../decisions/2d-migration-register.md); current delivery is tracked in [browser status](../../implementation/current-client-status.md).


> **Cockpit, Stasis Pod and ship-wide damage update (2026-11-06):** Default gameplay is 2D; owner enters 3D radar via cockpit. Disconnect removes avatar/releases interactions. For **future multiplayer**, reconnect uses assigned [Stasis Pod](../characters/stasis-pod-and-transfer.md), not last planet/ship position; safe pod logout keeps carried items, unsafe departure drops all carried items, gear and suit as loot. **Combat damage remains ship-wide** for the current 2D scope; deliberate component-by-component salvage is separate future modular construction. See [cockpit/reconnect](../navigation/cockpit-navigation-and-reconnect.md).

> **Approved future Scout/construction contract (2026-10-22):** [Scout art direction and modular construction](scout-and-modular-construction.md). Older entries below describe the **currently implemented** authored Scout where noted; they do not override the new target. This page is not evidence that modular building or the new cargo bay has shipped.


## Direction
The spaceship is the player's **primary home, vehicle, survival system, workshop, and progression platform**. Each player owns exactly one ship and develops it over a long period rather than collecting fleets.
## Interior and operation
- The player walks inside the ship in first person.
- Ship systems are physically located and manually operated.
- The cockpit/navigation module controls navigation and can only be operated by the ship owner.
- Other systems such as railguns, laser weapons, fabrication, charging, processing, maintenance, and life-support functions should exist at distinct physical locations.
- Other players aboard the ship may operate all modules except owner-only navigation.
- **Current implementation:** The authored Scout has a walkable cabin, cockpit and aft airlock; the old protruding port cargo module was removed. **Approved future starter:** Integrate a dedicated aft physical cargo bay inside a coherent hull, separated from the main cabin by a wide-door bulkhead, with compact bunk/galley/hygiene facilities. See [approved target](scout-and-modular-construction.md) and #538–#540.
- The cockpit has a shorter nose and shorter canopy glazing. One center console carries one wide multifunction monitor, with clear walking routes on both sides from the cabin past the console into the cockpit nose. Seated forward and downward visibility remains usable.
- **Current implementation:** Loose physical fragments can be dropped on the cabin deck; the existing authored asset has no designated cargo room. **Approved future starter:** An aft cargo bay with visible physical bins/racks and a closable internal door (not a second virtual inventory). This design question is resolved; see [the approved contract](scout-and-modular-construction.md).

## Construction

> **Updated approved flow:** Select an object/room/module, place its in-world placeholder, feed resources directly into it, then build automatically once fully funded (about 5–20 seconds for simple objects, up to 5 minutes for complex ones). Cancellation before completion returns `100% - progress%` of each physically contributed resource type; no separate worksite machine, Start button or staged salvage minigame. A multi-cell room may use one placeholder; construction remains a **future** feature. Instant direct-material **Energy Core upgrades** are exempt from timers, worksites, power costs and module shutdown. See [complete current approval](scout-and-modular-construction.md) and issues #541–#550.

- Ship expansion uses **modular rooms/hull sections**.
- Adding new structural rooms requires the ship to be landed or docked.
- Interior modules and objects can be built while the ship is in flight where physically reasonable.
- Construction changes both the exterior silhouette and the walkable interior.
- Every gameplay module must have a functional purpose and a physical location.
- Mass, balance, structural integrity, power requirements, heat, and relevant aerodynamic/flight effects should influence performance.
## Core ship systems
Planned simulation areas include:
- Energy Core / power generation and storage
- Propulsion and thrusters
- Oxygen generation/filtering and life support
- Internal atmosphere and pressure
- Hull and structural integrity
- Navigation
- Sensors and communication
- Cargo and physical storage
- Resource processing and fabrication
- Weapons
- Thermal behavior
- Environmental protection
- Damage and maintenance
The Energy Core is central to the ship's power and propulsion systems.
## Durability and maintenance
Ship hull sections, engines, and other modules have durability. Durability can fall due to:
- normal use;
- elapsed time;
- combat damage;
- environmental hazards;
- collisions or failures.
Players maintain modules using crafted **repair kits**. A repair kit restores a defined amount of durability; more advanced modules may require more kits or more expensive maintenance.
## Survival systems
Player survival needs include:
- Oxygen
- Food
- Water
- Temperature
- Sleep
- Health/injury
- Radiation
- Pressure
- Stamina
The ship itself must provide or support the resources and equipment needed to manage these needs.
## Death
Death is intentionally severe. If the player dies or suffers unrecoverable total loss, the run ends and the player starts fresh **outside a new landed Scout** with a new character, ship and assigned Stasis Pod. A dead character's intact previous ship remains in the world, owned by that historical run and never automatically inherited. In future multiplayer, destruction/dismantling of an **offline player's assigned pod** causes terminal run death, not a rescue session. The [Stasis Pod contract](../characters/stasis-pod-and-transfer.md) governs the exact logout, transfer and death boundary.
## Unified inventory, equipment and storage (current 2D direction)

The player starts with 12 shared slots and 10 kg capacity. Every stackable item, including all resources, has an integer count, trusted unit mass and stack size. No volume limits. Worn suits and installed modules follow [equipment custody](../characters/spacesuit-and-hazards.md#equipment-and-custody); see [R1 inventory](../inventory/unified-item-inventory.md#item-and-inventory-model).

Scout Storage is general-purpose (starter 50 kg and 12 shared slots). The Utility Locker is built under R1; there is no mandatory dedicated suit drawer or module storage. Fabricator and Gear Bench pull whole recipe items from authorized carried/ship storage; the Core has individual eligible fuel positions rather than a 50 kg raw buffer. See [R1 machine requirements](../inventory/unified-item-inventory.md#energy-core).

## Space EVA and airlock
- When the ship is in open space and is **not landed**, the player may open the airlock and leave the ship for EVA/free-flight.
- On exit, the player starts from the airlock's world-space position and **inherits the ship's current linear velocity**. EVA movement then adds player-relative motion on top of that inherited velocity instead of resetting the player to a stationary world frame.
- While in open-space EVA, the player can freely translate and orient around the ship. The motion model must remain consistent with the ship's current world-space motion so the player and ship continue travelling through space together unless the player deliberately changes relative velocity.
- This open-space EVA condition remains active until the player comes within **3,000,000 m** of a planet or other solid celestial body. Inside that distance, movement must transition to the nearby-body interaction/gravity regime rather than continuing indefinitely as deep-space free-flight.
- The 3,000,000 m threshold is the same nearby-body distance used elsewhere in the game and should be treated as one shared gameplay constant rather than duplicated values.
- Opening the airlock in space is intentionally allowed. Future pressure, oxygen, suit-safety, decompression, and death consequences may add risk, but they must not invalidate the core ability to perform EVA.
## Resource gathering (new 2D direction)

Gathering credits whole items on completed catalog-defined work cycles and atomically debits the same item count from finite sources. Both mass and slot capacity constrain credit; partial work stays source-bound without fractional inventory. No physical fragments or fractional resource credit. See [R1 gathering](../inventory/unified-item-inventory.md#gathering-and-construction).

## Resource uses
Resources may be used for:
- food and survival supplies;
- repairs and maintenance;
- energy/fuel-related systems;
- trade;
- crafting;
- ship construction;
- upgrades;
- ammunition and weapons;
- research and technology progression.
## Technology progression
Research and technology unlocks should enable:
- faster/better thrusters;
- improved ship modules;
- better environmental protection;
- stronger weapons;
- improved tools and resource processing;
- the ability to safely travel farther from Earth toward Absenat.
## Confirmed ship destruction, modular salvage and pod access rules

- **Current 2D combat damage** applies to a whole vessel (intact/damaged vs destroyed); independent localized combat-cell damage/detachment remains deferred.
- **Future deliberate dismantling** follows modular construction **one component at a time**, including eligible fixtures, walls, doors, modules and room/structural cells, with stable part IDs, structural connectivity, support/clearance checks and exact recoverable material receipts. There is **no single all-at-once hull dismantle transaction**. Core-root terminal dismantling remains **TBD**, rather than automatically erasing the complete ship.
- Other characters may enter, loot, repair or salvage a ship (including an ownerless-in-practice ship) subject to physical and later PvP/safety gates; **ship ownership and navigation authority never transfer** through salvage, Stasis Pod assignment or owner death. An intact ship of a deceased character stays in the persistent universe; machines/jobs continue per actual simulation state.
- A **Stasis Pod** is a distinct buildable module, assigned to one character/run. Deliberate pod dismantling or physical destruction **kills its offline bound character** (terminal pod-loss event), even if their last departure was on another planet. Online character remains alive this session but must secure a new binding before next login. No rescue-only state; friend must build a new pod for a **new run** after death.
- Safe pod interaction logs out with possessions. Logout elsewhere deposits **all carried inventory, gear and equipped suit/modules as recoverable physical loot** at departure, including unique, legendary and mission items. A one-hour approved code enables transfer to a friend's available pod while dropping the same carried gear; the original ship stays with the originating run.
- Ship-wide damage and destruction still impact physical occupants through normal survival rules; **do not use old ship-local offline-anchor membership as the sole automatic pod-loss death test**. Compare the active pod's state. Last physical location remains needed for loot/world physics.
- [D2](../characters/loot-wreck-recovery-d2.md) governs terminal wreck conversion, retained storage and public wreck recovery. Passenger clearance on deliberate structural dismantling, final Core-root recovery and exact salvage yields, recipes and tools remain open. [D1](../characters/character-lifecycle-d1.md) governs pod power, logout grace, primary items and suitless arrival.

## Historical localized construction and damage model

These localized damage rules are legacy/deferred. The approved future browser
scope is whole-ship damage/destruction, as stated above; no 2D damage runtime is
implemented. See [current implementation](../../implementation/current-client-status.md).

- **Approved future construction:** a **ship-local 3 m × 3 m × 3 m structural grid on all three axes**, with face-based connection to the persistent Core, multi-deck expansion, optional finer data-driven attachment snapping, and one blueprint spanning many structural cells. The older Z-only snap plan is superseded by [this approved contract](scout-and-modular-construction.md).
- Rooms and modules can be individually detached or destroyed during combat and can physically separate from the ship.
- Structural integrity is primarily a numerical design constraint rather than a full bending/breaking simulation.
- Weapon damage should be localized to specific hull sections/modules and can cause decompression, disabled systems, and internal damage.

### Nearby-body EVA implementation (#36)

Nearby means an inclusive **surface distance** of 3,000,000 m measured from the
player, using the world-owned constant also re-exported by ship telemetry.
Only solid bodies apply EVA gravity. The nearest eligible surface wins;
exact ties follow catalog order. Entry preserves world position and inherited
velocity and adds the shared fixed 9.81 m/s² radial gravity. Airborne assisted
3D controls remain available, and the camera uses radial up. On body contact,
existing eye-height surface walking takes over. Exiting influence disables radial
gravity and preserves accumulated drift. Ship interior gravity overrides this
mode after re-entry. This does not add orbital physics to ship flight.

## Implemented starter flight (#201)

The 100,000 kg dry hull now uses the #493 fictional funded-energy law: 1 J of
propulsion allocation gives 1 N·s impulse. At default 100/50 MW forward/reverse,
this yields 100/50 MN and 1000/500 m/s². World-space momentum persists independently
of orientation; zero throttle coasts. Acceleration uses configured watts, the
impulse coefficient and cached total mass. Steering remains
5°/s with its existing presentation ramp. There is no drag, speed cap or
planetary gravity in this flight wave. Core energy now gates free-flight force and cockpit/artificial-gravity power.

Up/Down select signed −100..+100% throttle, one percentage point on press and
one more per 100 ms held. Selection persists when leaving the cockpit. Only
a powered cockpit in free flight can change it; assists reject input. Landing
completion and contact reset selection to zero.

## Implemented contact response (#202)

Free flight sweeps solid bodies/terrain to prevent high-speed tunneling. Contact
zeros throttle and produces bounded, progressively damped normal rebounds, then
rests in `GroundedAfterCrash`. This is separate from a proper assisted landing;
L requests powered recovery from a settled crash through the same cockpit action.
Recovery reserves 12 seconds of power for lift, safe relocation and standard
landing; without sufficient energy the ship stays grounded. It does not count
as Landed until completion. No damage is applied. The current conservative
collider remains; exact hull/contact physics is future work.

## Implemented physical ship mass (#187)

Total mass includes the 100,000 kg dry hull and each positive-mass physical object
whose center is in the authored cabin/nose, including carried and loose cargo.
Installed equipment uses separate stable ledger identities when configured;
current authored fixtures have no separate equipment weight definition. Pickup,
release, growth, boundary crossings and despawn/consumption update the cache once
per identity. Mass changes affect force/mass acceleration and preserve velocity.
The lowered ramp outside the cabin is outside onboard containment. Session
streaming never removes physical cargo. This does not add abstract inventories.

## Energy Core and fuel

[R1](../inventory/unified-item-inventory.md#energy-core) governs individual counted fuel positions, J/item, continuous funded conversion, reserve headroom and waiting-fuel withdrawal. The [live starter balance](../navigation/flight-physics-and-power.md#approved-starter-scout-balance-2026-12-23) owns numerical values; capacity and generation upgrades are distinct.


## Interior blackout movement (#191)

Without artificial gravity, indoor WASD and Space/Shift translate in three
dimensions. Releasing controls retains drift until contact. Power return restores
walking/deck gravity from the current position. Loose cargo becomes weightless,
retains velocity, contacts other fragments and stays bounded by cabin geometry.
Nearby planets do not pull crew/cargo while inside. Carrying and mechanical Core
intake remain available. Detailed acceleration-induced cabin forces are deferred.

## Cockpit blackout authority (#192)

An unpowered cockpit has no mechanical flight-control backup. Selected signed
throttle and heading survive outage; the ship coasts until conversion restores
power, then selected nonzero thrust automatically returns even without a seated
pilot. Steering stops at exhaustion and needs fresh powered input after outage.
Assisted sequences retain their reserved energy and cannot be overridden.

## Future upgrades and systems — OUT OF SCOPE for this wave

Future thruster upgrades may change force/efficiency; landing upgrades may raise
safe speed/range or reduce reserved cost. Future physical modules may add energy
loads. Full cabin acceleration/inertial forces, gravity/orbits, manual per-system
power management, damage, fuel reaction mass and survival consequences are not
implemented by this wave. Existing configuration seams alone do not constitute progression. The later
instant Core capacity system is implemented by #548 under its [separate paid-material contract](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/docs/core-upgrades.md). Owner-only multiplayer navigation is a future rule;
current client-only authority means the powered occupied cockpit.

## Local takeoff and powered handoff (#295)

The old fixed-six-second takeoff targeted the edge of the 0.15R landing shell.
On Earth this moved roughly 900 km and handed about 450 km/s to flight; manual
throttle was intentionally locked during that captured path. Increasing engine
force cannot fix that scripted target or its retained momentum.

Takeoff lifts 10 m in 2 seconds, then rises another 40 m in 4 seconds using
smoothstep segments. It ends 50 m above the captured landed origin at rest,
with throttle zero and immediate powered manual control. The stages peak at
7.5 and 15 m/s respectively, each with acceleration magnitude at most 15 m/s²; position and velocity are
continuous at the join and handoff. This local clearance is independent of the
planetary landing-eligibility shell. There is no free-flight planetary gravity,
so zero-throttle flight remains stationary until thrust is selected.

This deliberately supersedes historical wording that takeoff must clear the
entire planetary landing volume. Landing range remains an activation rule,
unchanged at 0.15R and ≤20 m/s. The six-second uncancellable assist, orientation,
door interlock, cockpit-exit continuation and isolated energy reservation remain.
The cockpit explicitly says flight controls are locked while takeoff runs.

#493 supersedes the historical 4/2 MN free-flight tuning. At 100/50 MW and
1 N·s/J, 110,000 kg (1,000 × 10 kg cargo) gives about 909.09/454.55 m/s²;
doubled dry mass gives 500/250 m/s². The unchanged stationary assist handoff
avoids an automatic thrust jump; manual control must account for the higher
acceleration. Native handling review is #498; no Core capacity increase or
change to approved impulse math is silently introduced.
Core capacity/initial charge remain 60/45 GJ, full engine draws 100/50 MW,
and takeoff still reserves 600 MJ up front plus ordinary 110 kW idle demand
(600.66 MJ total over six seconds at starter tuning). Assisted paths remain
captured kinematics with a conservative watt-time budget, not a mass-dependent
physical-work solver. Free-flight force, mass, power and braking remain governed
by their existing physics/energy contracts.

The [#295 report](https://github.com/mr-exception/salimon/blob/d003bd58d506e04e3df97744f29f68449b6e2b3e/reports/issue-295/README.md) contains before/after production
controller traces and exact portable validation. Native M1 flight/input/EVA
signoff remains [#312](https://github.com/mr-exception/salimon/issues/312).


## Fabricator

Use [R1 counted machine recipes](../inventory/unified-item-inventory.md#fabricator-and-gear-crafting-bench), authoritative paid processing, one active job and explicit output claim. Current implementation owners are listed in [online panel status](../../implementation/current-client-status.md#online-ship-and-inventory-panels).


## Hold-Q consumable wheel (#377)

Exact-identity survival consumption, continuing world/vital clocks and pause/death/
focus/restore cancellation follow the [canonical wheel contract](https://github.com/mr-exception/salimon/blob/8f112bb6e6be9f813174efb47d706a8601930d04/client/runtime/architecture.md#hold-q-consumable-wheel-377).

### Survival consumable effects (#370)

The later survival expansion now defines an atomic explicit-item recovery adapter
on top of the Fabricator inventory-only wave above. Recipe IDs map to validated
instant/timed recovery records in the
[canonical survival recovery contract](https://github.com/mr-exception/salimon/blob/8f112bb6e6be9f813174efb47d706a8601930d04/client/survival/architecture.md#consumable-recovery-definitions-370).
Exact slot/job/unit selection replaces category-first input; M/N remain absent.
Basic ration restores 40 hunger; medkit's provisional +25 ordinary health over
10 active seconds is documented reviewable balancing, not an approved lore
constant. Full-save/clock activation is #371, native Q wheel #377 and advanced
food definitions/unlocks #378. No recipe resource, mass or power policy changes.

### Live rations (approved 2026-12-23)

For the live world the owner approved a simpler ration than the proposal above. The Fabricator turns
1 whole biomass into 1 ration, eating one restores 40 of 100 hunger points, and a full stomach lasts
three hours. A ration keeps the 0.5 kg of its biomass, so no mass appears or disappears. It takes the
20 seconds and 5 kW of the Fabricator's existing recipe. See the
[live rules](../../architecture/backend/backend-architecture.md#live-health-hunger-and-tiredness).

## Approved future travel: Core impulse and Spatial Jump Drive (2026-10-21)

The ordinary engine conversion below records historical #493 implementation. The [shared-time, engine conversion and Jump Drive design](../navigation/jump-drive-and-interstellar-travel.md) defines the approved future Jump Drive. Its implementation and numerical balance remain pending.

- **Implemented ordinary engines, issue #493:** fund thrust directly by Core impulse: 1 J actual propulsion draw = 1 N·s of impulse (baseline coefficient 1 N·s/J). Changed velocity = impulse/current physical ship mass, directed along current signed ship thrust axis. Continuous power gives force = watts * 1 N·s/J. This is an intentional fictional efficiency, **not** a physical equivalence between energy and force. Do not charge kinetic-energy difference on top of Core watts. Legacy independent 4/2 MN capacities are removed. B controls durable engine on/off; power-funded substeps, telemetry, all-body assist/handoff and collision regressions implement the reconciliation. Native handling remains #498.
- **Sub-light and offline voyages:** prepare reserves and use ordinary thrusters below light speed. Authorized flight programs can run offline under N2–N4, and ships otherwise coast with engines off. Players can log in as needed for maintenance, fabrication, Archive recovery and navigation. Plan paid braking separately from a jump. All players share a single 1:1 universe clock.
- **Future physical Jump Drive:** no disposable 'wrap cells' or separate fuel pool. Fabricator-built permanent module uses ordinary Core joules to displace the ship along its current forward vector while preserving inertial velocity, orientation and onboard contents; initial virtual velocity-gap N is **20% per light-second** and upgrades may lower N. Owner-authorized control panel has six separate light-distance fields (years/months/days/hours/minutes/seconds), live joule/charge preview and a **hard engines-on rejection**, even at zero throttle. The player and ship share a quantum-themed loading environment before arrival; no simulated elapsed years or free braking.
- **Physical and lifecycle guards:** explicit engine-off state distinct from throttle; no active flight assist; validated safe destination and region readiness; atomic single-debit jump transaction; no spoiler/chart leakage; offline/restore and multiplayer passengers remain consistent. Surface and atmospheric departure are prohibited. A ship can depart from a stable orbit with safe clearance. Arrival must be outside celestial bodies and atmospheres and clear of unsafe terrain. Exact departure and arrival margins require validation.
- **Balance must be measured:** at 100 t and rest, N20% requires **5.99584916 TJ for just 1 light-second**, versus the existing 60 GJ starter Core. The long-term galaxy-travel goal requires separately approved future economics/capacity/upgrade balancing; do not reduce N silently or claim this setup already plays well.

### Implemented survival onboarding (#380)

New runs guide survival details, Q consumption, Fabricator inspection/crafting/
collection and pause-menu checkpoint status. T explicitly skips. Completed
actions count out of order and progress/skip persist per run; no free supplies,
auto-pause or timer immunity. See the [runtime contract](https://github.com/mr-exception/salimon/blob/8f112bb6e6be9f813174efb47d706a8601930d04/client/runtime/architecture.md#persistent-survival-onboarding-380).


## Instant direct-material Core upgrades (#548)

The owner-authorized capacity tiers, exact receipt accounting, separate fuel/material controls and schema-14 save behavior are implemented in [Core upgrades](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/docs/core-upgrades.md). Ordinary construction/commissioning and blackout throttle rules remain separate. No free charge or upgrade power/timer is introduced.
