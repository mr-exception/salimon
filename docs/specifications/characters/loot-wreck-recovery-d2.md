---
title: "Phase D2 — Loot, wreck recovery and relative navigation"
domain: "specifications/characters"
status: approved-future
---

# Phase D2 — Loot, wreck recovery and relative navigation

The owner approved D2.1–D2.6.1 on 2026-12-14. [#1175](https://github.com/mr-exception/salimon/issues/1175) records the decisions recovered from that discussion. The sections below specify the approved target and identify the remaining decisions. Implementation is tracked in the D2 issues. [D1](character-lifecycle-d1.md) governs character lifecycle outcomes, [R1](../inventory/unified-item-inventory.md) governs item accounting, and [N1–N4](../navigation/navigation-design.md) and [J2/J4](../spaceships/module-progression-and-expeditions.md) govern powered flight and progression.

## D2.1 — Public physical loot

A recoverable death, unsafe exit or Stasis Transfer produces one physical container for all dropped carried items, preserving counts, instances, equipped items and installed modules. An item that a player drops on purpose ([D1.7](character-lifecycle-d1.md#d17--primary-items)) becomes the same kind of container. The container can hold the entire drop, including unique, legendary and mission-critical items. [D1.7](character-lifecycle-d1.md#d17--primary-items) removes the former protected-item exception. Items still held in wreck storage are recovered from that wreck.

The container is public immediately. Multiple actors can inspect and interact concurrently, subject to physical reach and eligibility. A recipient can take only what fits under their R1 slot, stack and mass limits. The authority validates current reach and custody and commits the withdrawal and recipient credit together. The container disappears when empty. Retries and recovery from checkpoints preserve committed custody. A [direct trade](../multiplayer/multiplayer-and-npc-interaction.md#direct-trading-approved-2026-12-27) uses the same reach but never puts the items into a public container.

Surface loot stays at the character's last validated physical departure position in the authoritative surface frame. Ship-local loot moves with the ship. Free-space loot inherits authoritative pose and velocity and evolves under physical forces. **Owner-approved 2026-12-22:** if the authority cannot establish a valid physical anchor, preserve custody durably and block affected placement until safe resolution; never delete, duplicate or teleport the loot to an invented fallback. Apply this to recoverable possessions from death, unsafe logout and Stasis Transfer. Interaction and container geometry require qualification.

## D2.2 — Valuation and retention

Grade the contents from trusted base value, rarity, upgrades, condition, quantity and special weighting; include surviving modules, equipment and structure for wrecks. A single legendary item guarantees at least legendary grade and retention regardless of other contents. Recompute the grade after contents change and measure retention from the original creation time; do not extend age through withdrawal or revaluation. Unique and mission-critical physical items participate in valuation and loot. **Owner-approved (2026-12-22):** a container or wreck holding a trusted mission-critical physical item has indefinite retention while that item remains present, independent of other grade inputs. Automatic expiry and storage-pressure cleanup must not remove it. On withdrawal, recompute remaining contents' grade using the original creation age; preserve the transferred item's identity and continued non-expiring mission-critical status. Actual physical destruction can permanently end an instance; [D1.7](character-lifecycle-d1.md#d17--primary-items) governs verified terminal history and a delayed new discovery opportunity for genuinely destroyed mission-critical unique items. Automatic expiry, loss of tracking and unresolved custody are not destruction and must never trigger replacement. Support versioned retention policy and storage pressure handling while protecting significant loot from unapproved automatic deletion.

**Owner-approved initial retention policy (2026-12-21):**

| Loot grade | Lifetime from original creation |
| --- | --- |
| Common | 1 day |
| Uncommon | 7 days |
| Rare | 30 days |
| Epic | 90 days |
| Legendary | 365 days |
| Exceptional | Indefinite |

The initial lifetimes are approved. Storage-pressure cleanup policy remains open and cannot silently override the approved lifetimes, including indefinite exceptional retention.

### Live grades (approved 2026-12-25)

The owner approved these points and grades for [#1282](https://github.com/mr-exception/salimon/issues/1282).

| Content | Points |
| --- | --- |
| One gathered item, ration or marker kit | 10 |
| Suit or suit module, and a stabilizer (approved with [#1332](https://github.com/mr-exception/salimon/issues/1332)) | 10 for each item in its recipe, times 2 for a suit, a stabilizer or tier 1, times 5 for tier 2, times 20 for tier 3 |
| Worn gear | Loses up to half of its points with its condition |
| Hull of a wreck | 100 |
| Utility locker of a wreck | 15, half of what went into it |

| Grade | From points | Example |
| --- | --- | --- |
| Common | 0 | 5 minerals (50) |
| Uncommon | 100 | Starting suit with its module (120), or an empty wreck (100) |
| Rare | 500 | Wreck with 40 gathered items (500) |
| Epic | 2,500 | Three tier 3 modules (3,000) |
| Legendary | 50,000 | No such item exists yet |

- Taking something out lowers the grade. The age still counts from the start.
- A wreck and everything in it share one grade and one lifetime, which counts from the crash, or from the moment when an [abandoned Scout](#abandoned-scout-in-orbit-approved-2026-12-26) comes into view.
- Loot and wrecks wait to disappear while anyone is within 100 m.
- Whoever can take things from loot or stands inside a wreck sees its grade and the time left. Nobody learns them from afar or by scanner.
- A crowded world removes nothing early. No points lead to the exceptional grade. Only mission-critical items will have it, and none exist yet.

The [policy](../../../core/src/loot/scout-policy.ts) has a version, and every record names the one that graded it. An item without a value never disappears.

## D2.3 — Wreck rendezvous and boarding

Approach under physical flight, maintain a close relative position and board by a valid physical passage. The authority checks safe relative position, velocity, alignment, structural state and access. Contact and access tolerances, passage geometry and clearance remain open.

## D2.3.1 — Docking

Compatible operational ports on intact ships and stations can dock and provide direct passage without EVA. This includes intact abandoned ships. Validate relative position, velocity and alignment plus structural and access state before docking. Pilot rights, ownership and access permissions remain governed by their existing contracts. Port geometry and numerical docking safety limits require simulation qualification.

**Owner-approved station docking extension (2026-12-21):** reuse the ship-to-ship docking rules. A station may have multiple ports, each exclusively occupied by at most one compatible ship. The approach must physically match the station port's translational and rotational motion through funded control with verified clearance and permissions. Once latched, the rigid relative pose is maintained by the physical attachment, not continuous station-keeping thrust. Station-local traversal uses the verified station support identity and time-dependent frame transform; authorized players walk directly through a clear connected passage without EVA. Undocking must be denied during passage traversal and preserve physical momentum at release, including the moving port's local velocity. No grant of ownership, cargo access, or control follows from docking. Author stable compatible port mounts, clearance and numerical contact/release envelopes and validate them by simulation before live use. See [#1225](https://github.com/mr-exception/salimon/issues/1225).

## D2.4 — Terminal destruction and wreck custody

Terminal ship destruction produces a persistent physical wreck with its own identity, source ship and causal history. Preserve authoritative position and trajectory, rotation, reference frame and gravity inputs. Permanently disable navigation and preserve the original ship's terminal outcome. An intact abandoned ship remains an intact ship.

Surviving structural parts and modules retain their identities, damage state and upgrades. A validated outcome can classify each as intact, damaged, destroyed but salvageable, or lost. Surviving storage retains its contents. Destroyed storage may release validated physical loot. Reconcile existing ship-local loot, recoverable material and explicitly lost material with exact item and mass conservation. The conversion generates no items and offers no restoration to the original ship. Resolve any effects on Stasis Pods and characters through their actual D1 bindings and survival state.

**Owner-approved ground crash (2026-12-23):** a Scout that hits the ground above 20 m/s is destroyed as a whole. Everyone aboard dies, and the wreck keeps its cargo. At 20 m/s or less it lands unharmed.

### Abandoned Scout in orbit (approved 2026-12-26)

The owner approved these values for [#1340](https://github.com/mr-exception/salimon/issues/1340). They add one kind of wreck that no crash made. It is a dead hull
that never belonged to a character, so the rule above for an intact abandoned ship does not apply to it.

| Value | Approved |
| --- | --- |
| How many | At most one at a time |
| When | Each period of 14 days brings at most one, as soon as none is there |
| Orbit | Round, at the height of the default orbit. Tilted by 10 to 30° against the orbit of the station, and 90 to 270° behind it |
| Turn | 0.5 to 2° each second about any axis, until someone stops it |
| Cargo | 30 minerals, 10 biomass and one tier 2 module: temperature, radiation and poison protection in turn |
| Lifetime | By its [grade](#live-grades-approved-2026-12-25): 30 days while it is full, and 7 days once little is left. It waits while anyone is within 100 m or aboard |

Nobody owns it. Anyone may send stabilizers to it, dock with it and take what it holds, also units that others left on its hull. The
[flight study](../navigation/flight-physics-and-power.md#visiting-the-wreck-in-orbit-2026-12-26) shows what a visit takes.

## D2.5 — Public wreck recovery

Public recovery and salvage require physical access to the actual wreck. Value and retention reflect surviving structure, modules, upgrades, inventories and rare gear under D2.2. Revaluation preserves original wreck age. Damage classification details and numerical yields remain open. Component dismantling, tools, timing and per-component yields belong to D3.

## D2.6 — Funded relative flight

Rendezvous, velocity match, relative position hold and orientation match use the real motion of both bodies and the installed ship's limited propulsion and maneuvering capabilities. Use funded thrust and torque on the shared clock, preserve collision clearance and continue physical motion. Before valid docking there is no artificial attachment or constraint. Insufficient energy or capability can cause deviation, rejection or interruption. Loss of the target terminates the program and preserves physical momentum. Controller gains, tolerances and numerical flight envelopes require qualification.

## D2.6.1 — Remote Stabilization Module

Deploy a limited number of upgradeable thruster units onto wrecks, ships or stations. They can stop, match, align or maintain rotation using finite Core-funded energy. Units have durability and use limits and can be damaged or destroyed. The target's own thrusters can counteract them. 

**Owner-approved operating rules (2026-12-21):** units are craftable, reusable physical equipment. Deploy from the originating spaceship onto compatible target mounts within qualified range. Each unit has independent power, durability and upgrade levels and consumes actual granted energy from its originating ship's Core. Multiple units may cooperate through the same authoritative physical target step; their forces, torques, energy and wear must be accounted for without double settlement. Surviving units may be retrieved through authoritative physical access and conserved custody. Public wrecks require no owner permission for deployment; continue to validate physical access, mount compatibility and other safety conditions. Intact ships and stations require explicit authorized permission for deployment and continued operation. Hostile deployment is deferred to later PvP design. Qualify deployment range, power, maximum unit count, wear/endurance, geometry, recipes and crafting costs through balancing.

The [internal Core operation](../../../core/src/stabilization/owner.ts)
checks the current owner and a same-frame physical deployment proof.
Placement requires the supplied range, an available unit and mount, approved
access and full payment from the originating Core. The unit keeps its
identity and its mount/frame binding. Each subsequent tick rechecks the
mount and the target's permission. Loss of those facts leaves the unit
unavailable and preserves its last recorded custody.

Stop, match, align and maintain request power for the mounted nozzle
geometry. Actual grants determine force, torque and exact wear. The
physical step uses the target's principal moments and its other forces and
torques, so continued motion and opposing thrust remain possible. Unit
custody, the Core power allocation and the target outcome commit together
with one receipt per module and tick. The region owner supplies the
complete set of loads and other forces before the step.

The [fixture](../../../core/test/flight-program/stabilization-fixture.mts)
uses a synthetic bidirectional couple, versioned mount ratings and
controlled target/approach bodies. These inputs establish an internal test
envelope. The live world uses the same physical step on Scouts in orbit, with the other
owner's consent ([live stabilizers](../../architecture/backend/backend-architecture.md#live-stabilizers)).
On the [wreck in orbit](#abandoned-scout-in-orbit-approved-2026-12-26) they need no consent. Units on stations, and upgrades, are not live.

## Internal Core delivery

The [D2.1 recovery service](../../../core/src/loot/physical-recovery.ts) uses
the existing D1 outcome ID as the physical container ID. Original departure
custody and its frame remain the provenance record. A revisioned remainder
and empty state control current custody. A withdrawal checks the active
session, owner fence, current reach and recipient capacity, then commits the
remainder, recipient inventory and operation receipt together. Inspection
reads a snapshot without committing a receipt or changing custody. Core
requires the simulation owner's current frame and access proof. It has no
built-in geometry, fallback or retention policy. The live region binds it for
loot on the ground and aboard ships, see
[live loot](../../architecture/backend/backend-architecture.md#live-loot).

The [internal retention policy](../../../core/src/loot/valuation.ts) takes
versioned catalog values, weights, ordered grades and lifetime/pressure settings
from its owner. The live world uses the [live grades](#live-grades-approved-2026-12-25). Inspections evaluate current
contents, and each committed recovery records the revised score and policy
digest. The [maintenance service](../../../core/src/loot/retention.ts) expires
eligible custody only at or after the configured boundary on the verified
shared tick, measured from the original departure. It checks the current
revision, policy, content and frame in the same transaction and retains expired
contents as terminal provenance. Unresolved data and protected grades remain
ineligible. Record and mass pressure are read-only regional measurements.

[Internal terminal conversion](../../../core/src/wrecks/terminal-conversion.ts)
requires the region owner's verified ship-wide terminal event, actual source
assembly, damage classifications and physical storage anchors. Core writes a
wreck and a sequence-bound terminal outcome while removing active ship
custody. In the same transaction, it applies the D1 consequences to assigned
pods on that ship, retains valid locker contents, releases only physically
anchored stock and attaches existing ship-local loot to the wreck without
copying custody. A destroyed but salvageable part can still hold its contents. A lost part cannot. Archived or truly lost material stays traceable to the
terminal event. Occupants with a pod elsewhere are governed by ordinary D1
survival and retain that pod binding.

A physically admitted inspector can see remaining parts, public storage
handles and their current D2 valuation. The wreck's original creation tick
continues to govern its age. Wreck-contained stock uses normal recovery
transactions. The maintenance service ends a wreck together with all its contents. Structural disassembly and recovery
of machine-internal material require further policy and implementation.

The internal [boarding service](../../../core/src/wrecks/boarding.ts) requires
a current, fenced world observation of a physical passage crossing. It converts
the actual crossing position, linear velocity, angular velocity and attitude
into the moving wreck's frame, including the tangential velocity at the
crossing point. The avatar motion checkpoint and character anchor commit with
one lifecycle receipt. Inspection and withdrawal of individual wreck-local
stock require a character aboard the same wreck and current physical reach.
The world provider owns station keeping, passage geometry, suit and hazard
decisions, and transactional checkpoint publication. Scene geometry, playable
EVA and public transport remain outside this internal boundary.

In the live world, people walk into the wrecks that lie on the ground, and through docked openings into the one in orbit. The [region
owner](../../architecture/backend/backend-architecture.md#live-wrecks) moves them itself, so the boarding service for
wrecks in open space stays internal.

Two Scouts [dock in the live world](../../architecture/backend/backend-architecture.md#live-flight) under the same rules: funded approach,
consent, matched ports, closed doors for release and no rights through docking. The region owner keeps the pair and the crossings in its checkpointed state, like doors and
walking.

A Scout also docks with one turning [station](../../architecture/backend/backend-architecture.md#live-flight) there. Funded thrust and torque match the port, each port
holds one ship, and release keeps the speed and turn of the port. Everybody may dock, because the station has no owner. People walk through its hall
between the docked ships. The services below stay internal, because the region
owner composes these rules itself.

The internal [docking contact evaluator](../../../core/src/docking/contact.ts)
compares two current port samples in a common inertial frame. It checks
compatibility, occupancy, opposed port axes, roll and relative linear and
angular motion against caller-supplied qualified limits. The latch derives each port's current point and axes from its body-local mount
and the body's verified inertial pose. Point velocity includes motion from
rotation about the ship or station origin.
The internal [latch service](../../../core/src/docking/latch.ts) commits both
port reservations, the dock relationship, a world-owned constraint and passage,
and the operation receipt together. Release requires the world owner to
validate both departure frames and retire the passage in the same transaction
as the port release. The internal [release check](../../../core/src/docking/release.ts)
requires a common inertial frame and preserves each body's position, attitude,
linear velocity and angular velocity at the instant the constraint is removed.
A concrete world adapter for funded terminal approach, current port clearance,
and separation after release is still required. The internal
[ship-to-ship passage service](../../../core/src/docking/passage.ts) locks the
active dock against concurrent release while the world owner verifies and
journals a physical crossing. The character anchor and receipt commit in
that transaction. The
[ship-to-ship delivery](https://github.com/mr-exception/salimon/issues/1181)
does not admit or release station docks. Those use the separate station
adapter described below.

The internal [ship docking adapter](../../../core/src/docking/ship-adapter.ts)
requires the owner's committed terminal flight outcome and its flight-only
funding. It binds the outcome to the requested port pair, current fence and
both currently locked poses. Installation consumes the approach exactly once
with the existing port, link and receipt transaction. Removal preserves both
locked inertial poses at the instant of release and publishes them with passage
retirement. The same entry point exposes authenticated passage. The isolated
integration uses the approved target-relative flight kernel and the existing
Mongo-backed qualification owner. Fixture port geometry and limits qualify
the internal transition.

The internal [station docking adapter](../../../core/src/docking/station-adapter.ts)
([#1225](https://github.com/mr-exception/salimon/issues/1225)) reuses that
latch, passage, funded approach and receipt custody with a station as the
target. Its caller supplies the authored ports, fixed in the station's own
frame, with their minimum clearance and walkable opening, plus the contact
envelope and the envelope for an attached pair. Core has no built-in station
geometry or limits, and an unknown port is refused.

An avatar on a station has a `station-local` anchor that names the station.
Each use needs the owner's
[station support observation](../../../core/src/world/support-frame.ts): the
station identity, availability and inertial pose for that exact tick and
fence. A stale, foreign or unavailable support is refused. Changing between
the ship, station and inertial frames keeps the avatar's physical position,
velocity, spin and attitude, including the speed added by station rotation. A
crossing must be inside the authored opening while both ports still move as
one rigid body, and its motion commits with the character anchor. A failed
port closes the walkway but does not by itself prevent release. Release is
refused while the passage is occupied or blocked, or while the pair does not
move rigidly. Otherwise the ship leaves with the motion the turning port gave
it. The [fixture](../../../core/test/docking/station-adapter.test.mts) flies
a funded approach to a drifting, rotating station. Its numbers are test
inputs only. Real port geometry and limits still need qualification, and live
composition belongs to [#1282](https://github.com/mr-exception/salimon/issues/1282).


The [internal D2.6 flight kernel](../navigation/flight-physics-and-power.md#internal-d26-relative-flight-qualification)
adds forecasted and funded rendezvous, velocity match, position hold and
attitude match against a verified target ephemeris. Its tolerance and
actuation inputs require owner qualification before public use.
