---
title: "Backend architecture: authoritative simulation and networking"
domain: "architecture/backend"
status: mixed-contract
---

# Backend architecture: authoritative simulation and networking

> **D1 owner-approved (2026-12-14):** [Character lifecycle D1](../../specifications/characters/character-lifecycle-d1.md) governs power/wear death, dynamic pod claims/unassignment (including offline PvP), confirmed logout, 60-second network grace, transfer codes, suitless arrival and primary items. Conflicting predecessor wording or TBDs below are superseded; unrelated open questions remain.


> **Navigation integration:** [orbital navigation design](../../specifications/navigation/navigation-design.md) and [flight physics/power](../../specifications/navigation/flight-physics-and-power.md) govern future ShipModule flight programs. Do not treat offline propulsion exemptions, scheduling, or new API signatures as decided until refined. Shared 1× server authority and existing persistence rules remain unchanged.

**Status:** Approved authoritative backend design baseline (2026-11-05). Core now contains authentication, internal gameplay domains, canonical world readers, a fenced scheduler and opt-in WebSocket transport; see [delivery status](../../STATUS.md#backend). Public gameplay admission, integrated simulation and client cutover remain separate.

**Decisions recorded:** NestJS + TypeScript + MongoDB; a modular monolith running simulation **inside the single NestJS Node.js process initially**; **fully server-authoritative** gameplay with client-side input prediction; one canonical persistent universe; and checkpoint-based crash recovery with strict staleness suspension. The companion [persistence/recovery contract](backend-persistence-recovery.md) owns durability, write ordering, failure modes, and restart behavior.

**B1 authentication and rollout:** The owner-approved [authentication specification](backend-authentication.md) and [external configuration handover](backend-b1-configuration.md) govern account policy and the `core/` location. Existing client-only gameplay stays independent until B8.

**Specification precedence:** Current browser capabilities are inventoried in [current-client-status](../../implementation/current-client-status.md), [technical-architecture](../client/technical-architecture.md) and [playable-2d-foundation](../../implementation/playable-2d-foundation.md). Existing approved multiplayer/presence, [cockpit/reconnect](../../specifications/navigation/cockpit-navigation-and-reconnect.md), [Stasis Pod/run lifecycle](../../specifications/characters/stasis-pod-and-transfer.md), [R1 inventory contract](../../specifications/inventory/unified-item-inventory.md), [canonical planetary generation](../../specifications/universe/canonical-planet-generation.md), and [universe expansion](../../specifications/universe/universe-expansion-approved-design.md) define gameplay rules. This file introduces backend boundaries, not new balancing, damage, physics, canonical catalog, or authentication-product decisions. Historical Rust/native save or networking notes are **not** current browser implementation.

## 1. Technology and deployment scope

| Concern | Initial choice | Boundary |
| --- | --- | --- |
| Server | NestJS on Node.js, TypeScript | One process; framework only at adapters/composition |
| Database | MongoDB, with Mongoose via `@nestjs/mongoose` proposed | Repositories and persistence coordinator own database access |
| Game protocol | Native browser WebSocket on Core’s NestJS HTTP server; REST for account/admin/static endpoints | Versioned typed commands and snapshots, no client-authoritative writes |
| Session identity | JWT-based authenticated sessions proposed | Account and session policies are specified in [B1](backend-authentication.md) |
| Simulation | Fixed-step, framework-independent TypeScript game core | One logical authoritative writer per region, initially all owned by one process |
| Client | Existing React/TypeScript overhead 2D + cockpit 3D radar | Predict local movement, render/interpolate, reconcile; never author canonical changes |
| Packaging | `core/`, `shared/protocol/`, `shared/game-core/`, `docker/Dockerfile.server` proposed | These are target ownership boundaries; use the repository tree and delivery status for actual modules |
| Deployment | Docker / Coolify; future root Compose service | **One active simulation-owning server replica** until handoff/fencing exists |

Do **not** introduce Kafka, Redis, Kubernetes or microservices for the first vertical slice. Leaving domain interfaces extractable does not imply distributed execution is already supported. MongoDB transactions require replica-set or sharded deployment; a single-member replica set is suitable for local development **but not highly available**. Production backups, monitoring, TLS, secret handling and failover require implementation plans.

## 2. Domain module ownership

| Module | Primary responsibility | Explicit non-responsibility |
| --- | --- | --- |
| `AuthModule` | Authenticate account/session and authorize a connected character | Does not decide game physics or world visibility |
| `NetworkModule` | WS/REST transport, envelopes, admission, outbound dispatch | Does not mutate game state directly |
| `SimulationModule` | Clock, fixed-step scheduler, command sequence, region ownership, order of effects and publication | Does not embed Mongoose, NestJS gateways or renderer types in game core |
| `UniverseModule` | Canonical universe clock, versioned catalog, celestial frames and ephemeris queries | Does not invent missing observational/source data |
| `WorldModule` | Planet sites, stable entities, interaction footprints and mutable world deltas | Does not credit inventories |
| `PlayerModule` | Player simulation, anchored location, movement, health, alive/dead state | Does not own network sockets |
| `ShipModule` | One owner/ship, ship physics, mass, cockpit and machine simulation | Does not implement client radar UI |
| `InventoryModule` | R1 whole-item counts and stable instances, exact integer-gram physical mass accounting, capacity, conservation, transfer proposals | Does not write to collections except via persistence owner |
| `InteractionModule` | Validated use/mining/fabrication/construction command transitions | Does not independently publish or durably commit an outcome |
| `PresenceModule` | Connect/disconnect, active controls/locks cancellation, reconnect anchor and offline passenger tracking | Does not retain offline avatars in world |
| `InterestModule` | Per-subscriber visible/sensed/authorized entity selection, snapshot filtering | Does not reveal hidden world/catalog details |
| `PersistenceModule` | MongoDB codecs/repositories, idempotent critical commits, checkpoint coordinator and recovery | Does not choose domain gameplay outcomes |

`SimulationModule` composes domain functions behind explicit interfaces. Domain code is a pure/controlled-state dependency leaf; NestJS adapters, Mongoose schemas, clock services, and sockets must not leak into `shared/game-core`. Avoid circular imports and broad "god service" dependencies. The composition layer alone joins player, ship, world and ledger invariants.

### Proposed repository layout (future, not created)

Historical target layout (heading retained for existing links). `core/` exists; the diagram is not a current file inventory. See [Core](../../../core/README.md) and [delivery status](../../STATUS.md#backend).

```text
client/                         # Existing 2D React client and panoramic cockpit
core/
  src/
    main.ts
    app.module.ts
    auth/
    network/
    simulation/
    universe/
    world/
    player/
    ship/
    inventory/
    interaction/
    presence/
    interest/
    persistence/
  test/
  package.json
shared/
  protocol/                    # Versioned wire DTOs / validators
  game-core/                   # Pure deterministic simulation and game invariants
docker/
  Dockerfile.client            # Already exists
  Dockerfile.backoffice        # Already exists
  Dockerfile.server            # Proposed
docker-compose.yml             # Extend, do not replace existing client deployment
```

Extract the current `client/src/simulation.ts`, `topDownRuntime.ts`, `topDownFrames.ts`, `topDownTraversal.ts`, `topDownInteraction.ts`, `resourceInventory.ts`, and `resourceLedger.ts` only where tests prove behavior parity and browser dependencies have been removed. Keep camera, art, SVG/Three rendering, DOM/Web Lock and localStorage in the client. Do not equate currently illustrated radar ship motion with already integrated 2D landed-ship movement.

## 3. Authoritative tick and command pipeline

A logical region has exactly one current **simulation owner**. In phase one all regions are held by one server process. A region is a scheduling and visibility partition, **not** a separate gameplay copy/shard; players at the same canonical place must encounter each other.

1. Transport validates envelope/version, socket session, size, command rate, input sequence and authentication. Untrusted commands enter an ordered command queue; no gateway writes state.
2. At a fixed simulation tick, the owner admits commands and checks temporal order, reach, reference frames, permission, authoritative state and gameplay preconditions.
3. Framework-free domain functions compute proposed state/effects in deterministic order. Movement/collision steps and simulated machine work use controlled time; no asynchronous MongoDB calls inside pure integration.
4. **Critical effects** (inventory/source transfer, terminal death/ship loss, ownership, committed machine jobs) are finalized only after the persistence coordinator confirms their durable commit. Do not show an irreversible outcome as final before that point.
5. Noncritical physical state is advanced in memory; versioned snapshots are published on an independent cadence. Critical-event publication follows commit, using the canonical resulting revision.
6. A durable command waiting on I/O blocks conflicting entity mutation/confirmation only; the server must not block the entire fixed-step loop on a database promise. If ordering/collision dependencies make safe continuation impossible, suspend the affected simulation scope until the outcome resolves.

**Initial performance targets, not approved physics balancing:** active simulation at 60 fixed steps/s (consistent with current 2D and ship code); client movement prediction at 60 Hz; outgoing state snapshots at ~20 Hz; rendering at display refresh. Measure actual CPU, latency, dropped ticks, memory, bandwidth and network jitter before making these hard production promises. Never pretend 20 Hz networking replaces 60 Hz simulation. The event loop must not silently discard simulation debt; bounded catch-up or explicit safe suspension is required.

### Internal Core scheduler

The [simulation runtime](../../../core/src/simulation/runtime.ts) advances
each admitted region on the same 60 Hz tick and pinned TT epoch. The
activation owner supplies a verified tick/monotonic-time pair and recovered
region state at that tick. Supply an explicit TT origin and operational
settings for pulse, lease and renewal intervals, I/O timeout, clock gap,
region count, catch-up steps, tick debt, queues, pending effects and snapshot
cadence. There are no production timing defaults. The process uses the
monotonic clock for elapsed simulation time and MongoDB time for its durable
owner lease. The stored timeline binds the TT origin and the identity of the one
world, or of the registry when there are several.
Ownership contention or unknown ephemeris prevents activation.

The [region scheduler](../../../core/src/simulation/scheduler.ts) orders
admitted commands by server sequence. An in-flight durable effect blocks
its entity scope. The domain can suspend the region if a shared collision
or ordering dependency makes further steps unsafe. Other entities keep
stepping when the domain can prove that is safe. Unprocessed debt remains
visible. Exceeding the configured debt or clock-gap limit suspends the
runtime or affected region. Core reports simulation readiness when an
internal composition supplies the runtime. Its metrics include tick,
fence, tick lag, queue depth, pending effects and admission status.

The [checkpointed runtime](backend-persistence-recovery.md#internal-core-checkpoint-composition)
stages critical outcomes and physical checkpoints under the same owner fence.
It enables command admission only after verified recovery and suspends the whole
gameplay runtime at the freshness cutoff. Shutdown stops admission, drains
in-flight transactions and verifies a final healthy checkpoint before releasing
ownership. Offline advancement, live gameplay composition and transport are
downstream integrations.

### Internal gameplay WebSocket

Core can attach the [gameplay gateway](../../../core/src/gameplay-network/gateway.ts)
to its existing HTTP server only when B1 sessions and a live simulation are
supplied. Reverse-proxied upgrades must arrive through the configured immediate
trusted ingress with HTTPS asserted. The gateway requires the exact configured
client Origin, the B1 access cookie and the subprotocol of the [shared codec](../../../core/src/gameplay-network/protocol.ts) on
`/api/v1/gameplay`. It checks [live access](backend-authentication.md#live-access-of-connected-players-1470) before owner
requests and visible replies and closes idle peers on revocation. A new approved
connection replaces the old connection for that account. The live owner verifies
the current connection at admission and continues to own transactional session,
presence, reach and custody checks.

The [shared TypeScript codec](../../../core/src/gameplay-network/protocol.ts)
validates consecutive input sequences and versioned intent, snapshot and receipt
messages. Operation IDs are distinct from input sequences. Split coordinates,
ticks and revisions stay exact as strings. The authority supplies authorized
interest and scanner sets for each connection. The gateway filters each snapshot
against those sets and refuses malformed, older or incompatible snapshots. A
reconnect starts with a fresh connection identity and current authorized snapshot.
The internal receipt reports admission status. Critical outcome confirmation
continues to require the durable gameplay transaction.

[Admission](../../../core/src/admission.ts) protects players from whoever is still outside (#1464):

- New connections have their own budgets: 8 authentications at once, 2 of them and 20 attempts a minute for one client. They never
  take a player's place. A place stays taken until the database has answered, also when the 5-second deadline has ended the socket.
- `connections` counts accounts in the world. At full capacity an account can still replace its own connection, and nobody else gets
  in. Only an authenticated handshake replaces a connection, and never one that asked to come in later.
- The rate and the queue of commands belong to the account, so a new connection does not refill them.
- Every 30 seconds Core pings each player. No answer within 10 seconds counts as network loss and starts the usual grace window.
  Core first reads answers that arrived while it was busy itself.
- The client's address comes from the immediate trusted ingress alone, from the last `X-Forwarded-For` entry. An IPv6 /64 counts as one
  client. Core keeps keyed hashes in memory, at most 4096, and never logs an address. A restart resets every counter.

The durable work behind a connection has [budgets for each account](../../../core/src/online/operation-budget.ts), too (#1468). They outlast a connection, but not a restart:

| Setting in `transport` | Default | Limits |
| --- | --- | --- |
| `operationsPerMinute`, `operationBurst` | 60, 12 | New operations: everything with an operation ID except forecasts, and entering. Repeated ones have a second budget of the same size |
| `forecastsPerMinute` | 6 | Flight forecasts. One computes at a time in Core, and 16 more can wait for half of `ownerRequestMs` |

Core checks them before it queues or writes anything and answers `limited`. Walking, `sync` and reading the notebook or chart only have the command rate.

A refused attempt gets 429 or 503, and `Retry-After` when its budget is spent. The log names the cause as `core.gameplay_refused`.

The caller supplies connection, queue, payload, request timeout, revalidation,
input rate and outbound buffer limits. The gateway closes overloaded sockets
and signals temporary unavailability on authority or storage failure. Production
network budgets still require qualification. The shipped browser client plays only through this connection.

### Several planets in one Core

[`openOnlineGameplay`](../../../core/src/online/gameplay.ts) opens one region for each planet of a [world registry](../../../core/src/world/registry.ts). The entry point runs the planets that its database [was set up for](../../../core/README.md#live-gameplay), which is the published planet unless an operator adds the others. New runs begin only on the first planet unless the setting `startingRegions` names more ([#1532](https://github.com/mr-exception/salimon/issues/1532), [#1533](https://github.com/mr-exception/salimon/issues/1533)).

- **One owner.** All regions run in one process, at the same ticks and epoch, under one fence. `simulation.regions` in the settings is the most that may run. Each region has its own state, collisions, scanner, outcrops, sequence, receipts and checkpoints, and its checkpoints name the world of its own planet.
- **Turns.** Every durable write also writes the owner's row. The transactions of one process therefore take turns. Without that they ran into each other, and a checkpoint of four regions took up to 1.7 s instead of 0.1 s.
- **Routing.** The server takes the region of a connection from the living run when its character enters. A client never names a region, and the IDs of another region are refused like unknown ones.
- **Retries.** An operation that a region already decided goes back to that region, wherever the player is by then. Requests with one ID at the same time go to the same region.
- **New runs.** `startingRegions` names the open planets, by default the first one. The server puts them in an order that follows from its secret, the account and the operation, and asks one after the other. The transaction of a region picks a random free site or records that it has none. So a repeated request gets the same answer, and if no planet has a free site, no run begins.
- **Transfers.** A [Stasis Transfer](#live-character-admission) also works between two planets ([#1534](https://github.com/mr-exception/salimon/issues/1534)). Every step of such an offer needs the facts of both regions: the offer, its review, its checks and the move. So the second region [holds still](../../../core/src/online/joint.ts) first: nobody in it enters, leaves or changes hands, while ships fly on and people walk. Then the region that was asked decides for both in one transaction. Only one such step runs at a time, and a region that does not hold still within half of `ownerRequestMs` is let go, which changes nothing.
- **Arrival.** The traveler gets a new place, its pod and its empty load in the new region, and keeps its health, hunger, notes and own ship. What it carried stays in the old region. The connection belongs to the new region once the move is durable, and its snapshots change over as soon as that region shows the traveler. The own ship stays where it is, works on and flies its queue.
- **Sight.** A snapshot holds only the region of the character. Ticks and the catalog revision go on within one region, and they may jump when the character enters another one.
- **Failure.** If one region has no valid checkpoint, loses the fence or stops, nothing is ready.
- **Without a station.** Flight, scanner and stabilizers work. The mode that turns a hull with the station brings it to rest instead. No abandoned Scout comes, because its approved orbit counts from the station.

### Live character admission

The [online composition](../../../core/src/online/gameplay.ts) binds gameplay
connections to canonical characters in the live regions. A new database has
only the first planet. The compiled
entry point starts it only when `GAMEPLAY_ENABLED=true`; see the [activation
settings](../../../core/README.md#live-gameplay). A connection starts without a
character. `provision` explicitly creates the run, Scout and pod. `enter` places
the account's living character in the world and reports `no-run` or the terminal
outcome otherwise. Safe logout, intentional departure and Stasis Transfer use
lifecycle intents with retry identities. Receipts return after the durable
outcome is live. A refused request rolls back its writes and records the refusal.

The [region owner](../../../core/src/online/region.ts) settles lifecycle requests
one at a time at their causal tick. Each joins the fenced critical-operation
transaction, so character custody, receipts and the recovery record commit
together. Physical facts such as pod occupancy, departure pose and site clearance
come from the region state at that tick. The server resolves the character,
actor and revisions. Clients never supply them.

Losing, replacing or revoking a connection starts the D1.3 grace window, and the
next `enter` before expiry resumes the character in place. Core outages and
restarts supply no network-loss evidence. They withdraw the avatar without loot
loss, void any running window and let the player resume at the recovered position.

A snapshot carries every character and landed Scout within `visibility.distanceM` of
the player's character, inside or outside a hull. The approved distance is 100 m and is
a deployment setting. Each position stays in its own support frame. A Scout carrying a
listed character is always listed too, so a client can resolve every ship frame. The
invitee alone also receives its pending transfer request.

A `move` intent holds a walking direction in ground axes until the same connection
replaces it or ends. The [walking step](../../../core/src/online/walking.ts) moves
each character at the fixed tick with the browser's shared rules in
`core/src/movement/`. It resolves Scout walls and fixtures, other characters and the
edge of the authored flat ground, 80 m from the zone centre. Only the aft opening
changes between ground and ship frames. A character leaves its pod in one step to
the first clear spot on the cabin side and stays inside while none is clear. Input is transient: it
is never checkpointed, and disconnection, replacement and restarts clear it. Walking
continues while a lifecycle request settles, and the outcome keeps the walked
position unless it relocates the character. `self.lastProcessedInputSequence` names
the latest move applied at the snapshot's tick. Mineral and biomass outcrops have no
published footprint, so they do not block walking.

`walk-to` walks around Scout walls and fixtures to a spot within 48 m, given in the
axes of a visible frame. The [route planner](../../../core/src/movement/routing.ts)
has a fixed search budget, and the region plans one route per tick. `self.route`
reports progress. A blocked route ends as `failed` where the character stands.

A free spot is taken exactly. A spot inside a wall, a fixture or a closed door leads to the nearest place beside
it, at most 2.5 m away, that has the usual clearance and can be reached. Of equally near places the one with the
shorter walk counts, then the smaller coordinates. The planner first fills the open cells between all
solids from the character's place, so a room behind a closed door does not count and costs no search. It plans at
most eight places within the same budget. Without such a place, and for a free spot that cannot be reached, the walk fails.

`approach` names a thing instead of a spot: an outcrop, dropped belongings, a standing character, or a part of a Scout as `<ship ID>:<part>` with `entry`, `pod`,
`cockpit`, `storage`, `core`, `fabricator`, `bench` or `locker`. Core chooses the place where the character can use it. It lies inside the same hull, on the character's own side
of a door and where nobody stands. Someone who already stands in such a place arrives without a step. The walk then follows the same rules as `walk-to`. `approach` only walks: it
says nothing about who may use the thing, and the request that uses it is checked on its own.

While the character walks a route, `self.way` holds the turns that are left, in order and at most 64, in the axes of
the ground chart, of the ship or wreck in flight around the character, or of the station. The last one is where the walk ends. It belongs
to the walk that `self.lastProcessedInputSequence` names. Only the walking player receives it, and it is never stored.

`interact` names the wanted state, so a repeated request never undoes itself:

- `open` and `close` operate a Scout's aft door within 1.3 m, for any character.
  Physical access is the only gate. The door never closes on someone in the doorway,
  and its state is checkpointed.
- `enter-pod` moves a character within 1.9 m into its own assigned operational pod,
  where safe logout can be prepared. With another pod it [claims that pod](#claiming-another-pod).
- `sit` puts the ship's owner in its pilot chair when the Scout has energy outside its emergency reserve.
  `stand` returns to the first clear spot beside the chair. An ended connection frees the chair.
  Sitting grants no flight control yet.

- `equip-tool` and `stow-tool` take a carried gathering tool in and out of hand. `gather` works
  an outcrop with the tool, and `stop-gathering` ends that.

Door, stand, tool and gathering actions settle at their tick. Pod entry and sitting
settle like the other lifecycle requests. Snapshots carry each visible character's
posture and each visible Scout's door state. A pilot stays seated when the power ends, and
the client then closes the cockpit view. Admission respects
committed pod loss and death, and the [live pod](#live-stasis-pod) wears at every tick.

### Live health, hunger and tiredness

Every character in the world has [health, hunger and fatigue](../../../core/src/online/vitals.ts) by the
[shared survival rules](../../../core/src/survival/survival.ts), also during a disconnect grace
window. A rested character lasts 18 hours. Below half its rest it walks slower, and work slows
as in the browser. An exhausted character can walk and rest, but cannot gather, move items, change
gear, use machines or take the pilot chair. `self.vitals` shows the health in HP, and
the food and rest left.

Time out of the world is rest, three times as fast as tiring, for up to six hours. That covers
logout and Core outages, and is measured on the universe clock. The condition is checkpointed with
the character and stored in its record when it leaves the world. A crash can take back up to the
newest five seconds.

In the live world a full stomach lasts three hours, as
[approved on 2026-12-23](../../specifications/spaceships/spaceship-building-and-survival.md#live-rations-approved-2026-12-23).
The browser keeps its 30 minutes. `eat` consumes one carried ration in the owner's transaction and
restores 40 of 100 points, and what does not fit is wasted. Anyone awake can eat, also when exhausted.
Hunger waits while a character is out of the world. An empty stomach costs 1 HP every 10 seconds,
so a healthy character starves in about 33 minutes. Its death settles as a server event that no pod
prevents: it ends the run with the cause `starvation` and leaves the carried items where it died.

Each character also keeps the tick at which it last lost health to hunger or a hazard. Exposure that a suit absorbs, or that
only builds up, does not count. As [D1.4](../../specifications/characters/character-lifecycle-d1.md#d14--transfer) requires, a Stasis
Transfer is refused while either participant lost health in the last 60 seconds. Core checks both when the offer is made, read,
approved, confirmed and committed. The tick is checkpointed and stored like the condition, so neither a restart nor a new visit
clears it. Nobody can fight yet, so nobody counts as being in combat.

An open offer shows in the snapshots of both sides: the traveler sees `transferRequest`, and the owner of the Scout sees `podOffer`,
which also asks for the death of a sleeper that it did not confirm yet. [`offers.ts`](../../../core/src/online/offers.ts) ends an
offer after 60 seconds or with its code. It also compares the live facts that the offer depends on, such as both connections, the
place of the owner, the pod, its holder and lost health. Only when one of them changes does Core check the stored offer again, so
an open offer costs no database work. An offer that can no longer settle disappears from both snapshots. It moves nothing, and the
code stays valid until it expires or is used.

### Live hazards

The [environmental publication](../../../core/src/world/environment.ts) holds the
[approved conditions](../../specifications/characters/spacesuit-and-hazards.md#approved-conditions-on-the-live-starting-planet-2026-12-24)
of the starting planet. It is pinned by digest and supplements the world publication without changing it.
The region applies it to every character on the ground at the fixed tick, by the
[shared hazard rules](../../../core/src/survival/hazards.ts). The inside of every Scout is a safe place, on the ground
and in flight, whatever its door and power do.

- The functioning modules of the worn suit absorb what they can and wear. A module with nothing left is gone.
- Radiation and poison build up to 100 and then take health. Temperature takes health at once.
- `self.climate` shows the conditions outside, also to someone inside a Scout on the ground. `self.exposure` shows the buildup and names what takes health now,
  while a hazard still acts. `self.cargo.gear` shows the live condition of the modules. Wear does not change the cargo revision,
  so it never refuses a player's request.
- Wear and buildup live in the checkpointed character. The next committed change of the character, and every way out of the
  world, stores them. A crash can take back up to the newest five seconds.
- [`player-stats.ts`](../../../core/src/survival/player-stats.ts) turns the published condition into named values and their causes, by the rules that Core applies at each
  tick: the walking and gathering pace, the protection by hazard, and what hunger, tiredness, starvation, worn modules and the learned tool upgrade change. The client reads it from its own snapshot, so
  the protocol has no field for it, and nobody else learns it. What is missing in a snapshot has no value.
- The same file defines a described effect: a stat, a signed amount with its unit, its source, and an end by Core's tick where it has one. Nothing with an end exists yet. A ration only
  restores hunger. A later source has to publish its effects in the owner's snapshot and pass `readStatEffects`.
- A death in a hazard ends the run with the cause `hazard`, once, and leaves the belongings where it happened.
- No hazard acts on a character that is out of the world, and downtime of Core adds none.

The starting zone has no hazards. Players meet them where a Scout [lands elsewhere](#live-flight).

### Live flight

The seated owner of a Scout can fly it to orbit and back. Forecasts read the world at one tick and the committed ship, write nothing and hold nobody else up.
Wear that is not committed yet stays with the character and settles with its next durable outcome. `forecast-flight` returns the duration, the energy,
the energy to set aside and, for a landing, the touchdown speed, and changes nothing. `start-flight` repeats that
forecast and then sets aside its energy plus 25% in one durable outcome. It refuses anyone else, an exhausted
pilot, an open entry door, a stale ship revision, a ship in the wrong phase, too little energy outside the
emergency reserve, and a flight whose forecast does not end safely.

- `takeoff` climbs from the site into the default 100 km orbit. It counts as an orbit only when its lowest and
  highest points are within 5% of that height. The ship then coasts without cost.
- `landing` starts from that orbit. It turns the orbit over the site where the two planes cross, waits for the right
  place in it, brakes with Reverse and touches down.
- `meeting` starts from that orbit too. It flies to another ship and waits 50 m behind it.
- `docking` starts from that waiting place, and `undocking` returns to it.
- `steadying` stops the ship's own spin.

Core can also fly [free programs](../../../core/src/flight/free-flight.ts) under the
[approved values](../../specifications/navigation/flight-physics-and-power.md#free-flight-approved-2026-12-28): a turn to a direction, a burn
with Ahead or Reverse, a coast, a velocity in a frame, which also brakes and matches a target, and the capture back into the default orbit. They pass the same checks as a flight, use the same saved state, energy and wear, and run in the same tick. The ship's status is the kind of its program:
`orient`, `burn`, `coast`, `velocity` or `capture`.
A program that ends for any reason leaves the ship its motion and records why it ended. The remaining energy goes back.
`cancel-flight` ends one too.

A forecast of a free program flies the same model to its end and back to the default orbit, and changes nothing. It answers with the time, the energy, the
place of the ship along the program and for one lap after it, in the frame of the region and in seconds after its `tick`, or with the reason for a refusal. It
[looks for others in the way](../../../core/src/flight/traffic.ts) only among the contacts of the ship's own scanner, and names them only as such.

| Request of the seated owner | What it does |
| --- | --- |
| `forecast-free` | Forecasts a program from now, or with `when` after everything queued (`next`) or not before a tick. It first flies what is queued before it |
| `start-free` | Starts a program now. A waiting queue goes on after it |
| `queue-free` | Adds a program that starts by itself, `next` or not before a tick |
| `drop-queued`, `resume-queue` | Take one program or all of them out of the queue, or let a held queue go on |

`self.ship.autopilot` shows the running program, the queue, why it is held, and the last 8 outcomes with their energy. Every change of the queue names the `queueRevision` that the player saw.
The [queue](../../../core/src/online/autopilot.ts) is part of the ship in the checkpoint. The live tick finds a program that is due and settles its start like any other request, once and in one
durable outcome, whether its owner is there or not. It starts only while that character lives and owns the ship, and never while the entry door is open or something holds the hull. Takeoffs, landings, meetings and
dockings refuse to start while programs wait in the queue. Snapshots carry `epochS`, the universe clock at their tick, so that clients can place everything in time without their own clock.

A landing without a `site` returns to the site that the ship left. `site` is `home`, the ship's own place in the starting
zone, or the direction of any other place from the planet's centre. That ground has to meet the
[approved limits](../../specifications/navigation/flight-physics-and-power.md#approved-landing-on-other-sites-2026-12-24)
for slope, bumps and distance to other ships and wrecks, and nobody and nothing may be in the way. Core
[checks it](../../../core/src/online/landing-sites.ts) at the forecast and again at the start. An unsuitable site answers the
forecast with `site-refused` and its reason, and refuses the start. Nothing is spent. From the start on the site is reserved
and solid to people walking. Everyone aboard touches down with the ship.

The place in the starting zone always stays reserved for its ship. A chosen site is free again
when its landing is called off in orbit, and a site that the ship left when it lands somewhere else.

The `targetId` of a meeting is a contact of the ship's own [scanner](#live-scanner). Only a ship that circles the planet without a
program can be met, and only by one other ship at a time, because both would wait at the same place. Otherwise the forecast answers
`meeting-refused` with its reason. The other owner need not agree, because nobody comes closer than the waiting place. The ship waits
with the status `holding` until its pilot stops the program or the other ship starts one of its own or is gone. A ship that is still
on its way then returns to a round orbit with the status `settling`, also when its pilot calls the meeting off. The
[approved values](../../specifications/navigation/flight-physics-and-power.md#meeting-and-docking-in-orbit-approved-2026-12-25)
apply.

Every tick steers by where the other ship was before that tick, so the order of ships never matters. After a restart Core flies
both through the downtime together. A ship that an outcome left at an earlier tick catches up first, and the other coasts
until then.

Two Scouts [dock](../../../core/src/online/flights.ts) with their aft openings, which are their ports. `docking` needs the consent
of the other owner, who gives it with `allow-docking` and takes it back with `refuse-docking` from the pilot chair of their own ship.
The consent is part of the region's checkpointed state. `self.ship.docking` shows it, and a restart keeps it. Without it the forecast
answers `not-allowed`. The ship flies around the other one, turns its aft to it and closes in on side thrusters. The ports join
only within the approved distance, speed and angles, with both doors closed. A withdrawn consent or a cancelled program makes the ship back off to
its waiting place, and it does not join.

The [wreck in orbit](#live-wrecks) can be met and docked with like a Scout. Nobody owns it, so it always allows both, as long as it does not turn. Its opening has no door. To leave,
only the ship's own door has to be closed, and nobody may stand in the opening of the wreck. When the wreck ends, a ship docked with it is in orbit again.

A docked pair drifts as one body around its common centre of mass, without cost. Both snapshots carry the status `docked`
and the other ship in `dockedTo`. No other program can start. Either owner can start `undocking`
once both doors are closed. That ship backs straight out and waits, and the other one is in orbit again. It cannot be cancelled,
because it would then drift beside the other hull. Everyone stays in the ship they stand in.

With both doors open, people [walk across](../../../core/src/movement/step.ts) like through any other opening. Each door of a pair can be used from
its own ship, and from the other one through that ship's own open door. Being aboard grants nothing: only its owner flies a ship, and only those who could
use its machines and storage before can use them. Input that someone holds keeps the same direction across both ships. For that, a pair uses the axes of
the ship whose ID comes first.

The [hall of the station](../../../core/src/movement/hall.ts) and all Scouts docked there are one floor too. Someone in the hall is in the frame `station:<id>`, whose axes are those of its deck:
x to its right and z aft. A port is open while a ship is docked there and shut otherwise. The door of that ship is the only one, and it is used from the ship and
from the hall in front of it. The hall shelters like a ship, and whatever is dropped there stays on its deck. Whoever is in it when a ship leaves stays, and walks into any other ship there
with an open door. Without one, a character can only leave the world and drops everything. In the hall and aboard the ships there, held input and planned walks use the axes of the deck.

One [published station](../../../core/src/world/publications/starter-zone-s000007-station-v1.json) circles the planet at the height of the default orbit and turns
about the axis of its orbit. Its [motion](../../../core/src/world/station.ts) is a function of the universe clock, so it is exact after any downtime and needs no checkpoint.
Every scanner shows it as `station`, at any distance. It is the target of a meeting like a ship, and everybody may dock. A meeting takes a free port and names
it in `port`, and nobody else gets this port until the ship has left again. Without a free one the forecast answers `occupied`. Every
port has its own waiting place. Beside the station a ship's turning counts as motion: [side thrusters](../../../core/src/flight/spin.ts) turn the hull with real
torque and energy until the port, its speed and its turn match within the
[same limits](../../specifications/navigation/flight-physics-and-power.md#stations-and-docking-with-them-approved-2026-12-25). A docked ship then moves with its port exactly. `undocking` starts with the speed and
turn of the port. Once clear, the ship stops that turn.

A ship whose program ends without energy beside the station keeps the turn, and nothing slows it. Its snapshot shows the turn in `spin`. Until `steadying` or the [stabilizers](#live-stabilizers) of
another ship have stopped it, it starts no other program, and nobody can dock with it.

The [flight programs](../../../core/src/flight/scout-flight.ts) steer, also [beside another ship](../../../core/src/flight/meeting.ts), and the shared
[flight kernel](../../../core/src/flight/README.md) moves the ship with the planet's and star's gravity and the
published terrain. The [region owner](../../../core/src/online/flights.ts) runs both at the fixed tick with the
[approved values](../../specifications/navigation/flight-physics-and-power.md#approved-starter-scout-balance-2026-12-23).
Every tick of thrust is paid in whole ledger quanta from the energy set aside. The same energy [wears the thrusters](#live-ship-modules). When it cannot be paid the program
ends, the rest returns to the ship and the ship keeps its momentum. Ship mass is the dry mass plus everything
stored or lying aboard at the start of a program, without the people and what they carry.

People aboard keep walking and working, and the door stays shut. A flight does not depend on its pilot. It continues
after a disconnect, and after a restart Core flies the ship through the downtime. Snapshots show a ship in flight at
its position from the planet's centre, with its `flight` status, velocity and heading.

Not live yet: free manoeuvres, energy for turning away from the station, and collisions between ships other than at their ports. A ship that touches
the ground slowly away from its site would rest there with the status `down`. No live program leads there.

`cancel-flight` ends the running program and returns the energy that is left, in one durable outcome. The ship keeps
its momentum. It is accepted while a landing still waits in orbit, for a meeting or docking, and near the site where the ship would fall back
unharmed. Everywhere else it is refused, because the running program is itself the way to a safe orbit or landing.

A contact at 20 m/s or less on its site is a landing. A faster one anywhere destroys the ship, as
[approved on 2026-12-23](../../specifications/characters/loot-wreck-recovery-d2.md#d24--terminal-destruction-and-wreck-custody).
The [crash](../../../core/src/online/crashes.ts) settles before any other lifecycle outcome, in one transaction:

- Everyone aboard dies with the cause `crash`, also someone whose connection was lost. What they carried stays in the wreck.
- The pod is destroyed. A character asleep in it dies with the cause `destroyed`. An owner who is online elsewhere lives on without a pod.
- The ship's live progress is committed, and its custody becomes a wreck that keeps the cargo, fuel and machine contents.
- A restart cannot repeat or undo it. After a crash during downtime it settles at the first tick.

The Scout has no approved parts list, so its wreck is one salvageable part of 100 t without a yield, plus one part for its
[utility locker](#live-utility-locker). Everyone within the normal sight of 100 m sees it as an object with `wreck`, where the ship hit the ground. A starter site with a wreck on it is not given out.

### Live stabilizers

A stabilizer is gear that the bench makes. It only works on the hull of another ship. The [region owner](../../../core/src/online/stabilizing.ts) runs it with the
[approved values](../../specifications/navigation/flight-physics-and-power.md#stabilizers-approved-2026-12-25).

- `send-stabilizer` moves one unit from the storage of the pilot's own Scout to a free place on the ship that it waits beside. `take-stabilizer` brings it back. The owner of
  a hull can also take any unit off it. Each is one [durable outcome](../../../core/src/ship/stabilizer-custody.ts) for both ship records, so a unit is always in exactly one place.
- The other owner decides with `allow-stabilizers` and `refuse-stabilizers` from their pilot chair. Nobody can send or run a unit without that. Taking one back needs no consent.
- `stabilizers-stop`, `-match`, `-align` and `-maintain` start a program for all units that the pilot sent, and `stabilizers-idle` ends it. After `align` the ship is also stopped.
  Only one pilot at a time can turn a hull.
- On every tick the units get real energy from the Core of the ship that sent them. This energy sets their torque and their wear, and the hull turns by its own inertia. They never push it.
- A program ends when consent is withdrawn, when either ship leaves, or without energy, reach or a working unit. The hull keeps the turn that it has then.
- Units work only while Core runs. During downtime the hull turns freely, and the program goes on after it. While a durable outcome is being settled the units rest for some ticks,
  so that the outcome holds the exact energy, wear and turn.
- After a crash, energy, wear and turn go back to the same moment together: the newest checkpoint, or a later durable outcome of either ship, which
  holds both ships as long as units of one are on the other. Where each unit is comes from the ship records.
- A Scout with units on its hull can only undock or stop its own turn. Wrecks on the ground, landed and docked Scouts and the station refuse units.
- The [wreck in orbit](#live-wrecks) takes units from everyone without consent. Its canonical record holds them. Whoever waits beside it can take any unit off it, also one that someone else left.

`self.ship.stabilizers` shows the pilot the consent, the units in storage and on the own hull, and those on the ship beside.

### Live wrecks

People walk around and into a wreck like a landed Scout ([#1282](https://github.com/mr-exception/salimon/issues/1282)). Its walls and
furniture are where they were, and its aft opening is the only way in. The door is gone, so nobody can close it, and nothing solid is left of a utility locker. The
[walking rules](../../../core/src/online/walking.ts) treat it as one more hull. A person or thing inside has a `wreck-local` frame, which
snapshots and `walk-to` name `wreck:<wreck ID>`. A crash therefore keeps every container of the ship at its place in the wreck.

- Anyone may enter and take the [loot](#live-loot) there. It has to be in reach inside the same wreck, not through a wall.
- A wreck gives no shelter. The conditions at its place act on everyone in it.
- Its pod, machines and seat cannot be used, and gear cannot be changed in it.
- A wreck on the ground never moves, and its place comes from its record. A character's place inside is checkpointed like any other.
- A wreck on the closed slopes around the starting zone cannot be reached, because nobody can walk there.

One more wreck [circles the planet](../../../core/src/online/orbital-wrecks.ts) at a time ([#1340](https://github.com/mr-exception/salimon/issues/1340)), with the
[approved values](../../specifications/characters/loot-wreck-recovery-d2.md#abandoned-scout-in-orbit-approved-2026-12-26). It is an abandoned Scout.

- The region brings it in one durable outcome with its cargo, once in each period of 14 days and only while no other one is there. The number of the period decides its orbit, turn, cargo and
  identity, so a restart or a second owner cannot bring another one.
- It flies and turns by the same rules as a Scout without engines, also through downtime. The checkpoint of the region holds its motion, and its record holds what it is, what it holds and the units on its hull.
  A restart flies it through the downtime like a ship in orbit, which takes about 1 s for each day.
- Snapshots show it as an object with `wreck` and `flight`. The scanner shows it as a `wreck` with its velocity.
- A docked Scout is the only way in. While the wreck drifts alone, its opening leads nowhere, and whoever stayed inside remains there.
- Its lifetime waits while anyone in the world is within 100 m of it, or while a character is aboard, also a disconnected one. An unattended Scout does not keep it.

### Ground outside the starting zone

People walk on any ground around a landed Scout by the same [walking rules](../../../core/src/online/walking.ts). Only the slopes
between the starting zone and 600 m from its centre stay closed, from both sides. The [ground charts](../../../core/src/world/ground.ts) give
the flat axes for walking anywhere: the planet is divided into cells of 2 km, each with its own axes. The starting zone keeps
its published axes. Core and every client compute the same axes from a position alone, so snapshots keep sending positions from the
planet's centre. `walk-to` names the chart after the region, as in `planet:<region>:<chart>`. At the twelve lines where the axes turn
no Scout can land.

### Live scanner

The [scanner](../../../core/src/online/scanner.ts) of every Scout follows the
[approved values](../../specifications/universe/universe-scanner.md#approved-live-scanner-values-2026-12-24). It is one more load of the
[ship machines](#live-ship-machines), after all others, and never uses the emergency reserve. It runs all the time, whoever is aboard.

All scanners send their pulse at the same ticks, every 300 ticks. A pulse goes out only when its tick is paid in full. The region then keeps one list of all
ships and wrecks as they are at that tick, and for each ship the tick of its latest pulse. That answers for every scanner, because
the range holds everything that flies around the planet. A list is dropped three hours after its pulse, or when no ship refers to it any more.
Planets and stars that were ever in range stay with the ship. The checkpoint holds all of this. Downtime pays for no pulse, but counts for the three hours.

Only the owner in the pilot seat gets the result:

- `self.scanner` names the planets and stars that were found, and says whether the latest pulse had power. Their motion is published, so the client places them.
- Each ship or wreck in range is a `scanner-contact` entity, at the place where the latest pulse found it. Its revision is the tick of that
  pulse. Beyond 1,000 km it is only `unknown`. Otherwise it is a `ship` or a `wreck`, and a flying one has a velocity. The station and the
  [wreck in orbit](#live-wrecks) are known at any distance.
- The identity of a contact stays the same between pulses, also when the ship becomes a wreck. It is a keyed digest, so it does not match the
  ship that someone sees up close, or the contact of another scanner.
- One snapshot shows at most the 32 nearest contacts. That bounds the message and is no rule of the game.

#### Navigation chart

By the [chart rules](../../specifications/universe/universe-scanner.md#live-navigation-chart-1410) each paid pulse also keeps a
[sample](../../../core/src/exploration/chart.ts) of every planet and star in range, next to the known IDs in the checkpoint of the Scout. That is about 250 bytes for each
body and Scout, and no database work of its own. After a crash the samples go back to the last checkpoint, and the next paid pulse measures again.
A checkpoint from before has only IDs, which stay known without a time or place. A checkpoint with a history that no pulse can have made is refused like any other broken one.

Saved routes are the third part of the [field journal](#live-field-journals), so they are durable at once and belong to the character.
Everything here needs the own pilot seat, like the scanner:

- `self.scanner.chart` has one revision for `bodies`, which is the tick of the latest paid pulse, and one for `routes`.
- `read-chart` returns `bodies` or `routes` in pages of 32 from the published world, without a transaction. A body has `observed` with source, frame,
  world revision, place, velocity and both ticks, or null. Places are in metres from the centre of the planet, in its axes, like contacts.
- `record-route` names the frame that the player saw, two places and the revision of the route list. `originId` null means the Scout itself.
  Core copies the samples from its own state at that tick and answers `route-recorded` with the route. The same operation ID returns the same route.
  It changes no ship, program or revision of a ship. The 128th route is the last one, because routes cannot be deleted yet.

### Live gathering

Every published outcrop is a shared visible object with one balance of whole items. A
standing character with the tool in hand gathers within the
[shared reach](../../../core/src/crafting/resourceGathering.ts), 2.3 m for mineral and
1.9 m for biomass, at the rested pace of the R1 playtest catalog. The
[gathering step](../../../core/src/online/gathering.ts) adds work at the fixed tick.
Walking, leaving reach, stowing the tool or losing the connection stops it, and so does a tool
that leaves the load (`no-tool`). Partial work
belongs to one character at one outcrop, grants no item and is checkpointed with
physical state, so a crash can lose the newest few seconds of it.

A finished item settles like a lifecycle request, in the owner's fenced transaction. It
debits the outcrop, credits the character and stores the recovery record together,
conditional on both observed balances. The live balances change only after that commit,
so snapshots never show an unconfirmed item. An empty outcrop, or a load without room
for the next whole item, stops the work, and `self.gathering.stopped` says why. A spent
outcrop stays visible with nothing remaining. `self.cargo` shows the character's own
committed load.

Recovery compares every outcrop balance with its depletion record and refuses to start
on a difference. Every published outcrop lies in the starting zone, which has no
[hazards](#live-hazards), so gathering has no hazard check. Hunger and tiredness slow gathering,
and `exhausted` stops it.

The tool is an ordinary carried item under [approved rules](../../specifications/inventory/unified-item-inventory.md#gathering-tool-as-an-item).
The region checks the load at every step, and the gather transaction checks it again. The transaction that
lets a character enter also gives it its first tool and sets `carried.toolIssued` in the same write. The mark stays
when the tool is gone, so a retry, a reconnect or a restart gives no second one. Characters stored before the
mark existed get theirs the same way. Without room the mark stays unset, and the next entry tries again.

`upgrade-tool` teaches the character once, for 2 carried mineral, to work faster with any gathering tool, at the
Gear Bench of a ship it may use. The [playtest recipe](../../../core/src/crafting/gear-recipes.ts)
raises the pace from 16 to 24 work units per tick. The upgrade stays with the character, also
after unsafe logout, and a new character starts without it. `self.toolUpgrades` lists it.

### Live item transfers

`move-items` stores or takes whole items between the character's own load and a ship
container. The character must stand within the published 1.9 m of the Scout's storage and
hold a [grant](../../../core/src/ship/item-custody.ts) for the container. Today only the
owner holds one. `self.storage` lists the committed contents of the containers that the
character can use from where it stands.

Each request names the item, a count and the two revisions the player saw. It settles all
or nothing in the owner's fenced transaction, together with its receipt and recovery
record. A change to either side since then, too few items or too little room refuses it.
A retry with the same operation ID reports the first outcome, also from a new connection
and after a crash. A refused request keeps its refusal, so a corrected one needs a new ID.

The [crash test](../../../core/test/online/cargo-crash.test.cjs) kills the compiled Core
while one player transfers and another gathers, and checks every balance after each
restart. A killed Core can leave a MongoDB transaction open. Its replacement can then wait
for the server's transaction lifetime, a minute by default, before it can start.

### Live loot

Everything that a character loses at once lies in one public container, where the character stood or in the
pod that it slept in. That covers unsafe logout, a lost connection, death and Stasis Transfer. Players also [drop things on purpose](#dropping-on-purpose). The
[live loot](../../../core/src/online/loot.ts) comes from the canonical loot records, so a restart
reads them again and refuses to start on a difference. Loot aboard a ship moves with it, and stays in the [wreck](#live-wrecks) after a crash.

A container is a visible object with `loot`. `self.loot` lists what is in the containers that a
standing character can reach. Reach is 1.9 m, like the fixtures of a Scout, on the same ground, aboard
the same ship or in the same wreck. A closed door therefore protects loot in a ship. It does not matter who dropped it.

`take-loot` moves whole items into the character's own load, and `take-loot-gear` one suit with its modules
or one loose module. Each names the two revisions the player saw. It settles like an item transfer through
the [D2.1 recovery service](../../../core/src/loot/physical-recovery.ts), all or nothing with its receipt. Of two
players who want the same thing, one gets it. What does not fit is refused, and so is a module without the
suit it is installed in. An empty container disappears. Exhausted characters cannot take anything.

Each entry of `self.loot` also has its `grade` and `expiresAtTick`, and `self.wreck` has them for the wreck that the character is in. What lies in a
wreck shares the values of the wreck. They come from the [lifetimes](../../../core/src/online/lifetimes.ts) that decide about removal, so players see what
Core acts on. A null tick means that it never disappears, and a null grade that something in it has no known value. After the tick it still stays while
anyone is within 100 m. A container out of reach, a wreck seen from outside and a scanner contact show neither.

One snapshot shows at most the 64 nearest containers, and the contents of those in reach. That bounds the message and is no
rule of the game.

#### Dropping on purpose

By [D1.7](../../specifications/characters/character-lifecycle-d1.md#d17--primary-items) players may drop every physical item.
`drop-items` puts whole carried items down, and `drop-gear` one loose suit with its modules, one loose module or one
stabilizer. Each names the load that the player saw. The character must stand and be fit to work, on the ground, aboard a ship, in a
wreck or in the hall of the station. Worn and installed gear is taken off first.

Every drop makes [one new container](../../../core/src/loot/deliberate-drop.ts) at the character's own position. One transaction takes the
things out of the load and creates it, with one receipt. From then on it is loot like any other: anyone may take it, and its
grade gives it a lifetime that counts from the drop.

Loot and wrecks have a lifetime by their [grade](../../specifications/characters/loot-wreck-recovery-d2.md#live-grades-approved-2026-12-25).
Once a second the [region](../../../core/src/online/lifetimes.ts) looks for one that is over with nobody in the world within 100 m. It
ends in the same queue as every other lifecycle outcome, by the [maintenance service](../../../core/src/loot/retention.ts), so it never
races someone who takes something. The record keeps what was there. A wreck ends with everything in it, and a character
whose connection an earlier owner lost there stands on the ground afterwards. Lifetimes count universe time, so they go on
while Core is down.

A new Scout can be placed over loot on a free
site. The loot is kept, but nobody can reach the part of the ground under a hull.

#### Trading

[`trades.ts`](../../../core/src/online/trades.ts) holds the steps of a [direct trade](../../specifications/multiplayer/multiplayer-and-npc-interaction.md#direct-trading-approved-2026-12-27)
as plain functions of the world: `decide` answers one request, and `keepTrades` ends trades whose characters are apart and takes back
confirmations after a load changed. A trade has a revision that grows with every change of its terms, and each confirmation names the one that its
player saw. Open trades reserve nothing, so they live only in the running region and are not in checkpoints.

The second confirmation settles the [exchange of both loads](backend-persistence-recovery.md) in one transaction with the revisions of both loads.
A repeated operation returns the first receipt.

| Request | Answer |
| --- | --- |
| `invite-trade` with a `characterId` | `trade-changed` with the `tradeId`. The trade waits for the invited character |
| `accept-trade`, `cancel-trade` with the `tradeId` | `trade-changed`, or `trade-ended`. Rejecting an invitation is a cancellation |
| `offer-trade` with the `tradeRevision`, `items` and `gear` | Replaces the character's own offer and takes back both confirmations |
| `confirm-trade` with the `tradeRevision` | `trade-changed` for the first confirmation, and `traded` with the new `carriedRevision` for the second |

Each request is a durable lifecycle request and settles in the world's order. The second confirmation checks both live sessions and
presences in its transaction. `self.partners` names the characters in reach, `self.trade` shows both offers to the two characters of a trade,
and `self.tradeEnd` how their last one ended: `completed` or `ended`. Snapshots of everyone else contain none of it. The
[live trade tests](../../../core/test/online/trading.test.cjs) cover a third player, a lost connection, a restart and kills of Core around the last confirmation.

### Live field journals

Every living character has one private journal ([#1299](https://github.com/mr-exception/salimon/issues/1299)). The
[journal record](../../../core/src/exploration/journal-custody.ts) is keyed by run and names its account and
publication. It holds up to 256 marks and the last 128 surface regions that the character went to, each with its own
revision, and up to 128 [routes](#navigation-chart). Records from before routes have none. The [shared rules](../../implementation/browser-planet-surface.md#shared-exploration-rules) decide what may be written.

Core records a visit when a character stands outdoors in another region than its latest visit names. That is one
settled outcome like any other lifecycle outcome, and it waits behind all of them. Steps within a region write nothing.
Seeing a region, being aboard a ship, reconnecting and a restart are no visits.

The record is the only durable copy. The region owner reads it when the character enters and drops its copy when the character
leaves or Core stops, so checkpoints do not contain it. A journal survives sleep, a lost connection and Stasis Transfer.
After death nobody can read or change it, and the next character starts with an empty one. Only the owning run and account
can use it. A full list of marks refuses a new one and still updates a known one.

`record-mark` writes down the spot on which the character stands, or a published feature within 12 m of it. `read-notebook`
returns part of one section from the published world, without a transaction. A full notebook would not fit into one message, so it
comes in pages of 32 entries.

### Live field markers

A field marker is a crafted kit that someone put in the ground ([#1300](https://github.com/mr-exception/salimon/issues/1300)).
The [marker record](../../../core/src/exploration/marker-custody.ts) keeps the place, the publication, the character that
deployed it, its name and the kit itself. One transaction takes one kit out of the load and creates the marker, so the kit's
1 kg is never in both and never lost.

- A spot carries one marker, whoever deployed it. A character deploys at most 256.
- Only the character that deployed a marker may rename it, against the revision it saw. The place never changes.
- A marker stays for good, also after its character dies. It is no loot, and nobody can take it out or get it from someone else.

Like loot, the records are canonical. A restart reads them again and refuses to start on a difference.

`deploy-marker` names the carried load and the spot that the player reviewed. It needs a character that is awake and stands
outdoors, and any step since the review refuses it. `rename-marker` works from anywhere in the world.

Everyone within the normal sight of 100 m sees a marker as an object with `marker`, without its name or owner. One snapshot
shows at most the 64 nearest. That bounds the message and is no rule of the game. `follow-marker` adds the distance and direction to one of the character's own
markers to its snapshots. It shows `unavailable` from aboard a ship or beyond 384 m, and it ends with the connection.

### Live gear

`self.cargo.gear` and each entry of `self.storage` list suits, modules and [stabilizers](#live-stabilizers) with their identity,
exact durability and place. Loose gear shares the slots and capacity of its container, a suit
always brings its own modules, and worn gear uses no carry capacity. Every change settles like
an item transfer, against the revisions the player saw.

- `place-gear` wears, installs or takes off one piece, and `switch-suit` exchanges the worn suit
  for a carried one. Both need a character standing inside a Scout. An occupied place or a full
  load refuses them. Nothing is swapped or dropped silently.
- `move-gear` stores or takes one loose piece at the ship's storage.
- `repair-suit` puts a loose suit with its modules, or a stabilizer, into the Gear Bench and restores exactly the
  requested durability. It uses 1 mineral for up to 1,000 HP, sourced like a crafting recipe, and
  its result is collected with `claim-output`.

[Live hazards](#live-hazards) wear the modules of the worn suit. Nothing damages suits yet.
Ship modules are described under [live ship modules](#live-ship-modules).

### Live ship machines

The region owner runs the Energy Core, Fabricator and Gear Bench of every ship at the fixed tick, with the
[shared machine rules](../../../core/src/ship/machines.ts) and the
[approved Core and fuel values](../../specifications/navigation/flight-physics-and-power.md#approved-starter-scout-balance-2026-12-23).
The cockpit and artificial gravity draw 5 kW together all the time, before any other load.
The [scanner](#live-scanner) draws 300 W and 1 kJ for each pulse, after them.
They and the machines never use the 3 GJ emergency reserve. Loads draw from stored charge first. Loaded fuel then converts into the free capacity and pauses while the Core is full.
Machines keep running while their players are away. Each tick changes memory only, so an
idle or working ship writes nothing to the database.

`load-fuel` and `take-fuel` move one whole item between the character's own load and one of
the five Core positions. The character must stand within the published 1.9 m of the Core and
hold a grant for the ship. Only waiting fuel can be taken. `self.ship` shows the charge and
Core positions of the ship that a permitted character is aboard.

`start-job` begins a Fabricator or bench recipe, and `claim-output` collects the result of one
job by its number. Each needs the character within 1.9 m of that machine. A job takes its whole
recipe from the character's own load first and then from the ship storage that character may
use. The Fabricator draws before the bench. A machine without enough energy for its tick pauses
and keeps its work. Finished output stays in the machine, for anyone with a grant, until one
claim settles. `self.ship` also lists the usable storage totals and each machine's job and output.

A request names the load and ship revisions the player saw. It settles like an item
transfer, all or nothing with its receipt, and commits the fuel, energy and all machine
progress up to its tick in the [ship record](../../../core/src/ship/machine-custody.ts).
Machines keep running while a request settles, so the owner replays the ticks in between on
top of the outcome. Conversion and machine work alone never make a player's request stale.

The ship record holds the machines at their last commit. Newer progress lives in the
five-second [physical checkpoint](backend-persistence-recovery.md#machine-progress).
Anything outside the region owner that needs current charge, fuel or jobs, such as terminal
ship damage, must commit the
live machines first. Wreck conversion already keeps bench output and a suit under repair.

### Live ship modules

Every ship carries the condition and levels of its Core, thrusters and storage with its machines, so they share
one record, checkpoint and replay. The [catalog](../../../core/src/ship/scout-modules.ts) holds the
[approved values](../../specifications/spaceships/module-progression-and-expeditions.md#approved-scout-module-balance-2026-12-23).
The Core wears by exactly the energy that it converts. A worn-out Core converts nothing more. The ship keeps its
charge and its fuel. The thrusters wear by exactly the energy that pays for thrust, as `forecast-flight` shows in
`thrusterWear`. A flight is refused when they could not last for its energy plus 25%. Thrusters that wear out in
flight end the program like missing energy does. `self.ship.modules` shows the whole points that are left in the Core and the thrusters.

`repair-module` restores the Core or the thrusters at once with whole minerals from the character's own load. Each
mineral restores up to 100 points. A request with more minerals than the damage needs is refused. The character
needs a grant for the ship and must stand within 1.9 m of the Core. The thrusters are serviced from the cockpit
instead. A flight program keeps the thrusters busy, but an unpowered orbit does not. A working Core only pauses
while it is repaired. The material is used up, and the ship's dry mass stays the same. The request settles like
every other machine request, with its receipt and the live progress it builds on.

`upgrade-module` buys the next level of one property with materials from the character's own load, from the same
places as a repair. The request names the level, so an old request never buys a second one. A Core has its level at
once. Thrusters and storage are out of use until the ship has paid 5 kW for the approved time, after every other
load. The work runs with the machines, so it continues while everyone is away and pauses without energy. Storage
being upgraded refuses transfers and is no source for crafting, and the storage totals leave it out. The ship record gets the larger capacity
with the payment, because nothing can use it before the work ends. Thrusters can only be upgraded while the ship
stands on its site, and no flight starts during the work. `self.ship.modules` shows levels and progress.

### Live utility locker

Players can build one [utility locker](../../../core/src/ship/utility-locker.ts) in each Scout, at its fixed mount in the
cabin, by the [locker build contract](../../specifications/spaceships/scout-and-modular-construction.md#online-utility-locker).
`plan-locker` marks the mount, `supply-locker` moves whole items from the character's own load into the plan, and
`cancel-locker` gives all of them back while the plan is not complete. Each needs a grant for the ship and the
character within 1.8 m of the mount, and settles like a machine request.

With the last item the assembly starts. It runs with the machines, also while everyone is away, without power. Its last
tick waits while anyone stands on the mount. Then the locker blocks walking, and everyone who may use the ship's storage
gets a grant for it. `move-items` and `move-gear` name it as another container, and crafting takes from it too. Everyone
aboard or nearby sees the plan and the locker. Only `self.ship.locker` shows the materials and progress.

Supplied materials and stored items count as ship mass. In a [crash](#live-flight) a started or finished locker becomes part of
the wreck and what it holds stays in it. The materials of an incomplete plan stay in the wreck as loose stock.

#### Live Stasis Pod

The [live pod](../../../core/src/ship/live-pod.ts) runs with the machines of its ship. It draws its 2 W and wears by
one tick only while someone is inside, asleep offline or online. Ship systems and the pod draw first, and only the
pod may use the emergency reserve. Time while Core is down costs no power and no wear. Lifecycle rules read the
condition of this tick, and every committed machine request writes it to the pod record.

When a pod loses its power or its last condition with an offline character inside, that character dies at that
tick, like every other [pod loss](../../specifications/characters/character-lifecycle-d1.md#internal-pod-assignment-and-loss-implementation).
The outcome settles before anything else, and power that returns meanwhile does not undo it. Someone online inside
stays alive, but the pod is not a safe place to leave from until it works again.

`repair-module` and `upgrade-module` also accept the pod, from within its 1.9 m and only while it is empty. One
mineral restores six days. Unlike other modules, a pod stays usable during an upgrade. The work waits
while someone is inside. Otherwise a lost connection during the work would leave its character without a
working pod, which is permanent death.

#### Claiming another pod

A character can take over any operational, empty pod within its 1.9 m by entering it, as
[D1.2](../../specifications/characters/character-lifecycle-d1.md#d12--assignment-and-safe-logout) approves. Physical access is
the only condition. The claim releases the character's previous pod. It changes neither who owns the Scout nor who may use it, and
logging out in the new pod stays a separate request.

- If the pod belongs to nobody, or to a character that is in the world somewhere else, `enter-pod` claims it at once. That
  character lives on without a pod.
- If a character sleeps in it offline, `enter-pod` changes nothing and returns `confirm-claim` with a `confirmationId`. Only
  `confirm-claim` with that ID then claims the pod. In the same transaction the sleeper dies with the cause `reassigned`, and what
  it carried becomes loot at the pod. `cancel-claim` withdraws the warning, a newer one replaces it, and it is void as soon as
  either character or pod changed, for example because the sleeper is back.

`self.podId` names the character's own pod in every snapshot, so whoever loses it sees that at once. `self.pod` describes the pod
that the character stands next to: `own`, `foreign`, `occupied` or `broken`, and with `assigned` whether anyone has it. It does not say whose it is.

`unassign-pod` ends the assignment of a pod within the same 1.9 m without taking the pod, also of the character's own one, a broken one or
one that is in use. Physical access is the only condition here too. Nobody has the pod afterwards, and it stays as it was. A character that
is in the world lives on without a pod. If one sleeps in it, the answer is `confirm-unassign`. Only `confirm-unassign` with that
`confirmationId` ends the assignment and the sleeper, with the cause `unassigned` and its load as loot at the pod. `cancel-unassign`
withdraws the warning. A warning about a claim never confirms this, nor the other way around. Dismantling a pod stays with D3.

The owner of a Scout can also assign its pod to someone else with `submit-transfer`, standing next to it, while the pod works and nobody is inside. It
does not have to be the owner's own pod: it can be unassigned or belong to another character. If that one sleeps in it, the
answer names the death that the owner has to confirm with `confirm-transfer-death`, and nothing changes before the traveler moves. The
[claim tests](../../../core/test/online/pod-claims.test.cjs) cover both cases, the stale warnings and a kill of Core right after a claim.

The [machine crash test](../../../core/test/online/machine-crash.test.cjs) kills the compiled
Core around fuel, start, claim, module repair and module upgrade requests, sleep and a failing pod, and during paid work. It checks energy, materials and
single outcomes after each restart. The older internal ship command boundary and Fabricator settlement open
their own transactions and are not used by the live region.

### Command and snapshot contract (illustrative)

```ts
type CommandEnvelope<T> = {
  protocolVersion: number;
  sessionId: string;
  inputSequence: number;           // Per active session; monotone
  clientTick: number;               // Advisory, never authority
  command: T;
};

type SnapshotEnvelope<T> = {
  protocolVersion: number;
  regionId: string;
  serverTick: number;
  stateRevision: string;            // Lossless representation
  lastProcessedInputSequence: number;
  state: T;                          // Interest-filtered authoritative state
};
```

These are proposals, not shipped API signatures. The [client migration contract](client-migration-contract.md#messages) describes the shipped messages. Validate at the server edge; clients cannot set mass, health, inventory totals, source remaining item counts, ship owner, other player locations, or terminal state. Command IDs for once-only operations are **distinct** from volatile movement input sequence numbers.

### Client prediction and reconciliation

- Local player movement can predict against shared movement/collision contracts for responsiveness; prediction cannot mint items, complete mining, lock a cockpit, kill a ship or finalize combat.
- Retain a bounded local input buffer. When a snapshot arrives, reset predicted state to the authoritative state at its acknowledged sequence and replay only later pending inputs. Smooth presentation errors without hiding persistent mismatches or bypassing collision.
- Remote entities interpolate from interest-filtered server snapshots and never use remote client claims.
- Discard/reinitialize the prediction buffer across reconnect, epoch/catalog mismatch, incompatible snapshot versions, and authoritative frame changes.
- 2D world coordinates and body/ship-local anchors retain split large-integer cells and local offsets. Wire codecs must preserve full precision (for example decimal strings for large integer cells), never flatten galactic positions into JS `Number`.
- A cockpit user still exists as a seated player in the 2D world. Cockpit-only panoramic observation is local presentation; spectators receive seated state, not a 3D camera stream.

## 4. Interest management and single-universe ownership

The future [shared universe catalog and starter pool](../../specifications/universe/universe-catalog-and-starter-pool.md) extends the current bundled registry with background source ingestion, immutable virtual definitions, indexed time-dependent astronomical resolution and prequalified starter allocations. It is not a second universe or second simulation owner. Do not query scientific providers on the tick or account path, and do not activate all preprepared objects/regions at full fidelity.

An observer subscribes to authorized nearby physical entities in the same canonical world. Space proximity, planet surface cells, and ship-local interior occupancy can determine simulation/interest regions, but exact partition sizing is unselected. Future radar contacts must remain filtered by the approved scanner and player-known discovery rules; "loaded by server" does not mean "visible to client".

Inactive regions are eligible for event-driven or analytic advancement only when it preserves the required motion, power, collision and causal outcomes. Do not skip destructive ship encounters because both pilots are offline. When a region becomes active, reconstruct its state at the common universe epoch and validate any scheduled/possible contacts before publishing it. If available ephemeris/collider information is insufficient, block affected activation rather than fabricate safety. No user-controlled time acceleration.

Later multiple workers need region owner handoff, lease fencing, cross-region event ordering and atomic publication. Running `node core` in two live replicas before those mechanisms exist would create conflicting authorities.

## 5. Presence, cockpit, Stasis Pod and offline behavior

Follow [Stasis Pod, logout, transfer and permadeath](../../specifications/characters/stasis-pod-and-transfer.md) as the **new future reconnect authority**, alongside [cockpit-navigation-and-reconnect](../../specifications/navigation/cockpit-navigation-and-reconnect.md) for chair and 2D/3D interaction:

- Every character/run permanently owns **one distinct ship**, with an assigned starter pod on the Scout. A fresh run starts **outside** its landed Scout. Moving pod binding never reassigns ship ownership or grants a guest pilot rights. Ships of deceased characters remain in the world, intact if not physically destroyed.
- Disconnect removes avatar/collider, cancels interactions/held inputs and releases chair/pilot controls; it does not stop committed jobs or ship motion. A **confirmed assigned-pod interaction** is the only safe logout and preserves all carried inventory/equipment/suit.
- An unsafe logout elsewhere **drops all carried inventory, equipment and equipped suit into one recoverable loot cache at the departure frame** including unique and mission-critical items, then reconnect is to **the bound pod**, not the old planet-fixed/ship-local position.
- One **single-use, one-hour code** entered in an available friend's pod creates an online approval request; on approval, an idempotent durable transfer drops all carried items and gear/suit as loot, rebinds pod, relocates with a loading screen and preserves original ship ownership.
- Offline loss of assigned pod through ship destruction or deliberate modular dismantling causes **permanent run death**; next login starts a **new** run. There is **no rescue-only state/deadline or post-death pod reassignment**. Online loss leaves the character alive in that session but requires a new assignment before the next login.
- Keep actual frame-relative world positions for physical movement, boarding, causal transactions and loot/wreck reconstruction. These are **not the normal login spawn anchor** once Stasis Pods govern reconnect.
- **Remaining TBD:** precise code rate limits, per-part salvage yields and Core-root decommission. Lifecycle rules are approved in [D1](../../specifications/characters/character-lifecycle-d1.md).

## 6. Development milestones and validation

| Phase | Delivery | Required evidence |
| --- | --- | --- |
| 1. Bootstrap | `core/` NestJS, MongoDB replica-set development config, WS/REST auth skeleton, health/readiness, ownership fence | Build, config/health, one-instance ownership, startup with unavailable DB |
| 2. Movement | Pure 2D movement and collision contracts, server 60 Hz scheduler, typed inputs, prediction/reconciliation, two clients | Deterministic tick/reference tests, malformed commands, latency/jitter/reorder, actual browser E2E |
| 3. Shared mining | Source/ledger conservation, atomic whole-item transfers, trusted catalog mass and stack validation, checked revisions, durable operations | Two-player depletion race, retries, full capacity, crash at each commit boundary |
| 4. Ship, pod and reconnect | Owner-only chair, modular pod placement, safe/unsafe logout, single-use approved transfer, per-run ownership and pod-loss death | Two players aboard, cargo-safe logout vs dropped suit/gear, 1h code races, online/offline pod loss, fresh run, 2D destination spawn |
| 5. Scaling readiness (later) | Region isolation/metrics, idle catch-up qualification, fenced ownership handoff | Transfer, crash/recovery and simultaneous-region acceptance; no unverified seamless scale claim |

Production browser Playwright and Node/TypeScript tests are the active gates; retired native Rust or M1-specific tests do not certify or automatically block this planned backend.

## 7. Deferred decisions (do not implement by assumption)

- Final authentication provider, account/character session limits, token lifetime/refresh/revocation and abuse prevention.
- Exact physics numeric representation/authoritative implementation across TypeScript, long-distance integration and deterministic replay fidelity.
- Tick backlog, network rate limits, interest radius beyond the starter zone, latency budgets and server capacity targets.
- Region borders, safe ownership handoff, horizontal scaling, service placement, and multiplayer combat rewind/lag compensation.
- Precise blocked-anchor fallback; disconnect grace follows D1.
- Core/Fabricator balance, full catalog/planet generation deployment, combat/economy/NPC and broader content delivery.
- Verified checkpoint target is **every 5 seconds**; global gameplay suspension is required at **30 seconds** since the latest verified checkpoint for the initial single-owner deployment. Account operations remain independent if their dependencies are healthy; resume only through validated recovery and elapsed-time reconciliation. Future regional suspension and implementation-specific retry/monitoring budgets remain TBD.

See [backend persistence and recovery](backend-persistence-recovery.md) for the fixed durability guarantees and open implementation knobs.
