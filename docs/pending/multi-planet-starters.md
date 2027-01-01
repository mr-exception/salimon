---
title: "Several starting planets in one Core"
domain: "pending"
status: proposal
---

# Several starting planets in one Core

A proposal for [#1530](https://github.com/mr-exception/salimon/issues/1530), written on 2027-01-01. Nothing here is approved unless it links to an owning contract. The values marked **open** need the owner. Once they are decided, they move to the owning contracts and leave this file.

**Goal:** new runs begin on several qualified planets. One Core process, one MongoDB and one universe clock stay. Jump Drive, flight between planets, several workers and reuse of sites stay out of this milestone.

## Approved rules that it keeps

- Start planets lie 40–75 light-years from Earth, and the server picks one at random: [canonical planets](../specifications/universe/canonical-planet-generation.md#approved-starting-zone-placement-2026-12-21).
- A used site is never used again ([#1250](https://github.com/mr-exception/salimon/issues/1250)).
- A Stasis Transfer works at any distance: [D1.4](../specifications/characters/character-lifecycle-d1.md). It must work between planets before players are let into a second one.
- One fenced owner, a checkpoint every 5 s and a stop after 30 s without one: [persistence](../architecture/backend/backend-persistence-recovery.md).
- The [approved Scout values](../specifications/navigation/flight-physics-and-power.md#approved-starter-scout-balance-2026-12-23). They are not tuned to make a planet fit.

## Measured today

Measured on 2027-01-01 with a built Core and a disposable MongoDB replica set on one machine with four cores. The test clients ran in the same process, so the CPU share includes them. This is a laboratory result and does not qualify a production server.

| One region | CPU of one core | Memory | Slowest checkpoint | Largest checkpoint chunk |
| --- | --- | --- | --- | --- |
| No players | 11% | 153 MB | 24 ms | 2 KB |
| 8 players | 36% | 232 MB | 28 ms | 12 KB |
| 16 players | 51% | 367 MB | 30 ms | 23 KB |

| Idle regions in one process | CPU of one core | Memory | Slowest checkpoint |
| --- | --- | --- | --- |
| 1 | 12% | 152 MB | 25–32 ms |
| 2 | 18% | 159 MB | 25–32 ms |
| 4 | 26% | 165 MB | 25–32 ms |
| 8 | 38% | 183 MB | 25–32 ms |

- Every run kept 60 ticks per second without lag.
- The regions of the second table each had their own database and owner, because Core cannot run them together yet. [#1532](https://github.com/mr-exception/salimon/issues/1532) measures the real composition.
- Opening one planet's publications takes 1.3 ms and 51 KB of memory.
- A region reconciled in 49–56 ms after 60 s offline and in 62–69 ms after 600 s. The [hosting guide](../architecture/backend/private-launch-hosting.md) gives about one second per day offline. Regions recover one after another, so this time grows with their number. After the longest allowed stop of three days that is about 12 s for four regions and 24 s for eight. Both figures are calculated, not measured. `clockGapMs` is 20 s, so eight regions would also need a higher value.
- 16 sites are published. The Backoffice shows how many are left.

## Candidate planets

These come from the [canonical cohort](../specifications/universe/canonical-planet-generation.md) with recipe digest `294c3687…`. The list holds every solid planet of it between 40 and 75 light-years.

| Planet | Distance (ly) | Radius (km) | Gravity (m/s²) | Modelled mean (K) | Scout round trips in the balance study |
| --- | --- | --- | --- | --- | --- |
| s000007.p00, in use | 41.4 | 2,741 | 4.53 | 164 | safe |
| s000006.p01 | 40.9 | 3,846 | 4.27 | 33 | safe |
| s000006.p00 | 40.9 | 4,280 | 4.48 | 79 | safe |
| s000007.p01 | 41.4 | 4,332 | 6.06 | 69 | safe |
| s000002.p01 | 40.4 | 6,300 | 7.37 | 31 | safe |
| s000002.p00 | 40.4 | 5,202 | 9.68 | 76 | safe |
| s000003.p01 | 41.2 | 5,167 | 9.72 | 157 | safe |
| s000003.p00 | 41.2 | 7,059 | 11.14 | 386 | safe |
| s000007.p02 | 41.4 | 2,522 | 4.34 | 28 | not studied |
| s000007.p03 | 41.4 | 7,608 | 7.69 | 11 | not studied |

"Safe" means takeoff, orbit and landing of a 100 t Scout with its approved engines, also in all nine runs with 5% errors. The modelled mean knows no atmosphere. The start area of today's planet has authored mild conditions although its modelled mean is 164 K, so a new planet needs authored conditions too.

## Decisions for the owner

The owner chose on 2027-01-01: [four planets, 64 starts and today's conditions](../specifications/universe/canonical-planet-generation.md#approved-starting-planets-2027-01-01). Sites are still never reused. Eight planets would have given 128 starts with gravity up to 11.14 m/s².

| Decision | Proposal | Why |
| --- | --- | --- |
| **Open:** stations | None on the new planets at first | A station is not needed to start a run, and it can be added later as a document of its own |
| **Open:** limits | `regions` is the number of published planets. Visibility, players and ticks stay as they are | [Measured](../architecture/backend/client-migration-contract.md#measured-limits) in [#1536](https://github.com/mr-exception/salimon/issues/1536): 32 players on four planets keep the full speed on 78% of one processor core. A long stop with many ships in orbit needs [a second start](../architecture/backend/private-launch-hosting.md#open-more-planets) |
| **Open:** when to open | Closed until the owner follows the [steps](../architecture/backend/private-launch-hosting.md#open-more-planets) | Opening cannot be undone without the loss of all play since the backup |

## Publications

1. **One bundle per planet.** It names the body, its star and its region, and holds the world, its motion, its environment and optionally a station, each with revision and SHA-256 digest. A published file never changes. A change is a new file.
2. **One registry.** It lists the bundles in order and has a revision of its own. Core refuses to start if a file is missing, changed, listed twice, or names another body, star, region or world than its bundle.
3. **IDs.** Bodies keep their canonical ID. A region belongs to exactly one body, and today's region keeps its ID. Sites and outcrops belong to their planet, so their keys include it. Reservations from before that keep their old key and still count.
4. **Seeds.** They are 64-bit numbers, and `JSON.parse` rounds them. Each is read from the verified text. Every purpose has a seed of its own, taken from the recipe of the planet: terrain and resources never share one.
5. **Loading.** Core opens all registered planets when it starts, at most `regions` of them. Opening one is cheap, and a region has to run even without players, because pods use power and ships move. Loading on demand needs proven catch-up first and is not part of this milestone.

A planet may be published for new runs only if all of this is tested:

- Its distance lies between 40 and 75 light-years.
- Hulls, people and pods have clear places at every site, and no site overlaps another.
- Every site reaches its own mineral and biomass within the approved walk, past all other hulls.
- The start equipment survives there.
- A Scout with the approved values takes off, orbits, lands on the authored ground and keeps the approved reserves, also with errors.

There is no fallback planet. Publishing a planet does not open it for players.

## Running several regions

- **Clock.** All regions count the same ticks from the same TT epoch.
- **Owner.** The one owner record and its fence cover all regions. Its timeline names the registry and the epoch. Each region keeps its own checkpoints, operation sequence and receipts, and each checkpoint names the world of its own planet.
- **Failure.** If one region cannot recover or stops, the whole owner stops, as today. Half a universe would break transfers.
- **Routing.** The server finds the region of a connection from the living run and its presence. A client never names it. An operation that names something of another region is refused like something unknown. One operation window serves all regions, and a repeated operation goes to the region that decided it.
- **What players see.** A player gets only the bodies, people and things of the own region, by today's rules for sight and scanner. Names and numbers of other planets, the distance to Earth and the number of planets are not sent. Staff see them in the Backoffice.
- **Measured (#1532).** The settings of the tests, one machine with four cores, 10 s, everybody asks for something five times a second. Both kept 60 ticks a second without a backlog.

| Regions | Players | One CPU core | Memory | Longest checkpoint write | Answer, median and 95% |
| --- | --- | --- | --- | --- | --- |
| 1 | 16 | 43% | 204 MB | 25 ms | 134 ms, 212 ms |
| 4 | 16 | 57% | 222 MB | 86 ms | 70 ms, 121 ms |

## New runs

1. The server puts the open planets in a random order that follows from a server secret, the account and the operation. A repeated request gets the same order.
2. It asks their regions in that order. The transaction of the region picks a random free site, checks the place and the remaining resources, reserves the site and creates the run, as today.
3. A region without a free site records a refusal, and the next one is asked. If none has a free site, no run is created, and the player learns that no start is available.

One living run per account and one reservation per site stay unique in the database, so a retry or a race cannot create a second one. A living run never gets a new site.

## Transfer between planets

Both regions run in one process under one fence, so one MongoDB transaction can change both. This is built ([#1534](https://github.com/mr-exception/salimon/issues/1534)).

1. Every step of an offer that concerns two regions takes the lifecycle turn of both. Only one such step runs at a time, so two transfers in opposite directions cannot wait for each other. If the other region does not answer in time, the step is refused and changes nothing.
2. The transaction checks the fence, both sessions, the offer, the pod and the place of departure. It then drops what the traveller carries, changes the pod assignment, moves the run and consumes the code.
3. The same transaction adds one recovery record to the sequence of each region: the departure to one and the arrival to the other. The receipt belongs to the region where the request was made.
4. Each region applies its own record at its own place in its sequence, live and after a restart. Their checkpoints may be of different age. A record that a checkpoint covers is not applied again.
5. The connection belongs to the new region as soon as the transaction is durable. Held walking input, trades and forecasts of the old region end.

The ship of the traveller stays where it is, belongs to the traveller and keeps working. Everything that looks up the own ship has to use the ship's region and not the region of the character.

## Migration and rollback

- **Up.** Core is stopped and a backup is made. The migration takes the fence, checks that the database belongs to a supported revision, and replaces the publication in the timeline by the registry. This is [`migrate:planets add`](../../core/README.md#live-gameplay) ([#1533](https://github.com/mr-exception/salimon/issues/1533)). The existing region keeps its records, checkpoints and watermarks. New planets have no records, so their regions begin empty at the next start. A second run changes nothing, and an interrupted one leaves the old state.
- **Down.** While no run exists on a new planet, the migration can be undone the same way, with `remove`. It also takes what the empty regions saved, so that they need not catch up if they come back. After that, only a restore of the backup leads back.
- **Players.** Opening the new planets is a setting of its own, [`startingRegions`](../../core/README.md#live-gameplay), and off by default.

## Tests that decide

| Subject | Has to work | Has to fail |
| --- | --- | --- |
| Registry | Two different fixture planets through the same reader, today's files byte for byte, seeds above 2⁵³ | A missing, changed, doubled or mixed file, a wrong parent, an unknown version |
| Regions | Two regions with equal ticks, own checkpoints and a restart with checkpoints of different age | A second owner, an ID of the other region, a damaged checkpoint of either one |
| New runs | More than 16 runs, parallel requests, a new run after death, a repeated request | All sites taken, a region that is not ready, a second living run |
| Transfer | There and back, an offline occupant, the own ship goes on working, a crash before and after the commit | An expired or used code, a changed pod, a lost fence, a recent injury |
| Client | Each planet with its own ground, sky and climate, a transfer between both | An unknown world, an old snapshot after the transfer |
| Migration | A database of every supported revision | A running owner, an unknown revision, an interruption |
| Load | Four regions with 16 players in total within the limits above | A configuration with more regions than allowed |

## What was run

- The load tables: a built Core, the values of `gameplay-settings.example.json` with more connections, entered and walking clients, 60 s offline and 600 s offline. The scripts are not part of the repository.
- The cohort: the archived generator at `8f112bb`, which reproduced the published recipe digest.
- The flights: the existing balance report with the approved Scout. It does not cover s000007.p02 and p03.
- Not measured: a production server, and disk use over weeks.
