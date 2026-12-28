---
title: "Flight physics and ship power — retained contracts"
domain: "specifications/navigation"
status: mixed-contract
---

# Flight physics and ship power — retained contracts

> **R1 approved future target:** [Unified item inventory](../inventory/unified-item-inventory.md) supersedes conflicting raw-gram quantities, raw-only storage, machine input buffers, gathering and per-mass fuel-yield assumptions. Retain compatible physical mass, power, ownership and delivered predecessor contracts.

> Future target: [approved J1–J4 progression and expeditions](../spaceships/module-progression-and-expeditions.md) supersedes conflicting future wear, upgrades, protected reserve and authorized offline operation assumptions; existing browser/native implementation descriptions remain historical or delivered-scope evidence.

Status: established design and historical reference, not a claim of a completed browser/backend port. [Navigation design](navigation-design.md) supersedes legacy cinematic/kinematic assists and manual-control target. Preserve approved domain rules; adapt native implementation details only with tests.

## Physical model

Real-scale mass, radius and distance; split galactic coordinates and explicit reference frames/epochs; never flatten galaxy-wide coordinates to raw f64 meters or render-space coordinates. Planet and star positions come from versioned ephemerides (observed data within stated validity, explicit analytic fictional models otherwise); rotation and orbital transport velocities are included in surface support and landing. Ship mass is dry hull plus every actual mass-bearing onboard entity exactly once, including cargo, materials reserved in machines, and occupants. Conversion removes consumed raw mass. No backreaction of ship on celestial ephemerides.

Newtonian gravity with four strongest sources by default, configurable and stable selection (historical selector: 5% hysteresis and 1-second blend). Historical symmetric velocity-Verlet trajectory integration is a reference, not a new server API guarantee. Use epoch-aware providers and controlled steps; quantify orbit drift against independent analytic and refined-step references. Atmosphere drag uses density, atmosphere-relative velocity and declared ship parameters; include gas rotation/wind when modeled. Detailed heating/tidal damage remain deferred. Continuous swept moving-body/terrain contact detects first impact before penetrating a gravity source; use real physical geometry, not presentation markers. Never silently fabricate safe trajectories when source data or numerical budgets fail.

Stable orbit is a physical trajectory, not locked position or repeated scripted animation. Ideal unpowered orbit and coasting cost no propulsion energy; equipment may still draw power. The historical starting Vesper reference has radius 2,985,359 m, mass 5.639346998907795e23 kg, surface gravity 4.223197713467944 m/s² and Nacre host mass 0.42 solar masses; its specific fixed motion publication is archived below. The current browser sample is not a substitute for canonical data.

## Power and impulse

Funded electrical energy E = P·dt (J); impulse = kE (N·s), k = 1 N·s/J at baseline, F = kP, acceleration = F/m. No separate propellant and no independent kinetic-energy bill. Thrust ceases when funding stops; velocity does not. Keep directional propulsion, engine on/off distinct from zero throttle, actual power and signed direction, exact partial funding/time accounting and a single authority for energy. Ordinary engines may not gain fictional free thrust during takeoff, orbit or landing. Historical fixed angular speed is 5°/s; energy-consuming 3D torque model is approved; numerical coefficients remain to be validated.

| Parameter | Historical native baseline | Current browser slice |
| --- | ---: | ---: |
| Dry ship mass | 100,000 kg | 100,000 kg prototype |
| Forward/reverse maximum power | 100/50 MW | 100/50 MW, unlimited energy prototype |
| Stored capacity / initial charge | 60/45 GJ | 2 MJ / 500 kJ |
| Maximum generation | 200 MW historical | 10 kW |
| Cockpit / artificial gravity idle draw | 10/100 kW | Not integrated |
| Landing admission speed / range | 20 m/s surface-relative / 0.15 body radii | Same prototype thresholds; orbital admission TBD |
| Destructive contact | 100 m/s relative | 100 m/s prototype |

These are **existing values, not newly approved balanced flight tuning**. The [approved balance](#approved-starter-scout-balance-2026-12-23) replaces the contact limits for the live Scout. At 100 MW a 2 MJ reserve lasts only 0.02 s, excluding other loads and generation. Reconcile parameters before connecting real propulsion; the current energy values were approved for the browser resource slice, not orbital endurance.

The [Core/Fabricator contract](../../implementation/browser-core-fabricator-vertical-slice.md) owns browser energy accounting: 50 kg raw material buffer, biomass 2,000 J/g and mineral 500 J/g, highest eligible yield first with stable ID tie-break, integer grams and exact sixtieth-joule accounting, 60 Hz shared tick, consumer draw before conversion, pause conversion at full reserve and retain unconverted materials. Fabricator pauses without progress if funding is insufficient. Capacity and generation upgrades are distinct; previous instant paid-material Core upgrade (no shutdown/timer/free charge) remains approved in principle, old numerical tiers are historical. The current one-consumer API is not a multi-consumer priority system.

Historical assists reserved actual estimated energy and isolated it from ordinary consumers; approved physically controlled programs reserve charge, release unused reservations and preserve state on shortage or cancellation. Interrupted programs require explicit restart; authorized active and scheduled programs continue offline, superseding legacy engines-off behavior for those programs. See [navigation decisions and open topics](navigation-design.md).

[D2 relative flight and remote stabilization](../characters/loot-wreck-recovery-d2.md#d26--funded-relative-flight) use this funded physics model and installed actuator limits. The target and approaching ship continue under physical motion until valid docking. Remote units pay finite Core energy and remain subject to wear, damage and opposing thrust.

## Historical engineering references (immutable)

- [universe-gravity](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/docs/universe-gravity.md)
- [universe-trajectory](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/docs/universe-trajectory.md)
- [universe-ephemerides](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/docs/universe-ephemerides.md)
- [universe-atmosphere](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/docs/universe-atmosphere.md)
- [universe-contact](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/docs/universe-contact.md)
- [universe-surface-flight](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/docs/universe-surface-flight.md)
- [universe-offline-propagation](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/docs/universe-offline-propagation.md)
- [universe-navigation](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/docs/universe-navigation.md)
- [universe-flight-verification](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/docs/universe-flight-verification.md)
- [universe-starting-system](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/docs/universe-starting-system.md)
- [core-upgrades](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/docs/core-upgrades.md)

These contain detailed equations, fixtures, error budgets, source provenance and past acceptance results. They are migration inputs, not current code paths or new owner decisions.

## N4 approved integration (2026-12-10)

Provisional Scout targets, superseded by the [approved balance](#approved-starter-scout-balance-2026-12-23): 100 t dry mass, 60 GJ capacity, 45 GJ initial charge, 20 MW maximum generation, 100 MW Ahead and 50 MW Reverse. These are starting targets, not validated or final production balance. **Owner-approved balancing approach (2026-12-21):** use reproducible automated simulations across representative eligible canonical starting planets and their supported landing sites. Qualify the starter Scout's safe ascent, orbit/capture and landing with actual mass, gravity, energy, auxiliary loads and reachable resources; reject unsafe or underfunded maneuvers. A full starter Core must sustain the assigned Stasis Pod for at least ten days with no other loads. Verify meaningful expedition improvements from upgrades. Adjust provisional ratings and resource values only as explicit versioned candidates, without changing the approved physics or bypassing funded accounting. Record inputs, trajectories, failures, safety margins, energy and resource budgets, and compare candidates; present the resulting balance for owner approval before adoption as production tuning. No change to current browser constants implied. Use existing impulse coefficient and exact funded accounting. At full ahead power without generation, 60 GJ lasts 600 s.

All connected modules request power based on state; life support and critical systems have priority, noncritical priorities configurable. Flight reservations isolate stored charge from ordinary consumers; require safety reserve and release unspent charge on completion/cancellation. Critical reserve interactions must be tested. Insufficient funding pauses or degrades modules; generation continues while eligible material and capacity permit. Core UI exposes generation, consumption, reservations and endurance; independent storage and generation upgrades. Rotation uses 3D angular acceleration/braking, inertia, installed maneuvering system limits and paid energy. Automatic programs align the ship.

Offline motion, authorized programs, Core conversion, powered fabrication, hazards and collisions continue on the authoritative shared clock; reconnect to current state and recorded events. Shared TypeScript physics, fixed-step initially targeting 60 Hz for demanding interactions, adaptive/analytic propagation where accurate, read-only forecasts using execution model, verified 5 s checkpoints and 30 s suspension threshold. Validate numerical stability, contact, exact energy accounting and deterministic recovery. See navigation design for approved N1–N4 requirements.

### Isolated physical evidence for #1090

The [ascent and capture fixture](../../../core/test/flight-program/orbital.test.mts) and [landing fixture](../../../client/src/landingQualification.test.ts) report exact funded input and net charge draw (one quantum is 1/60 J), peak funded watts, protected and reserved charge, and independently checked orbit or contact metrics. They use separate revision-1 synthetic 100 m spheres and a 100 kg craft, with no generation or auxiliary draw. Their baseline and shortage cases qualify the fixture transactions and geometry without combining those distinct trajectories into one expedition. A one-quantum preflight deficit rejects without drawing power; loss of actuator funding in flight can leave a coast or unsafe contact without a landing handoff.

The [Vesper radial lift fixture](../../../core/test/flight-program/orbital.test.mts) uses the [published Vesper radius and surface gravity at `fcdd599`](https://github.com/mr-exception/salimon/blob/fcdd599/docs/specifications/navigation/flight-physics-and-power.md#physical-model) and the [N4 Scout dry mass](#n4-approved-integration-2026-12-10). Starting-world provenance is in the [U11 publication](../universe/canonical-planet-generation.md#u11-permanent-selected-world-publication-412). The fixture derives the central gravity parameter and checks which side of the local thrust threshold a 100 t dry Scout falls on: 422,319 W should give inward radial velocity and 422,320 W should give outward radial velocity over one 60 Hz tick. The test compares a read-only forecast to the executed tick and checks the exact debit from the flight reservation. It also checks that a one-quantum shortfall rejects the full reservation; if only the smaller reservation is queued, execution must interrupt and coast under gravity with no debit to either reserve.

The [read-only Vesper motion source](../../../core/src/world/vesper-motion-source.ts) verifies the original `awakening-world-v1` geography bytes and the separate motion-v1 digest. It exposes the authored arrival chart, vacuum and zero spin, and samples the published circle in TT seconds. The returned system-local origin, transport velocity and frame acceleration accompany the two gravity centers in nonrotating, translating Vesper axes. The [parity tests](../../../client/src/vesperMotionSource.test.ts) use the [archived native motion contract](https://github.com/mr-exception/salimon/blob/8f112bb6e6be9f813174efb47d706a8601930d04/docs/universe-offline-propagation.md#approved-canonical-motion-publication) and reject changed bytes and invalid or mixed-scale epochs.

The same source exposes the archived Vesper v1 radial height evaluator and the bounded north-pole tangent chart. The seed is read as an unsigned 64-bit integer from the verified publication. Elevations are measured from the published radius in body-local axes with +Y north and the arrival chart in X/Z. The source also exposes the archived radial elevation interval and the clearance bound for the collision shell outside the base radius. The terrain parity cases use outputs from the unchanged Rust evaluator compiled with Rust 1.93.0 and cover the landing cap, both axes through the transition, and fully tapered ridges. [Archived evaluator](https://github.com/mr-exception/salimon/blob/8f112bb6e6be9f813174efb47d706a8601930d04/client/universe/src/starting_system.rs#L452) · [Archived collision bound](https://github.com/mr-exception/salimon/blob/8f112bb6e6be9f813174efb47d706a8601930d04/client/ship/src/controller/collision.rs#L57)

The [opt-in Vesper point-flight kernel](../../../core/src/flight/vesper-flight-kernel.ts) reuses the shared funded step. Its epoch is SI seconds relative to the pinned TT reference. Gravity samples both published sources and subtracts the translating origin’s acceleration. Vesper is the sole solid body in the archived local world and remains at the zero-spin frame’s origin. Each powered or coasting segment is swept along the exact quadratic used by the shared step, with the native clearance bound applied outside the base sphere. The search conservatively reports the start of the first unresolved interval within the archived 1 mm travel resolution and rejects if the 4,096-interval budget or numeric precision is exhausted. The step rounds the powered cutoff, step end, and positive contact time back to representable TT epochs when needed. It splits the 1 mm travel budget equally between sweep subdivision and cumulative time rounding, and rejects when a required segment cannot advance or the rounding exceeds its share. Represented durations drive motion, contact fraction and funded spend. Funding left after rounding a powered interval back is returned as unused. This is point contact on the numerical step path. Hull geometry, contact normals, trajectory convergence and a landing handoff require further qualification. The kernel has no browser or live Core caller. [Focused checks](../../../client/src/vesperFlightKernel.test.ts)

This check starts at rest 2 cm above the nominal reference sphere in a local point-mass model. That gap, frame, and protected charge are fixture inputs. No canonical site, terrain, rotation/orbital transport, drag, payload, auxiliary draws or generation are modeled. The orbital fixture's staged burns and approach and orbit limits are tied to its 100 m sphere; swapping in Vesper cannot qualify takeoff, capture or landing. The starting-world envelope still requires a selected site and trajectory, actual mass and loads, canonical resource availability, and independently validated tolerances. Representative whole-item yields, conversion and endurance qualification remain gated on [#1102](https://github.com/mr-exception/salimon/issues/1102).

The [Vesper lifecycle qualification fixture](../../../client/src/vesperLifecycleQualification.test.ts)
flies one paid point-mass trajectory from the published ship-arrival site into
a 100 km orbit, coasts, and returns to contact at the same site. Vertical
departure and approach clear the archived ridges before the trajectory turns.
The fixture uses the provisional Scout ratings with a declared 5 GJ protected
reserve and 110 kW auxiliary load. Its explicit three-item fuel stock uses
the interim R1 playtest yields and the shared whole-item Core queue. The next
physical step uses the mass remaining after whole-item retirement. The fuel
stock is a fixture input. Canonical resource availability and final
authoritative integration remain owner qualification through #1102.

The local checks compare two step sizes, balance propulsion, auxiliary
draw and generation against reserve, and measure orbit drift and contact.
A shortage interrupts thrust and preserves physical coasting. A new
attempt with a larger charge exercises the same route with an empty fuel
queue. The reference tracker assumes instantaneous commanded point-thrust
direction. Hull clearance, attitude and torque, the gameplay landing
handoff and final numerical balance remain separate qualification.

### Approved starter Scout balance (2026-12-23)

The owner approved these values. They replace the provisional Scout targets
above and the interim fuel yields. The live world uses the Core, generation, fuel,
ship-systems and reserve values, and a [refit](../universe/canonical-planet-generation.md#approved-publication-and-migration-policy-2026-10-21)
gives them to earlier Scouts. [Live flight](../../architecture/backend/backend-architecture.md#live-flight) uses the
thrust, launch, orbit and landing values. The browser playtest keeps
its own values.

| Value | Approved |
| --- | --- |
| Dry mass | 100 t (unchanged) |
| Core capacity / starting charge | 60 GJ / 45 GJ |
| Maximum generation | 20 MW |
| Fuel yield per item | Biomass 1 GJ, mineral 500 MJ |
| Ahead / Reverse maximum power | 20 MW / 10 MW |
| Ship systems draw, cockpit and artificial gravity together | 5 kW |
| Protected emergency reserve | 3 GJ |
| Launch admission | Forecast energy plus 25%, set aside before departure |
| Default orbit height on the starting planet | 100 km |
| Touchdown | Aim for 1 m/s, refuse a landing forecast above 5 m/s |
| Turn rate | 5° per second |
| Ground contact | Unharmed at 20 m/s or less. Above that the ship is destroyed, everyone aboard dies and the [wreck keeps its cargo](../characters/loot-wreck-recovery-d2.md#d24--terminal-destruction-and-wreck-custody) |

The [balance study](../../../core/test/ship-balance/study.mts) flies the same
kernel and power ledger with [these values](../../../core/test/ship-balance/simulation.mts).

It covers the live starting planet with its published terrain and motion, and 14
airless spheres with the rounded radius and gravity of the archived U10 cohort's
rocky planets between 2 and 12 m/s². From `core/`, run `npm run test:ship-balance` for the
checks and `node --experimental-strip-types test/ship-balance/report.mts` for the
full tables. Each world is flown nominally and with 5% errors in mass and
delivered thrust, and the starting planet also with thrust lost at every second.

The study uses a point ship. Hull shape, ground slope,
atmosphere, turning energy, thruster wear, capture from an approach, and planet
rotation remain unqualified. The crossing estimate ignores the star's gravity.

### Approved landing on other sites (2026-12-24)

The owner approved these values for [#1280](https://github.com/mr-exception/salimon/issues/1280).
[Live flight](../../architecture/backend/backend-architecture.md#live-flight) uses them.

| Value | Approved |
| --- | --- |
| Landing shape | Hull 8.4 × 15 m, with a 3 m wide apron reaching 8.5 m aft of the centre |
| Landing pad | Clear circle of 9 m radius, for any heading. It is reserved once the landing starts |
| Slope | At most 8°, measured on the plane that fits the pad best |
| Bumps and dips | At most 0.5 m from that plane |
| Distance to another ship or wreck | At least 32 m between centres |
| Closed area | 600 m around the starting zone's centre, except for the ship's own site |
| Walking | Slopes up to 32° |

The [study](../../../core/test/ship-balance/sites.mts) checks the ground all over the live starting planet and flies there with the live
flight program. Outside the closed area the published terrain is never steeper than about 0.5°. A trip takes up to about
1.5 GJ and 2 hours. The study uses a point ship, so tipping, sliding and turning energy remain unqualified.

The landing program first turns the orbit over the site and trims it to 0.2 m/s. It also lands from an orbit that is
1 m/s slower than the one takeoff leaves. While it wants little thrust it keeps the hull facing the braking burn, because
a hull that follows every small error starts to swing. A forecast that does not end safely is refused. Run
`node --experimental-strip-types test/ship-balance/sites-report.mts` in `core/` for the full tables.

### Meeting and docking in orbit (approved 2026-12-25)

The owner approved these values for [#1282](https://github.com/mr-exception/salimon/issues/1282).
[Live flight](../../architecture/backend/backend-architecture.md#live-flight) uses them.

| Value | Approved |
| --- | --- |
| Speed on the way, relative to the other ship | At most 2 km/s |
| Waiting place | 50 m behind the other ship, from centre to centre |
| Side thrusters | 20 kW in any direction, which gives an empty Scout 0.2 m/s². They use Core energy and wear like the main thrusters |
| Energy set aside | Forecast plus 25%, as for takeoff and landing, and 10 W for one day in the waiting place |
| The other ship leaves | The program ends, and the ship returns to a round orbit |
| Final approach | 0.3 m/s |
| Port | The aft opening of a Scout, 5.65 m from its centre. A docked pair is 11.3 m apart |
| Ports join | At most 0.3 m apart, at 0.5 m/s, and 3° off in direction and roll |

The program waits for the place where both orbits cross, turns into the orbit of the other ship there and flies along it. Main
thrust ends 200 m away, and the side thrusters do the rest. The [study](../../../core/test/ship-balance/meeting.mts) flies the
live program between 22 pairs of orbits around the starting planet, each with engines that deliver 90, 100 and 110 % of what was
asked. All 66 trips arrived and docked. They took 6 to 93 minutes and up to 4 GJ, and docking 2 to 4 minutes. A ship that lost its
target on the way always came back to an orbit from which it could land. The study uses point ships, so collisions with other
ships and turning energy remain unqualified. Run `node --experimental-strip-types test/ship-balance/meeting-report.mts` in
`core/` for the full table.

### Stations and docking with them (approved 2026-12-25)

The owner approved these values for [#1332](https://github.com/mr-exception/salimon/issues/1332).
[Live flight](../../architecture/backend/backend-architecture.md#live-flight) uses them.

| Value | Approved |
| --- | --- |
| Place | One station in a circle 100 km above the starting planet, in the plane of the first takeoffs |
| Turn | 1° each second about the axis of its orbit |
| Hall | Square, 12 m wide inside, with walls of 0.3 m |
| Ports | 4, in the middle of each side, for one ship each. A docked Scout is 11.95 m from the centre |
| Waiting places | 50 m from the centre: behind, ahead and to both sides of the orbit |
| Ports join | As between two ships, and with at most 0.01 rad/s of difference in turning |
| Turning a Scout | At most half of the side thrusters' power, at a lever of 5 m, for a hull whose mass is spread over 8.4 by 15 by 4 m |
| Who may dock | Everybody |

The [study](../../../core/test/ship-balance/station.mts) flies the live program from 12 takeoffs to this station and to stations that turn slower and faster,
with engines that deliver 90, 100 and 110 % of what was asked. At 0.5 and 1° each second all 72 visits met, docked and left again. Meeting took 16 to 97 minutes and
up to 3.4 GJ, docking 3 to 4 minutes and up to 2.1 MJ, and leaving 1 to 1.5 minutes and 1 MJ. At 2 and 3° no ship could dock. Collisions with other ships remain unqualified. Run
`node --experimental-strip-types test/ship-balance/station-report.mts` in `core/` for the full table.

### Stabilizers (approved 2026-12-25)

The owner approved these values for [#1332](https://github.com/mr-exception/salimon/issues/1332).
[Live stabilizers](../../architecture/backend/backend-architecture.md#live-stabilizers) use them.

| Value | Approved |
| --- | --- |
| Unit | One kind, 5 kg, without upgrades |
| Recipe | 4 minerals and 2 biomass, 60 s at the Gear Crafting Bench |
| Power | 500 W from the Core of the ship that sent it, for up to 1,000 N·m |
| Sending one | 10 kJ from the same Core. Taking it back is free |
| Range | 60 m from the centre of that ship to the place on the other hull, for sending, running and taking back |
| Places on a Scout | 4 on the roof, so at most 4 units: bow and stern, port and starboard |
| Wear | 1,000 points last for 2 MJ. The Gear Crafting Bench repairs a unit like a suit |
| Where | On a Scout that circles the planet without a flight program, or on the wreck in orbit, sent from a Scout that waits 50 m beside it |

The [study](../../../core/test/ship-balance/stabilizers.mts) turns loaded Scouts about different axes, with units that deliver 90 and 110 % of what was asked. One unit
stops 1° each second in 0.2 to 1 minute, with 6 to 31 kJ and up to 15 points of wear. It stops 5° in at most 4.2 minutes, 138 kJ and 63 points. Four are about four times
as fast. Pointing a Scout like another one takes 4 to 14 minutes and up to 174 kJ. Run `node --experimental-strip-types test/ship-balance/stabilizers-report.mts` in `core/`
for the full table. The mass of units on a hull does not change its flight, because a Scout with units on it starts no flight.

### Free flight (approved 2026-12-28)

The owner approved these values for [#1374](https://github.com/mr-exception/salimon/issues/1374). The live server flies with them and takes them from its players ([#1375](https://github.com/mr-exception/salimon/issues/1375),
[#1376](https://github.com/mr-exception/salimon/issues/1376), [#1377](https://github.com/mr-exception/salimon/issues/1377)), who use them in the
[cockpit](../../implementation/current-client-status.md#online-cockpit-view) ([#1378](https://github.com/mr-exception/salimon/issues/1378)). Everything that is not listed here keeps its approved value: mass, thrust, turn rate,
emergency reserve, default orbit, landing limits, wear and side thrusters.

| Value | Approved |
| --- | --- |
| Limits | The free orbit of the ship stays between 50 km and 5,000 km above the starting planet at every moment. Thrust stops before it would leave them |
| Turning | Side thrusters turn the hull with real torque, as near a station: at most half of their power, and at most 5° per second. The hull stops turning before a program ends |
| Small corrections | Side thrusters may also close the last 2 m/s of a velocity in any direction, as in a meeting |
| Thrust | Ahead or Reverse at 1 to 100 % of the approved maximum. A burn lasts at most 1 hour, and a coast at most 1 day |
| Reached | Within 0.2° of a direction, and within 0.1 m/s of a velocity plus what gravity changes in one second. A program that needs more than 10 minutes cannot get there |
| Energy set aside | Forecast plus 25%, as for takeoff. The rest outside the emergency reserve must also pay for the way back to the default orbit plus 25% |
| Distance to others | A flight is refused if its path, or one lap after it, comes within 500 m of a ship, wreck or station that the ship's scanner shows. Moving away from one that is closer is fine |
| Queue | At most 8 programs, each starting at most 7 days ahead |

- **Where it starts.** From an orbit inside the limits, without another program: the default orbit, or any orbit that an earlier free program left. Not on the ground, docked, or in a waiting place, and not with an open door.
- **Frames.** A direction or velocity is stated in one of three frames. `planet` has the planet's fixed axes and its velocity. `orbit` points ahead, up and to the side, and moves
  like a round orbit at the ship's height. `target` points towards another ship or station, up and to the side, and moves with it. The plane of `orbit` stays the one in which the program started.
- **Braking** aims at zero in one of these frames. Beside another ship this matches its velocity. In `orbit` it makes the orbit round. Standing still above the planet would be a fall, so it is refused.
- **Capture** flies half an ellipse from the present place to the height of the default orbit and makes it round there. The existing landing starts from it.
- **Beyond the limits.** The star can slowly pull an orbit a little out of the limits. From there only a capture starts, and it pushes only where that brings the orbit closer to the limits again.
- **Targets** are contacts that the ship's own scanner shows with their kind and motion. A target has to coast. When it starts a program of its own, comes down or is gone, the program ends and the ship keeps its motion.
- **Distance.** The check takes every ship, wreck and station on the scanner as coasting, during the program and for one lap after it. A turn or a coast changes no path, so it is always allowed.
  A ship that starts closer than 500 m to something may not come closer to it, give or take 1 m, until it is 500 m away.
- **Interruption.** Without energy, on cancelling, or at the limits, thrust stops and the ship keeps its motion, which is always a safe orbit. Nothing resumes by itself. A turn that nobody paid to stop goes on until the next program stops it.
- **Mass** counts at the start of each program, as in the approved flights.
- **Checks at the start.** Each queued program is forecast again when it is due, with the mass, energy, target and traffic of that moment. A refusal or an interruption holds the rest of the queue until its owner continues or clears it.
  Reaching the limits is an interruption, too. A program that was refused stays first in the queue. While the server is down nothing starts, so a program that was due meanwhile starts late, with these checks, when the server is back.
- **Deferred.** Leaving the limits, close passes of other ships, and hull contact between ships stay out, because their collisions and recovery are not qualified.

The [study](../../../core/test/ship-balance/free-flight.mts) flies the [programs](../../../core/src/flight/free-flight.ts) around the live starting planet with 100 t and 160 t and with
engines that deliver 90, 100 and 110 % of what was asked. After every step of all 60 outings the free orbit was inside the limits. From each end the ship came back to the default orbit in at most
61 minutes with at most 0.13 GJ, and the live landing accepted it. The slowest way back inside the limits is half a lap, 1.8 hours. An orbit between the limits loses up to 5 km of its lowest height in 30 days, because the star pulls on it. With 10,000 km as
the upper limit it would lose 16 km, and with 20,000 km it hits the ground. The fastest speed inside the limits is below 5 km/s, so the speed of light is never near. The study uses a point ship. Run
`node --experimental-strip-types test/ship-balance/free-flight-report.mts` in `core/` for the full table.

### Visiting the wreck in orbit (2026-12-26)

The owner approved the [wreck that circles the planet](../characters/loot-wreck-recovery-d2.md#abandoned-scout-in-orbit-approved-2026-12-26) for
[#1340](https://github.com/mr-exception/salimon/issues/1340). It flies, turns and docks like a Scout without engines, with the values above and nothing new. The
[study](../../../core/test/ship-balance/orbital-wreck.mts) visits the wrecks of the first 12 periods from the starting orbit, with engines and stabilizers that deliver
90, 100 and 110 % of what was asked. All 36 visits met, stopped and docked:

| Step | Time | Cost |
| --- | --- | --- |
| Meeting | 24 to 83 minutes | 0.38 to 2.66 GJ |
| Stopping its turn with one stabilizer | 0.4 to 1.8 minutes | 12 to 54 kJ and 6 to 27 points of wear |
| Docking | 2.1 to 3.2 minutes | Like docking with a Scout |

A wreck that nobody visits keeps its height of 100.00 km over a day and never comes closer to the station than 4,011 km. Run
`node --experimental-strip-types test/ship-balance/orbital-wreck-report.mts` in `core/` for the full table.

### Internal D2.6 relative-flight qualification

The [relative flight kernel](../../../core/src/flight/relative-flight.ts)
compares the ship with a tick-bound target ephemeris in the same inertial
frame. It accounts for linear motion and rotation of the target-relative
offset. Position, velocity, attitude, clearance, trajectory and estimated
energy come from read-only simulation of the execution step. The controller
uses signed Ahead/Reverse thrust, hull/target clearance and paid torque.
One reservation funds each whole actuator tick, and actual granted energy
settles wear. Unfunded or infeasible maneuvers and stale or terminal targets
leave physical coasting and an explicit outcome. Contact remains a physical
outcome for the composing owner to settle.

The [focused qualification](../../../core/test/flight-program/rendezvous.test.mts)
uses injected ephemerides, limits and controller gains with the shared
ledger, dynamics and wear rules. It covers aligned and misaligned approach,
Reverse, moving-frame velocity match, rotating hold and attitude, collision
and lost capabilities. It does not configure a Scout flight envelope, bind a
public runtime, or attach a ship to a target.
