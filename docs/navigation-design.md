# Navigation and orbital flight — current design

**Status: owner-confirmed direction, detailed design pending (2026-12-08).** This document supersedes conflicting forward requirements for ship-centered panoramic observation, manual steering and scripted launch/landing. Existing browser flight remains a prototype until replacement is delivered and verified. Do not treat proposals or historical native implementation as shipped functionality.

## Confirmed decisions

- Salimon remains an illustrated, strict overhead 2D game for planetary walking, ship interiors, equipment, survival, resource gathering and construction. The universe and spacecraft physics remain genuinely three-dimensional.
- The cockpit provides an interactive 3D world view for navigation and cartography, not a first-person piloting camera. Zoom, focus on a celestial body, rotate the view around it and inspect its globe/surface in the manner of Google Earth. Camera operations do not command the ship or change authoritative positions.
- Flight is controlled by navigation programs. The player specifies ship direction and thruster power to change trajectory. Flight programs command actual propulsion, consume actual Core energy, and operate under the same physics as ordinary thrust. No animation-driven translation, free acceleration, orbit locking or teleportation for ordinary flight.
- **Takeoff:** from a supported surface site, execute a physical ascent and orbital insertion. Finish only in a verified stable orbit. The ship then remains in orbit under gravity and momentum until another maneuver changes it.
- **Orbital insertion:** a ship must reach a planet's acceptable approach distance before the player can activate an orbit sequence. Admission also requires physically feasible capture (relative velocity, propulsion, energy, clearance and other safety conditions); exact thresholds are pending. The sequence performs real thrust/braking until a stable orbit is reached.
- **Landing:** from a verified planetary orbit, choose a point on the globe and activate a landing sequence. Deorbit, descend and brake with physically funded thrust, ending at that actual site. Transition to the overhead surface only after touchdown; planet-fixed coordinates and persistent site identity must agree with the canonical planet definition.
- Flybys follow ordinary gravity, momentum and any applicable drag/contact. A nearby planet does not automatically capture a ship. No cinematic substitution for motion or energy.
- Energy-only fictional propulsion is retained: joules (J), watts (W = J/s), newtons (N), kilograms (kg); no reaction-mass tank. Actual funded energy E yields impulse kE, with baseline k = 1 N·s/J. F = kP for actual funded power P and velocity increment = impulse/current mass. No second kinetic-energy debit. Example: 100 J at 10 W lasts 10 seconds, producing 10 N and 100 N·s at baseline efficiency, absent other loads/generation. The conversion coefficient is fictional, not a physical equality between energy and force.
- A single persistent multiplayer universe advances at 1× real time for everyone; no personal time acceleration, game-wide player pause, or relativistic clock divergence. Server authority owns state; presentation and player presence are independent of motion.
- The previously designed physical Jump Drive is the extraordinary-distance travel mechanism; its further design and implementation are deferred. Do not compress distances or introduce a new warp system here. See [Jump Drive](jump-drive-and-interstellar-travel.md).

## Reuse the existing contracts

Use [physics and power](flight-physics-and-power.md), [canonical planets](canonical-planet-generation.md), [scanner discovery](universe-scanner.md), [cockpit and reconnect](cockpit-navigation-and-reconnect.md), [backend architecture](backend-architecture.md) and [persistence](backend-persistence-recovery.md). Preserve owner-only navigation, one occupied pilot chair, physical ship/site identity, scanner/discovery secrecy, and shared-time causality. A view change is not a flight command. The existing [browser flight](browser-launch-landing.md) and [panoramic](panoramic-navigation-design.md) documents describe the delivered predecessor, not the target control scheme. Historical technical sources are indexed in [archive register](2d-migration-register.md).

## Remaining design discussions (not approved implementation details)

| Topic | Decisions still required |
| --- | --- |
| N1 World view | Camera pan/orbit/follow/focus semantics, zoom scale and LOD, physical versus symbolic size, selection/occlusion, discovery-gated chart layers, surface-point preview, HUD, gestures and accessibility. |
| N2 Flight programming | Exact orientation command/reference frames; whether burns use duration, explicit stop, or target velocity; start time, queue, maneuver conflict/cancel, execution telemetry, emergency controls, power interruption and safe restart. Rotation energy/torque versus existing fixed angular rate. |
| N3 Planetary operations | Definition of stable orbit, target altitude/inclination, acceptable approach distance/speed and capture feasibility, site eligibility, orbit-to-site reachability, landing velocity/contact, construction and door interlocks, validation/abort/failure and energy forecasts; no forced success. |
| N4 Energy and simulation | Balance Core capacity/generation, resource yields, propulsion and auxiliary load against Scout mass and canonical gravity; multi-consumer priorities/reservations, exact funded integration; offline automated propulsion exception versus legacy engines-off rule, timed equipment processing and authoritative reconnect. |
| N4 Migration | Port/reuse historical mathematics and deterministic fixtures in the TypeScript backend; integrate browser commands, 2D/3D transitions, persistence and existing save migration; verify numerical stability, contact, no duplication and multiplayer ordering. |

Additional ideas such as multi-maneuver queues, predicted paths, automatic time scheduling, orbit adjustment, velocity matching, notifications and detailed heating/torque are proposals until explicitly refined. Existing approved rules outside the changed scope remain in force. Ordinary-engine at/above-light-speed behavior remains unresolved; no speed cap or superluminal gameplay rule is approved here.

## Implementation and acceptance boundary

No new issues or runtime implementation are implied by this documentation change. Plan N1–N4 against the existing issue queue after owner discussion, with explicit prerequisites and acceptance criteria. For any future launch/capture/landing program, verify that energy and thrust receipts reconcile with the actual trajectory, zero funding gives zero powered impulse, conservation and contact remain valid, interruption never resets position/velocity, and both online and offline processing obey one authoritative timeline. Test stable orbit/coast, capture rejection, failed landing, mass changes, blackout, reconnect, concurrent clients and renderer remounts. Numerical prediction is read-only and must use the same physical model as execution.
