---
title: "World & Realism"
domain: "specifications/universe"
status: mixed-contract
---

# World & Realism

> **Current design (2026-12-08):** [Navigation and orbital flight](../navigation/navigation-design.md) governs future 3D world-view and programmed flight. Current browser capabilities are described in [implementation status](../../implementation/current-client-status.md). Historical native evidence is in the [archive](../../decisions/2d-migration-register.md).

## 2D presentation versus physical reality

**Top-down 2D is a presentation and interaction choice, not a two-dimensional universe.** Preserve compatible approved astronomical coordinates, deterministic celestial data, physical mass, time and world identity. The player walks and inspects the **planet surface and Scout interior in overhead illustrated 2D**, while the cockpit opens the future interactive 3D celestial world view. Planet-fixed and ship-local anchors remain authoritative across travel; future planetary renderer layers and collision must refer to the same published world definitions.

The current browser uses sample celestial data and local surface/ship persistence; consult [current status](../../implementation/current-client-status.md) for actual capabilities. Canonical full-universe physics and authoritative multiplayer remain future work.

> **Environmental scope refinement (2026-10-24):** [Planetary environmental art direction](../experience/planetary-environment-art-direction.md) defines future coherent geological provinces, atmosphere/weather, rare generated biospheres, harvesting, natural landmarks and physical exploration; it does **not** approve oceans/river mechanics, habitat simulations, planetary player bases or unrestricted terrain deformation. Existing canonical physical surface and the one-object carrying rules remain authoritative.

## Direction
Salimon's long-term world is intended to model the **known universe**, not only one galaxy; the approved initial playable/catalog package covers the **Milky Way only**. Real astronomical bodies should be represented as faithfully as practical, while fictional planets, systems, anomalies, wrecks, stations, and other points of interest may be added to make the universe playable and interesting. Fixed planet identity and multi-domain seeds are specified in [canonical planetary generation](canonical-planet-generation.md).
## Scale and astronomical model
- Known stars, planets, moons, and major systems should use real-world positions, scale relationships, and orbital behavior where data exists.
- Planets and moons move in realistic orbits rather than remaining static.
- Space-to-surface **normal flight** should be seamless; the future Spatial Jump Drive explicitly uses a **quantum-themed transition while the distant destination loads**, not a routine local travel loading barrier.
- Distances should remain meaningful and physically large.
- Ship speed is primarily determined by ongoing propulsion, physical mass and thrust/efficiency upgrades; starter and future tiers are not assigned arbitrary maximum engine speeds. Under [approved N2 navigation](../navigation/navigation-design.md#approved-n2--flight-programming), ordinary propulsion cannot reach or exceed light speed. Numerical enforcement remains to be validated. See [approved Core impulse and Jump Drive design](../navigation/jump-drive-and-interstellar-travel.md).
- Absenat is deliberately extremely far away and serves as the long-term exploration target. A reusable Core-powered Spatial Jump Drive may displace the entire ship forward by chosen light-distance without changing its velocity; this explicitly fictional FTL technology does not prove the separate alleged wormhole in the narrative.
## World hierarchy
The simulation should be spatially partitioned so only relevant regions are active at full fidelity.
The [catalog and simulation architecture](universe-catalog-and-starter-pool.md) defines fixed sectors, stable origin identities, time-addressable ephemerides and bounded preparation. Suggested hierarchy:
**Universe → galaxy/large region → stellar system → local sector → planet/station/asteroid field/ship → interior/local interaction space.**
This is the long-term spatial hierarchy for native and future browser performance, networking, persistence and backend simulation. The current prototype uses a static compressed six-body catalog and bounded local resource streaming; it does not implement the full hierarchy or backend.
## Locations
Initial supported location categories:
- Planets
- Moons
- Stations
- Asteroid belts
- Wrecks
- Derelicts
- Anomalies
Later phases may add colonies, caves, orbital megastructures, and other location types.
## Planets
- Planets are fully explorable spheres rather than isolated landing zones.
- Different biomes can exist on a planet.
- Biomes may contain different resources, NPC activity, hazards, and environmental conditions.
- Players may encounter NPCs and other players naturally on planetary surfaces.
## Environmental hazards
Planets, moons, and biomes can expose ships and players to hazards such as:
- Temperature extremes
- Acidic or toxic atmospheres
- Radiation
- Pressure differences
- Gravity differences
- Storms and other environmental events
- Darkness and visibility conditions
Ship equipment and player equipment must determine whether a location can be entered safely. Hazards can damage hulls and modules when appropriate protection is missing.
## Persistent simulation
The universe continues evolving even when players are offline or no player is nearby. There is **one shared 1:1 real-time clock** for offline and online players, with **no velocity-dependent time dilation**. The approved [navigation design](../navigation/navigation-design.md) continues authorized active and scheduled ordinary flight programs offline on that clock. Outside authorized flight programs, ships coast with engines off. An explicitly owner-scheduled jump can execute offline after server revalidation under J1. Disconnect does not authorize a jump. A future Jump Drive relocation has an atomic shared-world timestamp and preserves the ship's inertial velocity; it never fast-forwards elapsed universe time. See [shared time and quantum transition contract](../navigation/jump-drive-and-interstellar-travel.md).
A sector/snapshot model should be used:
1. The backend stores persistent snapshots for spatial sectors with timestamps.
2. The backend periodically advances or refreshes authoritative state.
3. A client requests only the sectors relevant to the player.
4. If a snapshot is old, deterministic simulation reconstructs elapsed real time from its timestamp to the current time (no accelerated gameplay) before real-time simulation begins.
5. The backend remains authoritative for state that players must not control, including large astronomical bodies and other protected world state.
Not every object must be simulated at full tick frequency globally. Analytical motion, scheduled events, deterministic catch-up, lower-frequency simulation, and aggregation should be preferred for distant/offline sectors.
## Resource persistence
World resource extraction must persist. Examples include:
- mined-out deposits;
- partially mined asteroids;
- removed physical resources;
- wreck state;
- player-caused damage;
- economy-affecting resource changes.
The backend may regenerate renewable resources periodically as **authoritative mutable-state events/deltas**, but replenishment must account for local and global economic balance rather than blindly resetting locations or rewriting the immutable seeded baseline.
## Authority
The world is a persistent shared simulation.
- Backend-authoritative: astronomical motion, protected large objects, economy-critical global state, NPC canonical state, regeneration schedules, and anti-cheat-sensitive outcomes.
- Client simulation: local presentation, prediction, deterministic catch-up, and approved interactions.
- Player actions are submitted to the backend and become canonical only after validation.
## Confirmed world-model decisions
- Fictional planets have one **published canonical base definition** resolvable reproducibly from an offline package or pinned virtual catalog recipe; the authoritative backend distributes/verifies that **same definition** and owns mutable shared state. Clients derive identical underlying terrain and fixed sites from versioned per-domain seeds and parameters, not player/session randomness. See [canonical generation and approved owner decisions](canonical-planet-generation.md). Previously published fictional worlds may be revised only through explicit, safe, shared-world-consistent migrations; each active version is immutable.
- Real observed bodies should use real geographic/terrain data where practical; Earth and Mars in particular should aim for recognizable real-world terrain rather than purely fictional surfaces. **Approved real-body surface policy:** all observed solid bodies (Earth, Mars, Moon, other Solar System planets and moons, and future cataloged real worlds) preserve published physical geography and collision from their **first authoritative real-scale surface publication**. Improved datasets may add non-displacing detail and scientific presentation only; physical remapping requires a separate owner decision. Today's compressed six-body prototype/engineering fixtures are **not** the frozen authoritative surface. See [canonical generation policy](canonical-planet-generation.md).
- Players cannot build permanent bases or structures on planets. Permanent player construction is limited to the spaceship.
- The universe uses **one global shared world** for all players rather than independent shards.
- In principle, players occupying the same location should all be part of the same world presence; scalability techniques must preserve that shared-world model rather than silently creating separate copies.
## Communication realism
Player communication should be tied to physical communication systems such as radio equipment rather than unrestricted global chat. Communication can account for signal propagation delay, including radio-wave travel time over large distances.
