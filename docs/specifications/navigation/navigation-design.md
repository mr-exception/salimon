---
title: "Navigation and orbital flight — current design"
domain: "specifications/navigation"
status: mixed-contract
---

# Navigation and orbital flight — current design

**Status: owner-approved N1–N4 design (2026-12-10); implementation and numerical validation pending.** This document supersedes conflicting forward requirements for ship-centered panoramic observation, manual steering and scripted launch/landing. Existing browser flight remains a prototype until replacement is delivered and verified. Do not treat proposals or historical native implementation as shipped functionality.

## Confirmed decisions

- Salimon remains an illustrated, strict overhead 2D game for planetary walking, ship interiors, equipment, survival, resource gathering and construction. The universe and spacecraft physics remain genuinely three-dimensional.
- The cockpit provides an interactive 3D world view for navigation and cartography, not a first-person piloting camera. Zoom, focus on a celestial body, rotate the view around it and inspect its globe/surface in the manner of Google Earth. Camera operations do not command the ship or change authoritative positions.
- Flight is controlled by navigation programs. The player specifies ship direction and thruster power to change trajectory. Flight programs command actual propulsion, consume actual Core energy, and operate under the same physics as ordinary thrust. No animation-driven translation, free acceleration, orbit locking or teleportation for ordinary flight.
- **Takeoff:** from a supported surface site, execute a physical ascent and orbital insertion. Finish only in a verified stable orbit. The ship then remains in orbit under gravity and momentum until another maneuver changes it.
- **Orbital insertion:** a ship must reach a planet's acceptable approach distance before the player can activate an orbit sequence. Admission also requires physically feasible capture (relative velocity, propulsion, energy, clearance and other safety conditions); thresholds are derived from physical feasibility and validated tuning. The sequence performs real thrust/braking until a stable orbit is reached.
- **Landing:** from a verified planetary orbit, choose a point on the globe and activate a landing sequence. Deorbit, descend and brake with physically funded thrust, ending at that actual site. Transition to the overhead surface only after touchdown; planet-fixed coordinates and persistent site identity must agree with the canonical planet definition.
- Flybys follow ordinary gravity, momentum and any applicable drag/contact. A nearby planet does not automatically capture a ship. No cinematic substitution for motion or energy.
- Energy-only fictional propulsion is retained: joules (J), watts (W = J/s), newtons (N), kilograms (kg); no reaction-mass tank. Actual funded energy E yields impulse kE, with baseline k = 1 N·s/J. F = kP for actual funded power P and velocity increment = impulse/current mass. No second kinetic-energy debit. Example: 100 J at 10 W lasts 10 seconds, producing 10 N and 100 N·s at baseline efficiency, absent other loads/generation. The conversion coefficient is fictional, not a physical equality between energy and force.
- A single persistent multiplayer universe advances at 1× real time for everyone; no personal time acceleration, game-wide player pause, or relativistic clock divergence. Server authority owns state; presentation and player presence are independent of motion.
- The physical Jump Drive is the extraordinary-distance travel mechanism. [Approved J1](jump-drive-and-interstellar-travel.md) defines its operating rules, including owner-scheduled execution offline after revalidation. Numerical balance and exact safety margins remain to be qualified; see [delivery status](../../STATUS.md) for implementation and integration. Preserve astronomical distances and the shared clock.

## Reuse the existing contracts

Use [physics and power](flight-physics-and-power.md), [canonical planets](../universe/canonical-planet-generation.md), [scanner discovery](../universe/universe-scanner.md), [cockpit and reconnect](cockpit-navigation-and-reconnect.md), [backend architecture](../../architecture/backend/backend-architecture.md) and [persistence](../../architecture/backend/backend-persistence-recovery.md). Preserve owner-only navigation, one occupied pilot chair, physical ship/site identity, scanner/discovery secrecy, and shared-time causality. A view change is not a flight command. The existing [browser flight](../../implementation/browser-launch-landing.md) and [panoramic](../../implementation/panoramic-navigation-design.md) documents describe the delivered predecessor, not the target control scheme. Historical technical sources are indexed in [archive register](../../decisions/2d-migration-register.md).

## Approved N1 — Interactive world view

Perspective camera independent of ship orientation, initially focused on the player's ship. Left drag orbits the focus, middle drag pans, wheel zooms smoothly on a logarithmic scale. Single click selects, double click focuses; moving focus is followed automatically. Use physical dimensions with symbolic markers and level of detail for distant objects; support selection despite occlusion, accessible controls and gestures. Display only discovered celestial bodies and detectable entities, preserving scanner secrecy. Continuous globe inspection and surface-point selection; toggle orbital paths and display current/predicted ship trajectory. Live clock only. HUD shows selected object, distance, relative velocity and available programs. Camera input never commands ship motion.

## Approved N2 — Flight programming

Owner selects orientation in 3D or relative to a celestial object/reference frame. Physical rotation has limited angular speed and consumes Core energy. Thrusters have mutually exclusive Ahead and Reverse modes, each independently selectable at 0–100% of its rated maximum. Ahead applies along heading, reverse opposite it; zero power coasts. No mandatory 180-degree rotation for aligned braking; lateral correction requires alignment. Automatic programs select mode and power based on vector error, taper/stop thrust when target velocity is achieved. Distinct directional ratings permitted.

Initial programs: set orientation, continuous thrust (until stopped or unfunded), timed burn, target relative velocity vector, emergency braking (toward zero relative velocity), match velocity of moving target, and unpowered coast/wait. Start immediately or schedule at future universe time; sequential queue, one program controls propulsion/orientation at once. Preview trajectory, duration and energy; cancel without resetting state. Shortage stops powered maneuver, preserves momentum; interrupted program requires explicit confirmation to resume. Active/scheduled authorized programs execute offline on server; record completion/failure/interruption notifications. Ordinary propulsion must remain below light speed; numerical enforcement to be validated without silently violating energy/state accounting. Jump Drive is separate. Server validates and executes all programs.

[D2](../characters/loot-wreck-recovery-d2.md#d26--funded-relative-flight) specifies funded rendezvous, velocity match, relative position hold and orientation match for moving targets. Its [docking contract](../characters/loot-wreck-recovery-d2.md#d231--docking) defines when physical attachment and direct passage can occur.

## Approved N3 — Planetary operations

Stable orbit is a physical gravity/momentum trajectory, default circular; altitude derived from radius, atmosphere and terrain, inclination from approach or departure site, both optionally customizable within safe bounds. Verify predicted clearance from atmosphere/terrain and continued gravitational binding over a defined period; no propulsion cost for unpowered orbit, paid corrections only.

Takeoff admission requires sufficient thrust, energy and structural integrity, closed exterior doors, occupants aboard inside; calculate physical ascent with gravity, drag, mass and terrain, finishing only in verified stable orbit. Occupants may walk inside during takeoff.

Orbital insertion requires presence in a planet-specific approach region and dynamically feasible relative speed, braking distance, energy and clearance. Use real ahead/reverse thrust; reject infeasible plans. Flybys remain natural trajectories without automatic capture.

Landing requires verified orbit and selected canonical globe site. Reject unsuitable slopes, obstructions, liquids and insufficient footprint. Plan necessary orbital adjustments, wait for real-time orbital opportunity, physically deorbit/descend/brake, and verify safe surface-relative touchdown including planetary rotation. Only then enable overhead surface access at the matching persistent site.

Preflight forecast shows energy, duration and safety; require additional safety reserve and isolate reserved charge from ordinary consumers. Cancellation preserves state at every stage; attempt physically feasible safe orbit/emergency landing when needed, otherwise normal collision/destruction applies. Programs continue offline and record outcomes. Exact tolerances, safety margins, verification periods, approach and touchdown thresholds require physical validation rather than arbitrary fixed values.

## Approved N4 — Energy and simulation

See [flight physics and power](flight-physics-and-power.md) for retained physical model, provisional Scout targets, power network, rotation and offline simulation. Backend is authoritative; client presents/interpolates and submits commands. Shared testable TypeScript physics domain, fixed steps initially targeting 60 Hz for demanding interactions, adaptive or analytical propagation where accurate for distant/coasting/offline states. All share 1× time. Forecasts use the execution model. The [persistence contract](../../architecture/backend/backend-persistence-recovery.md#3-periodic-checkpoint-publication) sets an initial target of one verified checkpoint every 5 seconds. Suspend all gameplay simulation and command admission when the latest verified checkpoint reaches 30 seconds of age in the initial single-owner deployment. Independently validate orbital stability, contact, energy and deterministic recovery. Preserve versioned persistence and migration, multiplayer ordering and existing authority contracts.

## Delivery and acceptance

N1–N4 product decisions approved, not shipped. Implement against dependency queue with explicit acceptance and blockers. Verify energy/thrust receipts against trajectories, zero funding gives zero powered impulse, no free translations, cancellation preserves state, online/offline share timeline, stable orbit/coast, capture rejection, failed landing, mass changes, blackout, reconnect, concurrent clients and renderer remounts. Predictions are read-only. Numerical Scout tuning, resource yields, rotation torque coefficients, orbital tolerances and integration/error budgets require reproducible validation according to the owner-approved [balancing approach](flight-physics-and-power.md); candidate tuning requires owner approval before production adoption. Do not claim readiness until verified. J1–J4 product design is approved; numerical balancing and implementation remain. See [progression and expeditions](../spaceships/module-progression-and-expeditions.md).
