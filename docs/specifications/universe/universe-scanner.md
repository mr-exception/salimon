---
title: "Scanner discovery contract"
domain: "specifications/universe"
status: mixed-contract
---

# Scanner discovery contract

> **Navigation target updated:** [orbital navigation and interactive 3D world view](../navigation/navigation-design.md) and [flight physics/power](../navigation/flight-physics-and-power.md) supersede earlier future ship-camera and flight-control assumptions. Preserve compatible construction, ship systems, art and discovery requirements. Historical tuning is not a promise of balanced orbital flight.

> Historical native evidence is available in the [archive](../../decisions/2d-migration-register.md); current delivery is tracked in [browser status](../../implementation/current-client-status.md).


`salimon-universe::scanner::Contacts` owns player discovery independently of immutable
catalog truth. It starts empty. Only a successful powered, catalog-validated
observation refreshes an exact celestial identity, explicitly framed position and
SI velocity. Unknown records, systems/statistical populations, duplicate
batches, nonfinite velocities, revision mismatch and regressing clocks reject
atomically. History is bounded to 65,536 identities and ordered by stable ID.

Fresh contacts expire at exactly three hours since the last successful refresh.
Power loss and misses never refresh or erase history. Rediscovery updates state
and retains first encounter and refresh count. Observations are sampled states,
not extrapolated current positions. No occlusion or prior knowledge is inferred.

UTC labels use supplied nondecreasing POSIX gameplay milliseconds, matching
checkpoint wall-clock labels. This is explicitly not a UTC-to-TT/TDB astronomy
conversion; source evaluation retains its explicit scientific epoch. No OS clock
is read by the domain. Pulse/range/Core funding is #429; checkpoint integration
is #431; physical presentation is #430 and chart provenance is #469.

Validation: `cargo test -p salimon-universe --locked scanner`, universe/workspace
checks, Clippy, fmt and docs checks. Tests cover distant split-coordinate identity,
expiry edges, blackout, history/rediscovery and atomic malformed batches.

## Pulses, frames and Core funding (#429)

`scanner/pulses.rs` admits positive configurable range, continuous watts and joules
per pulse. Pulses lie on the absolute five-second lattice; no manual/passive mode
exists. Celestial range is inclusive at 100%; the future noncelestial contract is
40%. No size/occlusion filtering or light-speed roundtrip is implied: identification
is an intentional astronomy-scale gameplay abstraction, not physical radar.

`scan_linear` atomically consumes certified affine trajectory pieces split at
power/range/model changes, intersects the relative line with the inclusive range
sphere, and finds the last lattice pulse in the crossing interval analytically.
Work is bounded by supplied objects/pieces, independent of elapsed pulse count.
Unpowered intervals advance freshness without discoveries. The chronological
U31/U32 host (#432/#433) supplies certified nonlinear path subdivisions and actual
funding windows; the scanner never invents a gravitational trajectory.

Bulk offline scans preserve the earliest successful sighting, latest sampled
state and exact successful pulse count analytically (at most two chronological
updates per object/piece). Near-zero nonzero motion clips traveled distances
before time division, preventing overflow roots from inventing a range crossing.

Current canonical surface gameplay samples Vesper in its explicitly named
body-centered frame; absent generated orbital phase/velocity is not zero galactic
motion. `Position` separates body-local coordinates from true split galactic
states; mixed frames reject. Only the currently represented body has a production
state adapter. Other objects require actual evaluated same-frame source states,
not assumed missing astrometry. Offline pack loading alone reveals nothing.

Runtime samples the completed authoritative tick when a pulse boundary is crossed
(up to one 16 ms tick of latency); it never backdates a fabricated state. Continuous
and per-pulse costs debit the real Core after other powered work. Insufficient
funding does not refresh contacts; available partial service energy is spent,
without queuing unpaid pulses. Pause/terminal freezes the shared running clock.
Parameters are in `client/runtime/config/scanner.json`: initial 1e9 m range,
1 kW continuous and 10 kJ/pulse. These configurable implementation defaults are
not hardware/balance approval or a new upgrade acquisition mechanic. Checkpoint
mapping/launch freshness follows in #431; generic closed-game timed integration
remains #433 as explicitly scoped in that issue.

## Approved live scanner values (2026-12-24)

The owner approved these values for the live Scout. They replace the implementation defaults above and are [live](../../architecture/backend/backend-architecture.md#live-scanner)
since [#1280](https://github.com/mr-exception/salimon/issues/1280). The five-second pulse, the 40% share for ships, no occlusion
and the three-hour memory are unchanged.

| Value | Approved |
| --- | --- |
| Range for planets and stars | 5 × 10¹¹ m |
| Range for ships and wrecks | 2 × 10¹¹ m, which is 40% |
| Detail range | 1,000 km. Within it a contact shows whether it is a ship or a wreck, and landed or flying. Farther away it is an unknown object. The [wreck in orbit](../characters/loot-wreck-recovery-d2.md#abandoned-scout-in-orbit-approved-2026-12-26) is known at any distance, like the station, so that pilots can choose to meet it |
| Power | 300 W, plus 1 kJ per pulse |

- A planet or star joins the character's chart at its first successful pulse and stays there. A ship or wreck stays at its last known position until three hours after its last pulse.
- Only the owner in the pilot seat sees contacts. The scanner keeps working while the owner is away, as long as it is funded.
- It never shows owner names, people, cargo, loose items or outcrops.

### Live navigation chart (#1410)

The chart of the online game keeps what the scanner of the player's own Scout measured. It follows the
[player-known chart](#player-known-chart-469) with these limits:

- A paid pulse writes down place, velocity, tick, frame and world revision of every planet and star in range. The first tick stays, and
  the last sample stays through power loss, distance and restarts. It is a sample of the past, not the place of now.
- A body that a Scout already knew before this stays known. Its first tick stays unknown for good, and it has no place until a pulse finds it again.
- A saved route joins two measured bodies, or the Scout and one body, with a name and a note. It copies the samples. It is a note and
  never flies, lands or unlocks anything. Core refuses places that the scanner never measured, other frames and an old route list.
- Ships, wrecks and the station are no part of the chart. They keep their three hours.
- The measurements belong to the Scout and end with it. The routes belong to the character. A Scout belongs to one character for life, so nobody inherits either.
- The limits are 256 bodies for each Scout and 128 routes for each character, instead of the native 65,536 and 4,096.
- The cockpit shows either the live scanner or the chart, never both at once. The chart says for each place whether the latest pulse measured it, how old
  it is, or that it was never measured. A saved route is a line between the two old places.
- There are no transmitted or inferred leads online, because nothing there sends any. Earth is not in the published system and is never named.

The next planet is 3.0 to 4.3 × 10¹¹ m away, so it is always in range and ships there are not. The [study](../../../core/test/ship-balance/sites.mts)
compares other draws. At 1 kW the next planet would be out of reach at its farthest.

## Checkpoints and launch (#431)

`scanner/checkpoint.rs` owns version-1 contact source (catalog revision, logical
UTC watermark and sorted encounter records). Reconstruction revalidates celestial
IDs, frames/states, first/last-seen ordering, nonzero counts, duplicates and size.
No contact is created merely by opening a catalog. Runtime
`session/scanner/save.rs` owns schema-25 mapping of parameters, clock/remainder
and those records; presentation selection/power/error are transient.

Canonical schema 25 requires scanner source. Canonical versions 1–24 migrate to
an empty scanner at their checkpoint UTC, preserving other source and granting
no historic discoveries. Historical compressed fixtures omit scanner state.
Wrong catalog revision is an incompatible-catalog error, not permission to load a
new galaxy or silently discard history. Restore validates before session publication;
a corrupt source cannot debit Core or partially replace a live session.

Normal startup/restart binds an empty scanner to the supplied checkpoint UTC.
Running simulation uses the shared admitted clock (including pause/terminal
freeze) at 1:1 rate. Launch-only nonnegative elapsed time runs chronological funded pulses through
the #433 motion/event host, advances freshness and retains history. The launch
watermark prevents duplicate credit and rollback. A still-funded in-range source
refreshes while closed; blackout/out-of-range intervals expire contacts normally.
Expired contacts can be rediscovered by ordinary paid scans.

Tests: `cargo test -p salimon-universe --locked scanner`,
`cargo test -p salimon-client --locked scanner`, persistence/launch regressions,
workspace build/tests/Clippy/fmt and parent-relative docs validation.

## Cockpit hologram (#430)

The console projector sits on the existing console, with a 0.30 m projection
radius centered at ship-local [5.2, 1.75, -0.9] m. Three orthogonal dotted rings,
a ship-origin marker, contact cubes and elevation stems provide actual 3D depth
through the ordinary production depth-tested instance pass. Logarithmic radial
scaling compresses astronomical distances; direction/elevation remain 3D. Real
sampled distance and age are shown in the cockpit hint. This is navigation
presentation, never a physically rescaled celestial object or collision volume.

M selects the next contact through the same native/automation input path. Only
fresh same-frame identified contacts are projected; unknown catalog objects never
appear. Power loss suppresses all projected rings/contacts and dims the housing;
encounter history is unaffected. Selection is transient, does not control flight
or scanner cadence, and is gated by cockpit, pause/terminal and modal admission.
The existing flight/navigation monitor remains available. Mappings preserve the
current interpolated ship pose and subtract/rebase through the ordinary renderer.

Renderer geometry is bounded to 64 contacts and at most 227 cuboids, with the
selected contact included even beyond the first page. No new draw pipeline,
postprocessing, shadow, model service, authoritative collider or periodic asset
regeneration is introduced. The base is procedural decorative projector hardware
on the existing console. Projection uses ordinary scene lighting/depth; it is a
low-poly holographic instrument, not a physical optics simulation.

Validate renderer projection/blackout/bounds, runtime observation nonmutation,
input gates, actual software-Vulkan captures and the maintained
`scenarios/evidence/scanner-hologram.json` route. `scanner` is a close reference
camera; it changes presentation only. Baseline/appearance, real physical controls
and hardware/Metal costs remain separately unverified (#561/#557/#563).

## Player-known chart (#469)

`scanner/chart.rs` is independent of immutable catalog truth. It starts empty,
including when Earth/Solar System identities exist in the scientific catalog.
Only actual scanner encounter history grants observed/verified knowledge and
catalog names. No autocomplete, hidden-location lookup or default Earth route
exists. Earth and Absenat remain independent voluntary goals, with no forced
mission or inferred wormhole use.

The chart retains source ID, named position frame, sampled observation/velocity,
first/last-seen UTC and discovery history after the three-hour contact TTL.
Inferred and transmitted leads instead retain the supplied source, received UTC,
explicit frame and either unknown uncertainty or a finite nonnegative radius in
meters. Unknown uncertainty is never zero. Leads cannot verify themselves or
create a verified route. `record_lead` consumes coordinates actually supplied by
the trusted inference/recovered-message owner; it never fills missing coordinates
from the catalog. The [#470 investigation owner](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/docs/opening-and-investigations.md) supplies the two completed packet leads without inventing missing information.

The chart bounds observed identities to scanner capacity plus 256 independent
leads, and retains up to 4,096 explicit route annotations. Observe/lead/route
validation happens before mutation. Older observation history cannot overwrite
newer knowledge; rediscovery refreshes observations while retaining lead evidence
and immutable route snapshots. A verified route requires previously observed coordinates
in the current ship's known frame, records origin/destination/time, and never
commands thrust, landing, autopilot or teleportation. Unmapped frames are retained
as evidence; no absent body-to-galaxy transform is guessed.

In the canonical cockpit, **P** switches the projector between fresh scanner
contacts and the durable chart, **M** selects a known entry, and **Enter** records an observed route or an explicitly unverified transmitted-site plan. The hint names observed/historical/inferred/transmitted status,
uncertainty, route result and controls. Unselected fresh/historical/lead markers
use cyan/green/purple; selected entries remain amber, with textual provenance so
color is not the sole cue. Historical plotted distance is sampled, not a current
prediction. The chart expands only its presentation scale to fit known positions;
scanner range/cadence, Core costs and flight authority do not change. Normal
checkpoint scheduling persists discoveries/routes; view mode/selection are transient.

Runtime schema **26** requires canonical chart source and validates it against the
saved scanner's exact encountered identities/states/timestamps. Missing, forged,
duplicate, future-dated or incompatible source rejects before publication.
Canonical schemas 1–25 migrate from actual scanner history only, adding no free
knowledge; pre-scanner saves remain empty. Route history and lead uncertainty
roundtrip through save/launch and scanner upgrade/rediscovery.

Validation: universe chart tests include a catalog containing synthetic Earth
without a player observation, transmission/inference uncertainty, refused unverified
routes, actual observed routing, expiry/rediscovery and checkpoint corruption.
Runtime tests exercise real P/M/Enter admission, power/flight nonmutation,
atomic malformed restore and schema-25 migration. The native
`scenarios/evidence/player-chart.json` route captures empty, observed and historical
chart states plus route retention across actual save/restore. These fixtures are
not real galactic ephemerides, full source coverage or human/hardware qualification.

Lead source identities are versioned: replaying the identical source is idempotent,
while changing its coordinates/receipt/uncertainty under the same source key
rejects. Runtime `chart_receive_lead` atomically admits actual source records,
checks their clock/context and preserves prior data on failure; #470 supplies the
production recovered transmissions. Route displays include saved route count,
sampled distance, ship-local azimuth/elevation and explicit frame-unavailable
status. A vertical target has undefined azimuth (`AZ--`), not invented zero heading.

## Cloud scanner acceptance (#438)

Run `python3 scripts/salimon-test suite --group scanner --binary
 target/debug/salimon-client --screenshot-command '["native"]' --summary`
(as one shell line). This named suite always selects evidence routes:
`scanner-integration.json`, `scanner-hologram.json` and `cockpit-nose.json`.
Missing routes fail instead of silently reducing coverage. The integration route
checks 4,992/5,008 ms cadence, paid discoveries, Q/pause isolation, zero-elapsed
checkpoint restoration, preserved last-seen times, 640x360/1280x800/1920x1080
viewports, exact frozen-frame repeats and real Core blackout/expiry. The existing
cockpit route exercises the production character/controller collision boundary;
its compressed-world setup remains an explicit fixture, not new universe proof.
`scanner/integration_tests.rs` separately isolates exact 1 kW idle/10 kJ pulse
funding and unfunded pulses, plus pause/archive/crafting/Q/exterior/tour/terminal
gates; persistence tests cover malformed and incompatible checkpoints atomically.

The fresh scanner readout uses the existing action bar in the top-right at
1280+ physical pixels, where its bounded face and compact survival HUD fit
side by side. Smaller windows retain bottom placement. Chart mode retains its
existing placement and explicit provenance. This avoids the selected projector
contact being covered by the tall 2x toolbar/status stack. Renderer `TopRight`
only places the existing image; it grants no input, physics or knowledge.

Use `WINIT_X11_SCALE_FACTOR=1.5` and `=2` for **simulated**, separately launched
scale checks. Retain actual `visual_context` from every capture; environment
configuration alone does not prove the resulting scale or viewport. Run
`python3 scripts/review_scanner_captures.py RESULT_JSON ... --output REVIEW_JSON`
with Pillow (`scripts/visual-requirements.txt`) for native-source/dimension checks,
selected-marker presence/blackout absence in the engineering-camera ROI and
byte-exact frozen repeats. The wide cockpit camera has source/dimension checks
only; its projector has a different camera projection. No baseline is promoted
and no pixel threshold is widened to accept an obscured contact. See the
[acceptance report](https://github.com/mr-exception/salimon/blob/f1cd0b3e878fac487ce898547a0c8c35aa40519b/reports/issue-438/README.md) for original captures, failed
2x evidence, corrected outcomes, exact commands and scope boundaries.

The historical #438 captures established the earlier quiet launch adapter only.
Current #432/#433 supply canonical nonlinear trajectory and funded offline pulses;
the native integration route asserts exact first-day refreshes, then expiry after
real Core exhaustion while preserving the original history. Subjective readability #561, physical DPI/input/platform #557 and
actual hardware/M1/Metal budgets #563 remain separate unverified qualifications.


## Closed-game runtime integration (#433)

[Chronological funding, stationary analytic pulses and curved-path boundaries](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/docs/universe-offline-propagation.md#offline-timed-systems-and-scanner-433) are implemented in runtime `session/offline.rs`, `scanner.rs` and `scanner/offline.rs`. Actual Nacre/Vesper sources share the canonical model epoch; contacts/chart validate before exact fractional Core debit. The idle fast lane retains early funded returns, checked pulse counts and three-hour expiry without per-pulse replay. Active paths retain actual physical samples. Final sub-ticks settle before canonical launch publication; reconstruction alone invents no detections.


### Voluntary transmitted-site routes (#470)

`Chart::route_to_lead` retains a chosen immutable lead source and exact coordinates in an explicitly unverified same-frame route. `salimon-site` IDs require body-local coordinates with a validated celestial body. This does not create scanner observations or promote claims to truth. Checkpoint restore rejects missing/duplicate provenance, altered route coordinates and predating timestamps. The [investigation contract](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/docs/opening-and-investigations.md) owns packet admission, sites and physical inspection; ordinary `route_to` still requires observed discovery.
