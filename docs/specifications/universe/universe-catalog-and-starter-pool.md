---
title: "Shared universe catalog, simulation and starter-region pool"
domain: "specifications/universe"
status: mixed-contract
---

# Shared universe catalog, simulation and starter-region pool

**Owner-approved future direction (2027-01-02):** a real-plus-fictional, database-backed, deterministic virtual catalog; ingestion from reliable scientific sources; time-addressable astronomical motion; approximately 5,000 celestial bodies in each prepared starting neighborhood; a configurable pool of 10 ready new-run allocations, replenished before new players arrive; and staff monitoring in Backoffice. **Not delivered by this document.** The 5,000/10 initial targets are not an unlimited capacity or RAM guarantee. Detailed models, budgets and qualification are engineering work; no change to progression balance or the first release's Jump Drive deferral.

## 1. Canonical catalog and scale

The initial playable galaxy is the Milky Way, at real scale. The full catalog is logically shared by all players; unmaterialized fictional bodies are addressable through published deterministic recipes, not billions of preinserted documents. Publication commits the source snapshot, generation algorithms, root/independent domain seeds, parameters, identity scheme and authored overrides; demand evaluation of that immutable revision cannot make player-, clock-, load-order- or process-dependent choices. One body always has one canonical definition and digest per revision, whether resolved in advance, after eviction or on another host. This extends the [canonical definition contract](canonical-planet-generation.md), not the approved migration/real-surface preservation policy. Existing packaged publications and all persisted IDs remain valid.

Use a hierarchical universe/galaxy/sector/system/body/surface-region/ship-local identity and frame model. The fixed origin cell and deterministic system/body slot may form a fictional ID; current spatial cell, display name, provider ID and array order must not rekey it. Real bodies use stable canonical IDs with release-qualified source aliases and cross-identification evidence. Freeze existing IDs and references; handle collisions, ambiguous crossmatches and corrections explicitly. Partition compact catalog data and index bounded neighborhood/parent/ID queries. Do not iterate over the galaxy or allocate entire planetary surfaces. Minor populations may use aggregates and deterministic detail where approved; aggregates are not individual discovered bodies.

## 2. Scientific source ingestion and fictional completion

Core owns the active universe catalog. A background ingestion/publication pipeline, initially within the existing Core deployment (no required new database or service), retrieves, stages, normalizes, validates and materializes inputs. Source providers are not queried during registration, provisioning, scanner pulses, physics ticks or a jump. Use local verified snapshots; import failure cannot erase or re-randomize an active universe.

Initial providers, subject to adapter/quality and source-use qualification:
- [ESA Gaia Archive](https://gea.esac.esa.int/archive/) — TAP/ADQL and release bulk data for stellar astrometry, photometry, parallax, proper motion and radial velocity where actually measured. Pin release and query/file identity; sky direction is not an exact 3D position, and many sources lack dependable distance or full space velocity.
- [NASA Exoplanet Archive TAP](https://exoplanetarchive.ipac.caltech.edu/docs/API_PS_columns.html) — host/system/planet observations with reference/uncertainty; choose a self-consistent solution, not an arbitrary join of mutually inconsistent estimates.
- [JPL Horizons / SSD APIs](https://ssd-api.jpl.nasa.gov/) — Solar System orbital/ephemeris and small-body data, with documented validity windows, units, frames and fallback models. Preserve approved real-world surface rules.
- Optional [CDS SIMBAD](https://simbad.astro.unistra.fr/simbad/) / VizieR cross-identification and additional catalog metadata, only after source-use and quality validation; not a primary complete stellar census.

Import only the fields and regional partitions needed to start and grow the game. Batch/asynchronous TAP and bulk files with bounded queues, pagination/resumable cursors, idempotent imports, timeouts, retries with backoff, checksum/schema and response-size verification, and explicit source health/staleness. Store source release, original IDs, query/file digest, observation/reference epoch, units, frame, uncertainties, missing fields, provenance, license/attribution information and validation outcomes. Preserve original measured values separately from inferred/simulated values. Normalize to the canonical galactic coordinate/epoch model; do not treat negative/uncertain parallax, missing velocity, duplicates or incomplete sky selection as exact data. Use bounded conservative candidate selection and document completeness/uncertainty. Reject or quarantine inconsistent/invalid records. Crossmatch before claiming a unique identity; an unknown planet around a known star is not an observed exoplanet.

Fill missing plausible populations/properties with the published, versioned fictional generator according to density, formation age, metallicity and physical constraints; distinguish observed, inferred and fictional at field level where mixed. Measured values take precedence. Reserve the known observational occupancy/exclusion set before generating fictional slots; no duplicate star systems or silent replacement when later observations arrive. Never extrapolate an unsupported orbit as fact. Prepare new revisions in staging and publish only validated, immutable definitions/manifests; observation refreshes may propose revisions, not mutate active bodies. Reuse earlier portable builder/pack/read contracts (#411, #413, #414) where applicable, not their retired native runtime as an online dependency. Private development acquisition is authorized under #413; public/commercial source-use qualification remains #659.

## 3. Storage and Core resolution

Use the existing MongoDB for materialized canonical catalog records/partition manifests and indexes, provenance/import job status, starter-pool state and durable gameplay changes, separately owned from each other. Do not insert one document per logical fictional body unless materialized for use; do not store all source datasets wholesale in MongoDB. Large immutable source artifacts/packed partitions may use bounded local files or object storage with verified references, retention and backup; select exact schemas, sizes, compression and budgets from measurements. Count materialized, prepared and active separately from estimated virtual population. A 5,000-body neighborhood can share records with adjacent neighborhoods and other players.

The catalog resolver exposes bounded ID, parent, spatial/time-range and neighborhood queries to Core; published record and recipe digests, revision/epoch and source provenance are verified before use. Cache immutable definitions with bounded residency/prefetch/eviction and share them across players. A missing required measured or canonical definition fails explicitly; no unverified fallback, online network call or new per-player random seed. Only server-authorized scanner/discovery/chart data is sent to gameplay clients. The internal scientific catalog is **not the player-known chart**; preserve Earth/Absenat secrecy and existing scanner discovery/power/visibility rules.

## 4. Time-addressable celestial motion and simulation load

One shared 1:1 universe clock and reference epoch. Star systems orbit a galaxy's mass distribution (disk, bulge, halo and central black hole as applicable), not a rigid moving sector or a universal Kepler orbit around the black hole. Use a documented versioned potential/orbital approximation or numerical ephemeris with stated accuracy/validity; evaluate position AND velocity at the requested time. Resolve nested system barycenters, stars, planets, moons and body rotation through explicit frames; use measured state when reliable and deterministic approved approximation for missing fictional/inferred inputs. Kepler/analytical propagation is appropriate only within its validity; special close/complex systems need appropriate models or fail closed. Store immutable elements/epochs and model parameters rather than writing each body's position each tick.

Sectors are fixed spatial partitions; a body can move across one without changing ID. Origin index plus conservative time-dependent bounds (or equivalent temporal index) must find candidates entering/leaving a query over time and for swept ship paths, then evaluate exact model state. Avoid raw flattened galactic JS Number coordinates: preserve split large-integer cells/local offsets and precision through frames. Validate orbit/velocity continuity, reference-epoch conversions, long elapsed times, query completeness at boundaries, gravity and collision tolerances. An unvalidated approximation cannot assert safe flight.

Preparing a neighborhood does not activate 5,000 objects at 60 Hz. Immutable ephemerides are evaluated on demand even if nobody is present; dynamic actors/events that actually exist advance on shared time with validated analytical/event-driven catch-up or appropriate local real-time simulation. Never skip possible collisions, powered jobs, scheduled flight, pod failure or other causal changes for offline players. No speculative NPCs, weather systems or new gameplay invented by preparing a neighborhood. Preserve existing regional fencing, ownership, 5-second checkpoint target and 30-second global suspension rule; existing active state must be recoverable and unaffected by catalog worker load. A future Jump Drive resolves/validates destination at arrival time before relocation under [J1–J4](../navigation/jump-drive-and-interstellar-travel.md); no expansion of activation rules, energy balance or first-release scope is authorized here.

## 5. Prepared starter-region pool

The existing [starting-zone rules](canonical-planet-generation.md#approved-starting-zone-placement-2026-12-21) still select eligible canonical planets 40–75 ly from Earth. Neighborhoods are shared and may overlap; never make private player shards or assign planets exclusively to individuals. Starting centers and new-site eligibility retain existing rules and approval/physical qualification. Neighborhoods can include adjacent systems beyond the eligible spawn zone.

Initial configurable targets: **5,000 distinct individual celestial body definitions per prepared neighborhood** (stars, planets, moons and applicable individually modeled minor bodies, not terrain tiles, NPCs, duplicate entries or aggregates); **10 available, distinct, validated starter allocations ahead of demand** for first runs and replacement runs after terminal outcomes. A proposed 20 ly search radius is a starting query hint, not an approved fixed density/radius requirement. Expand bounded queries/choose a suitable neighborhood under the physically plausible published population model; report infeasible/insufficient coverage rather than padding duplicates or distorting scientific records. Ten neighborhoods can overlap and share catalog references while sites/clearance are distinct; 50,000 references is an illustrative unshared target, not a global catalog cap. The neighborhood is a preparation/streaming scope, not an access boundary; prefetch relevant new areas as exploration progresses.

Preparation worker stages: request/reconcile demand → resolve/verify/persist neighborhood catalog → construct/validate eligible canonical world/site and dry-run existing starter safety qualification → reconcile shared timeline and relevant current obstruction/resources → publish ready allocation with pinned revision, evidence, region/site ID and preparation time. Ready allocations remain valid at shared time; static motion is time-addressable, existing dynamic state advances or catches up causally. Keep ready unused regions cheap and bounded, not full active simulations or precreated characters/ships. Provision the functional assigned Scout/pod and exterior avatar only at claim, with the approved inventory, supplies, clearance, reachability, survivability and endurance. Avoid preparing sites already used or reserved; approved consumed site IDs are never recycled, including after death. An invalid/stale ready site leaves readiness and is replaced; never silently repurpose an occupied site.

Maintain the pool asynchronously at its target, refill as allocations are claimed/invalidated, prioritize existing gameplay/checkpoint work, cap worker concurrency/resources and persist progress/attempts, failures, immutable pins and allocation state. Reconcile on restart before marking readiness, with idempotent publication and fenced reservation/claim. Account creation/authentication remain separate from world provisioning. Existing authenticated provision operation consumes a ready available allocation atomically with its run/ship/pod, site reservation, receipt and recovery state, rechecking account/session, owner, revision, current resources/geometry and causal tick. Parallel claims/retries cannot double-create or consume an occupied site; ambiguous commit outcomes reconcile before retry. If pool is empty or a claim cannot be qualified, return explicit retryable/pending availability without creating an incomplete run, blocking account registration on generation, or offering an invalid fallback. Existing running players remain served. Exact retry/poll protocol, capacity margins and service thresholds require measurement/design and compatibility with existing client/receipt contracts.

## 6. Staff monitoring

Extend the existing [Backoffice contract](../../architecture/backend/backoffice.md) and Core admin read routes, not a separate public chart or browser DB connection. Show provider/release and last successful sync/attempt, staleness/failure/retry/quarantine counters, catalog revision/digest, observed/inferred/fictional materialized counts and storage/coverage, neighborhood progress/counts, cache and simulation metrics (where available), and ready/target/claimed/invalid/preparing pool counts with last qualification and aggregate provisioning latency. Distinguish exact bounded/materialized counts from estimates (virtual universe), and live/durable/catalog freshness from unknown/unavailable data. Existing published worlds and consumed reservations remain visible. Use indexed cursor pagination, bounded query/refresh, explicit redacted DTOs, existing MFA/RBAC and world.read/system.read/dashboard.read boundaries. No new mutation permissions, raw documents, secrets, provider credentials or player chart bypass. Admin monitoring never controls simulation or blocks Core readiness.

## 7. Rollout and validation

Build in dependency order: catalog contracts/storage and compatibility; scientific ingestion; deterministic fictional completion and indexed resolution; astronomical ephemeris and time-aware spatial querying; prepared neighborhood/starter qualification; durable pool and atomic provisioning; admin read API/UI; integration, resource and failure qualification. Preserve the existing four approved worlds/64 lifetime sites, owner-controlled activation and old checkpoint/receipt behavior during migration; never enlarge active runtime regions by assuming the 10 prepared allocations are 10 active owners. Only open new qualified worlds with an explicit, recoverable migration/activation path; no public-launch gate silently waived.

Measure source/query throughput and reproducibility, storage/index/RSS and generation cost for 5,000 and ten concurrent preparations, cache eviction and cross-neighborhood deduplication, tick/checkpoint pressure during import, restart and provider outage, readiness recovery, concurrent/retried claims and no-site exhaustion, plus client registration/provision/enter and cross-planet Stasis Transfer regression. Demonstrate the normal ready-pool path does no ingestion or bulk generation and does not add avoidable startup delay. Report p50/p95/p99 latency, preparation/refill duration and resource pressure with test-host specification; owner approves production operational bounds where not specified. Backoffice must show real data and correct unavailable/stale states during faults. No claim of production performance or scientific completeness from fixtures alone.

## 8. Delivery

What is built, in the order of the issues. Anything that is not listed here is not built.

### Catalog storage

[#1546](https://github.com/mr-exception/salimon/issues/1546), in [`core/src/universe`](../../../core/src/universe/store.ts). The game reads it only to prepare and open planets. What runs comes from the documents of each planet.

**Places.** The frame `galactocentric-v1` is the published one of the [awakening worlds](canonical-planet-generation.md#u10-generation-recipe-boundary-411): metres, the origin at the galactic centre, the first axis towards the published place of the Sun 8.2 kpc away, the third one towards the galactic north pole. A place is a cell of 2⁴⁰ m in whole numbers and an offset inside it, which keeps about 0.1 mm everywhere. Epochs are terrestrial time as in the published motions. A sector is a fixed cube of 2¹⁶ cells, about 7.6 light-years. It only sorts records by where they were at their epoch.

**Names.** `salimon-fiction:` and `salimon-real:` start the permanent names of fictional and observed bodies. The name of a body in a source is an alias with that source and its release, and never the permanent name. Everything that was published before keeps its name.

**Records.** A system has a place and, if known, a velocity. Everything else has a parent and, if known, an orbit. Each value has its unit in its name, its basis (`observed`, `inferred`, `authored` or `fictional`), its source or model, and its uncertainty if there is one. 64-bit seeds are decimal text, because JSON numbers would round them.

**Layers and releases.** A layer is a fixed set of records from one origin, cut by sector into parts of at most 1,000. A release names its layers and at most one recipe for everything that they do not have. Every record, part, layer and release has a SHA-256 digest of its canonical JSON, and each one contains those below it. A reader starts from the digest of its release, so a record that was changed, lost or added later is refused and never used.

| Collection | Holds |
| --- | --- |
| `universe_records`, `universe_partitions`, `universe_layers` | Records, the parts that name them, and the layers that name the parts |
| `universe_releases` | Immutable releases |
| `universe_heads`, `universe_activations` | The one active release, and every change of it |

**Publishing.** A layer is written in the background and counts only once it is complete. A crash in between is repaired by the same call. Publishing a release checks that no body is defined twice, no alias belongs to two bodies and no parent is missing. Activating it is a separate transaction that replaces only the release that the caller saw. Going back is the same step with the earlier release.

**Existing worlds.** `npm run migrate:universe` copies the eight published awakening systems, with the four starting planets and their documents, into the layer `awakening-v1` and the release `universe-v1`. It repeats the arithmetic of the archived builder and refuses to go on if a planet differs from the documents that the game uses. It changes no checkpoint, reservation or other record of the game. It activates the release only where none is active.

### Import of observed stars

[#1547](https://github.com/mr-exception/salimon/issues/1547), in [`core/src/universe/imports`](../../../core/src/universe/imports/jobs.ts). An operator starts an import with a command. Core itself has no import worker, so no player, login or tick ever waits for a source, and an outage of a source changes nothing in the game.

```sh
npm run import:universe -- run nearby-stars-v1 --source gaia-dr3-stars-v1 --parameters '{"minimumParallaxMas":100}'
npm run import:universe -- status nearby-stars-v1   # or retry, or cancel
```

**Jobs.** The job is kept in the database with its pinned query, its next page, the hash and size of every answer, its tries and its last failure. A command that is started again goes on at the page where it stopped. Only one worker at a time holds a job. The rate of a provider is also kept there and applies to all workers together. A timeout, an outage or a rate limit is tried up to eight times with growing pauses, or later if the source asks for that. An answer that cannot be read is tried three times, and a refused request once. An import reads at most 500 pages and 256 MiB. An answer is at most 8 MiB and comes only from the host of its source over HTTPS.

**Result.** The import counts the rows first and fails if another number arrives. A complete import is a finished layer with its query, the hashes of its answers, the time and the attribution. No release names it, so a person decides whether it is used. A refresh is another import with another name.

| Collection | Holds |
| --- | --- |
| `universe_import_jobs`, `universe_import_providers` | Jobs, and when each provider may be asked again |
| `universe_artifacts` | Compressed answers and ephemeris documents under their SHA-256 |
| `universe_quarantine` | Rows that gave no star, with the reason |

**Gaia.** The source is `gaiadr3.gaia_source` of Gaia DR3 at the archive of ESA, for everything with at least the given parallax (20 mas or more, so up to 163 light-years). Later releases need their own adapter and a review.

- A star gets a place only with a positive parallax of at least ten times its error and a RUWE of at most 1.4. Everything else is listed as unplaced. A direction alone never gives a distance. These two limits are authored import quality limits and no game balance.
- The distance is the inverse of the parallax, marked as inferred, with the interval of one standard error. The zero point of the parallax, some hundredths of a mas, is not corrected.
- The place is moved from the epoch of the observation (J2016.0, TCB) to that of the catalog with the measured motion, and turned into the frame above. Without a radial velocity the velocity of the star stays unknown.
- The velocity around the galactic centre adds the motion of the Sun from `solar-motion-v1`, which is authored from published estimates.
- The name of a star is made once from its first source name. Rows that contradict themselves, or two different rows with one name, are quarantined. Companions are not resolved, and mass and radius stay unknown.

The use of all observed data is marked `unreviewed`: private development only. SIMBAD and VizieR are not used.

### Import of planets and of the Solar System

[#1548](https://github.com/mr-exception/salimon/issues/1548). The same command takes two more sources:

```sh
npm run import:universe -- run nearby-planets-v1 --source nasa-exoplanets-ps-v1 --parameters '{"maximumDistancePc":20}'
npm run import:universe -- run solar-system-2027 --source jpl-horizons-vectors-v1 --parameters '{"start":"2027-01-01","stop":"2028-01-01"}'
```

**Additions only.** An import remembers the release that was active when it was asked for, and its layer holds only what that release does not have. If a source now says something else about a published body, the import lists a `proposal` with the names of the changed values, and the body stays as it is. Publishing also refuses a release that changes or drops a solid body of the active one. So a correction of a published world always needs a decision and work of its own.

**Exoplanets.** The source is the table `ps` of the NASA Exoplanet Archive, and only the one solution for each planet that the archive recommends (`default_flag=1`) within at most 200 pc.

- All values of a planet come from one paper, which they name. The mass and size of the star in that paper are kept with the planet and never merged with those of another paper.
- The host is matched only by its exact Gaia DR3 name, and has to be a star of the active release. So import the stars first. Two names for one host, two hosts with one name, or two solutions for one planet are quarantined. Planets without a Gaia name, without a known distance or without their star in the catalog get no place.
- Period, shape and angles of an orbit are observed. Masses, sizes and distances from the star follow from a model of the star and are inferred. A minimum mass is no mass. Limits stay limits, and what the paper does not say stays unknown.

**Solar System.** The source is Horizons of JPL: geometric states from the barycentre of the Solar System in the ICRF, for the Sun, the eight planets, Pluto, eight larger moons, Ceres, Pallas and Vesta. SBDB is not used.

- The samples of a body are an ephemeris document with its model, such as DE441, its step and its first and last day. They belong to the layer and not to the record of the body, so a later stretch of time is one more import and changes no body. Nothing is known outside of the samples.
- Barycentric dynamical time is used as terrestrial time. They differ by less than 2 ms.
- The place of the whole system is the origin of the frame, and its motion is `solar-motion-v1`. Both are authored.
- Mass (from GM) and mean radius are read from the text of Horizons where they are clear, and stay unknown otherwise.
- A body without an ephemeris for that time is left out with its moons.

### Fictional systems

[#1549](https://github.com/mr-exception/salimon/issues/1549), in [`fiction.ts`](../../../core/src/universe/fiction.ts) and [`universe.ts`](../../../core/src/universe/universe.ts). A release can name one recipe. The recipe describes every system that no layer has, and a body is computed only when somebody asks for it. No release with a recipe is active until an owner makes one. Prepared planets come from it.

**Names and seeds.** A sector has numbered places for systems, and a system has numbered bodies, as in `salimon-fiction:mw1.3509_0_-1.s0002.p01`. The name says where the system was born and never changes. Each value of each body comes from a SHA-256 hash of the seed, the name and the field. So the answer does not depend on who asks, in what order, in which process, or on any other value. Values are rounded to twelve digits. Tests pin the digest of the recipe and of a sample of bodies.

**How many.** The density of stars is the thin disc, the thick disc and the bulge of [McMillan (2017)](https://arxiv.org/abs/1608.00971), divided by an authored mean of half a solar mass for a system. That gives about 0.12 systems in a cubic parsec near the Sun. The halo of stars, clusters and spiral arms are left out.

**What.** All of this is a plausible fiction and no prediction. The numbers in the source are authored from published ranges.

- Age, metallicity and velocity depend on the disc or bulge that a system belongs to. Masses follow Kroupa (2001) up to the heaviest star that is still alive at that age. Dead and giant stars are not modelled.
- Three of ten systems have a second star, 40 to 1,500 AU away. Closer pairs are not modelled.
- Planets are rocky, icy or giants, by the snow line of their star and its metallicity. Neighbours stay at least six Hill radii apart. Moons stay well inside the Hill sphere of their planet. Close planets and all moons always show the same side.
- The 6 to 24 largest small bodies of a belt are bodies of their own, with radii from 80 km. They lie where no planet crosses. Smaller ones are no bodies of this catalog.
- Near Earth a region 20 light-years around has about 110 systems and 5,000 to 6,000 bodies, of which most are small.

**Together with observations.** The recipe pins the layers that were there when it was published. Each known system in them replaces the nearest fictional place of its sector, and no fictional system is within 0.1 light-years of one. Nothing is made up within 30 light-years of Earth, where the real stars are almost completely known. What an observation does not say stays unknown. A star that is imported later is added and removes no fictional system, so import the stars before the first release with a recipe.

**Nothing changes later.** Publishing refuses a release that drops or changes the recipe of the active one. A fictional system can be written into a layer. It is then the same record with the same digest as the computed one.

### Motion at any time

[#1550](https://github.com/mr-exception/salimon/issues/1550), in [`ephemeris.ts`](../../../core/src/universe/ephemeris.ts) and [`potential.ts`](../../../core/src/universe/potential.ts). The place and the speed of a body follow from its record and the time alone. Nothing is stored for each tick, and the same time gives the same bits after a restart. The game does not use it yet, and ship flight, gravity and the published planets are unchanged.

| What moves | Model | Accuracy and validity |
| --- | --- | --- |
| A system in the galaxy | Its velocity, bent by the pull of the galaxy at its epoch | 1,000 years to both sides. The error is stated with each answer, about 10,000 km after 1,000 years near the Sun, and tests compare it with a numerical integration. |
| Two stars, planets, moons, small bodies | Ellipses around their parent or common centre (Kepler) | 1,000 years to both sides. For a fictional body this is its definition. Bodies do not disturb each other, and a planet does not move its star. |
| The Solar System | A cubic between two samples of Horizons | Only inside of the samples |
| The turn of a body | A constant turn about a fixed axis | 1,000 years to both sides |

- **The galaxy** pulls by model I of [Irrgang et al. (2013)](https://arxiv.org/abs/1211.4353): a bulge, a disc and a dark halo, plus the central black hole. No system goes around the black hole alone. Nearer than 5 parsecs to it the model does not hold, and motion there is unknown. This model has a closed form. Its pull is within 10% of that of McMillan (2017) near the Sun, which the density of stars uses.
- **Precision.** Whole days and cells are kept apart from their fractions, so a place keeps a few millimetres even after 1,000 years. A way between two bodies adds only the frames that they do not share.
- **Unknown stays unknown.** A body without an orbit, a measured star without its full velocity at another time than its epoch, and every time outside of the validity give an error and no place. Nobody may take that for free space. Exoplanets have no measured orientation, so they have no place on their way.
- A fictional system without a velocity, such as those of the published cohort, moves with the average of its neighbourhood. That average is the circular speed of the model. Nothing in the game depended on a velocity before.
- The four published planets and the station give the same places as the code that the running game uses.

### Finding bodies in space and time

[#1551](https://github.com/mr-exception/salimon/issues/1551), in [`spatial.ts`](../../../core/src/universe/spatial.ts). Core can ask for the systems around a place at any time, and for every body that comes near to a straight way while somebody flies along it. It is for Core alone. Scanners, charts and messages to clients do not use it, and a test checks that.

- **Moving systems.** A sector names where a system was born. A query opens every sector from which a system could have arrived since then at 1% of the speed of light, which no record may exceed. Then it asks the exact motion of each candidate. So a system that crossed into another sector keeps its name and is found once.
- **Ways.** A way is checked between its two times by halving them until the speed of the body rules out a meeting. If the steps run out, the body counts as near. So an answer can name a body too much and never one too few.
- **Unknown motion** comes back as its own list: systems without a velocity, bodies without an orbit near the way, and measured motion that has ended. As long as it is not empty, the way is not known to be free.
- **Memory.** Everybody shares one cache of whole systems with at most 20,000 bodies, and one of sectors. What was not used for the longest time goes first. At most eight systems load at once, and two callers never load the same one twice. Everything that comes from the database is checked against its digests first. A changed or missing record fails the query and is not kept.
- **Limits.** A query covers at most 8,000 sectors and 2,000 systems, and fails beyond that. No query goes over the whole galaxy or to a provider.

Measured with `npm run measure:universe` on four shared cores of an Intel Xeon at 2.3 GHz, with Node.js 22.24 and a local MongoDB, for ten regions 20 light-years around and 55 light-years from Earth. They have 57,956 bodies, those of overlaps counted more than once:

| | Limit 20,000 bodies | Limit 100,000 bodies |
| --- | --- | --- |
| First query of a region, median and 95% | 347 ms, 555 ms | 284 ms, 371 ms |
| Same query again, median and 95% | 1.2 ms, 11.4 ms | 1.1 ms, 9 ms |
| Memory | 33 MB | 54 MB |
| Systems dropped from memory | 794 | 0 |

The database held 113 KB, because computed bodies are not stored. This is one development machine and no promise for production.

### Prepared regions and new starting planets

[#1552](https://github.com/mr-exception/salimon/issues/1552), in [`neighborhoods.ts`](../../../core/src/universe/neighborhoods.ts) and [`starting-world.ts`](../../../core/src/world/starting-world.ts). Core can prepare a new starting planet with the 5,000 bodies around it. Prepared does not mean open: no player can begin there, and the published planets and their 64 sites stay as they are.

**The region.** It holds exactly the 5,000 bodies nearest to the planet at the reference epoch, whole systems first. Stars, planets, moons and individual small bodies count. Systems as such do not. The search begins at 20 light-years and grows to at most 40. If there are still too few, preparing fails with the number that it found, and nothing fills the gap. Each body is stored once under the digest of its record, so regions that overlap share them. A region names the digests of all its bodies and the release that they come from, and opening it checks every one.

**The planet.** Candidates come from sectors between 40 and 75 light-years from Earth, in an order that the recipe fixes, and at most one from each system.

- It is a fictional rocky planet of the recipe with the size and pull of the four approved planets: a radius of 2,700 to 4,400 km and 4.2 to 6.1 m/s². It is not warmer than 330 K. These bounds keep to what was approved and are no new balance.
- It stays between 40 and 75 light-years from Earth for the next hundred years, with both orbits counted.
- The ground around the sites, the 16 sites, the outcrops, the conditions and the equipment are those of the first planet under new names. The template writes the three approved planets again byte for byte.
- Size, mass, both seeds, period and plane of the orbit are those of the recipe. The published motion is a circle that begins where the planet is at the epoch, and the planet does not turn. The game has no other motion today. So the published record replaces the computed one in the release that opens the planet.

**Checks.** The documents pass everything that an approved planet has to pass: pinned digests, distance, level ground, footprints, walks to the own resources and safe conditions. Then the approved Scout takes off, orbits and lands, also with 5% weaker engines, on less than its starting charge. The pod has to last ten days, and lasts sixty. A planet that fails is remembered and never tried again. Current obstacles are checked when somebody begins there.

| Collection | Holds |
| --- | --- |
| `universe_bodies` | Bodies of prepared regions under their digests |
| `universe_neighborhoods` | Regions |
| `universe_starting_worlds` | Prepared planets with their documents, results and region |
| `universe_refused_planets` | Planets that failed, with the reason |

Measured on one core of an Intel Xeon at 2.3 GHz with a local MongoDB: eleven planets in 48 s, of which one failed its landing. Each took 1.3 to 9 s, mostly for the flights. Ten regions of 5,000 bodies have 42,808 different ones, which take 20 MB and 6.5 MB for their indexes. The process used 264 MB of memory.

### Pool of ready starts

[#1553](https://github.com/mr-exception/salimon/issues/1553), in [`pool.ts`](../../../core/src/universe/pool.ts), [`preparer.ts`](../../../core/src/universe/preparer.ts) and [`preparer-thread.ts`](../../../core/src/universe/preparer-thread.ts). Core can keep starts ready before anybody asks for one. A start is one site of one planet, and it is named like the lifelong reservation of that site, so no site can be in the pool twice.

**Two numbers that are never mixed.**

| Start | Where | Default | Who fills it |
| --- | --- | --- | --- |
| `open` | In a region that runs. A new run can take it at once | 10 | The process that runs the universe, with a few short queries |
| `prepared` | On a planet that is checked but not opened. Nobody can begin there | 0, which turns it off | The preparer, beside the game |

`GAMEPLAY_SETTINGS.starterPool` sets both, and how many planets are prepared at the same time. Ten prepared starts are on ten different planets. Opening a planet stays a decision of the owner. Nothing that is prepared creates a character, a ship or a running region.

**States.** A start is `ready`, `claimed` or `invalid`. It is pinned to the documents of its planet, its prepared region and the release that it was checked with.

- A claim belongs to the transaction that creates the run. Two claims of one start cannot both succeed. A claimed start stays as it is for good, and its site never returns, also after a death.
- A start becomes `invalid` if its site was used before, its documents or region are gone or have changed, a new release describes the planet differently, its region no longer runs, or somebody could not use it. Another one takes its place. Only a start that was blocked or lay in a closed region can become ready again, after the same checks.

**Preparing.** One preparer per database holds a lease that is renewed and numbered. Each of its writes is in one transaction with that number, so an older one can write nothing once another has taken over. Every planet has one lasting entry with its state, tries and reason: `preparing`, `waiting`, `ready` or `failed`. An error waits 5 seconds and then twice as long each time, up to an hour, and after eight tries the planet is given up. Meanwhile it keeps its turn, so a disturbance does not use up one planet after the other. A planet that fails a check is given up at once.

After a start, a takeover or a new release the preparer trusts nothing. It puts aside what was half done, opens the documents of every prepared start again and counts the bodies of its region before it goes on. Without a release with a recipe it only waits. It asks no provider, so an outage of one changes nothing. It works in its own thread with low priority, its own connections and at most 512 MB of heap. If it dies, the game goes on and it starts again after 30 seconds.

| Collection | Holds |
| --- | --- |
| `universe_starter_places` | Starts with their state, pins and claim |
| `universe_starter_preparations` | One entry for each planet that was tried |
| `universe_starter_preparer` | Lease, number and state of the preparer |
| `universe_starter_targets` | How many open starts Core keeps, and where |

Measured with `npm run measure:pool` on 4 shared cores of an Intel Xeon at 2.3 GHz with a local MongoDB and one walking player, while ten planets with 5,000 bodies each were prepared at the same time. They took 29 s together.

| | Alone | Beside ten preparations |
| --- | --- | --- |
| Answer to a step, median / 95% / 99% | 10.4 / 11.1 / 11.5 ms | 10.7 / 11.6 / 12.5 ms |
| Oldest checkpoint | 5.0 s | 5.0 s |
| Slowest write of a checkpoint | 22 ms | 27 ms |
| Ticks behind | 0 | 0 |
| Memory of the process | 167 MB | 369 MB |

This is one small test world on one machine, and no promise for production. A host with a single core was not measured.

### New runs from the pool

[#1554](https://github.com/mr-exception/salimon/issues/1554), in [`gameplay.ts`](../../../core/src/online/gameplay.ts), [`published-starter.ts`](../../../core/src/characters/published-starter.ts) and [`opening.ts`](../../../core/src/universe/opening.ts). Every new run, the first one and each one after a death, takes a ready open start. Accounts, sign-in and the operation that creates a run stay apart.

**One transaction.** The region that runs the planet checks session, living run, documents, supplies and everything that stands near the site. Then it writes the claim, the lifelong reservation, the run, the Scout, the pod, their binding, the receipt and the recovery event together, under its fence and tick. If one fails, none is there.

**Same request, same answer.** Repeated requests at the same time wait for one decision. A later one finds the receipt of the run, also after a crash or a lost answer and from another connection. A start that turns out to be blocked is taken out of the pool, and the next one is tried.

**No start.** After a last quick look for free sites the answer is `unavailable` with `no-start` and 30 seconds. Nothing was written. The client says so and can repeat the same request, which works as soon as there is a place. A used site never comes back.

**Opening a prepared planet.** `migrate-planets.js open <region>` is a command of the owner and needs a stopped Core. It checks the planet again, keeps its documents and the new list of planets in the database, adds its system to the catalog in a new release, and moves the universe to the new list with the fence, as for the approved planets. Every step can be repeated. `close` takes the planet away while nobody has begun there. Where runs begin stays the setting `startingRegions`. The [hosting guide](../../architecture/backend/private-launch-hosting.md#open-a-prepared-planet) has the steps.

**What a client hears.** It contains the four approved planets. For any other one Core sends size, orbit, ridges and climate to whoever is there, before the first view of it. Outcrops, starting sites and seeds stay with Core, and nobody hears of a planet where the own character is not.

Measured on 4 shared cores of an Intel Xeon at 2.3 GHz with a local MongoDB, four planets, and 100 players one after the other:

| Median / 95% / 99% in ms | Before the pool | With it |
| --- | --- | --- |
| Create the account and sign in, without mail | 17.6 / 29.8 / 39.3 | 16.5 / 26.2 / 40.2 |
| Create a run | 71.5 / 101.7 / 177 | 71.4 / 100.3 / 123 |
| Ask again for the same run | 32 / 61.4 / 73.8 | 10.1 / 10.9 / 11.9 |

### Staff read routes

[#1555](https://github.com/mr-exception/salimon/issues/1555), in [`universe.ts`](../../../core/src/admin/universe.ts). The [Backoffice contract](../../architecture/backend/backoffice.md#the-universe) has the routes, their permissions and what they never return. They read the active release, the jobs, the quarantine, the prepared planets and the pool, with a limit of time for each read and an index for each list. Nothing of the game waits for them.

Numbers are only those of written records. How many bodies the recipe describes is not known and is not shown. The preparer also writes the counts of its caches into its state, whenever it finishes a round.

### Staff pages

[#1556](https://github.com/mr-exception/salimon/issues/1556), in [`pages/universe`](../../../backoffice/src/pages/universe/index.tsx) of the Backoffice. An overview shows the active release with its layers and credits, each source with its last success and failure, the written bodies, the starts and the preparer. Lists show imports, records that were set aside, bodies, prepared planets and preparations. The dashboard has the ready starts. The pages cannot change anything.

### The whole way

[#1557](https://github.com/mr-exception/salimon/issues/1557), in [`qualify-universe.cjs`](../../../core/scripts/qualify-universe.cjs). `npm run qualify:universe` takes a new database and the compiled Core through everything above and stops at the first rule that does not hold. The same run with one planet is part of Core's tests. The [hosting guide](../../architecture/backend/private-launch-hosting.md#open-a-prepared-planet) has the steps for the owner.

What it checks: an import of stars through an outage of the source while four players walk, the release with a recipe, planets with exactly 5,000 different bodies around each, new runs at the same time and each asked twice, `kill -9` while runs begin, all 64 sites used, a clear answer without a start, the next planet opened, the same request working then, the way back to the first release and forward, and the check of a backup. After each step every run has one Scout, one pod and one site of its own, and the pool knows exactly these runs. No player hears of a planet that is only prepared, or of the catalog.

Other tests have the parts that need more play: a new run after a death in [`starting-planets.test.cjs`](../../../core/test/online/starting-planets.test.cjs), flights and transfers between four planets through kills in [`readiness-planets.test.cjs`](../../../core/test/online/readiness-planets.test.cjs), changed science in [`imports.test.cjs`](../../../core/test/universe/imports.test.cjs), and the game and the Backoffice in a browser.

Measured on 2027-01-02 on 4 shared cores of an Intel Xeon at 2.3 GHz with a local MongoDB, Node.js 22.24, five regions at most, and ten planets prepared two at a time. The stars are 15 recorded rows of Gaia, and the clock of the import is made up, so each run gets the same release and planets.

| | Four planets alone | With the import and ten preparations |
| --- | --- | --- |
| Answer to a step, median / 95% / 99% | 10.3 / 11.1 / 11.4 ms | 10.9 / 12.5 / 14.3 ms |
| Ticks in a second, the fewest | 59.9 | 59.9 |
| Oldest checkpoint seen | 4.5 s | 4.5 s |
| Slowest write of a checkpoint | 151 ms | 181 ms |
| Memory of Core | 182 MB, 207 MB at most | 302 MB, 328 MB at most |

| | |
| --- | --- |
| Prepare a planet | 22 s in the middle and 51 s at most, with two at a time. All ten took 126 s. Most of it is the test flight of the Scout, which depends on the planet |
| 16 new runs at the same time | 472 ms in the middle, 797 ms at most. One after the other a run takes [71 ms](#new-runs-from-the-pool) |
| Ten starts ready again after these | At once, with the last of them |
| Everybody plays again after `kill -9` | 2.5 s, with a stop of 120 s to catch up |
| Bodies of 13 regions | 65,000 in the regions, 51,128 stored, because regions near each other share them |
| Database | 80 MB for the universe, 33 MB on disk, with 11.5 MB of indexes. 1.7 MB for the game |

Limits of these numbers: four walking players and no flights meanwhile, one machine that others share, and no network. Sixteen runs are too few for a 99% figure. With [four full planets](../../architecture/backend/private-launch-hosting.md#open-more-planets) one core was 78% busy without any preparing.

**Not done.** No import ran against the live sources, only against recorded answers. Nobody approved the use of their data in public, and the client shows no credit for it. Nothing was measured on the server of the game. Each of these needs the owner.
