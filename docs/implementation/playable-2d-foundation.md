---
title: "Playable Scout / planet foundation (#767)"
domain: "implementation"
status: implementation-record
---

# Playable Scout / planet foundation (#767)

> **Inventory scope:** Pre-R1 local gram-based source, transfer, storage and machine evidence on this page is historical or legacy fixture-specific. Live gameplay and fresh local expeditions use [R1 whole items](../specifications/inventory/unified-item-inventory.md); grams represent physical mass only. Do not implement old gram commands or universal kg/s credit in the current game. Preserve the older tests/contracts only for their declared fixture scope.

> **Predecessor implementation:** The 2026-12-08 [navigation redesign](../specifications/navigation/navigation-design.md) replaces the forward manual-flight and ship-centered camera direction with interactive 3D celestial cartography and physical programs. This document describes the existing browser/fixture, not the new approved target.

Planetary exploration V1 (#847–#853) delivers versioned canonical geology,
continuous illustrated regional walking, mineral deposits, deliberate landmarks/marks
and schema-v13 sparse persistence in the React/TypeScript browser.
[Combined acceptance and current limits](../engineering/browser-planetary-qa.md) cover #854.
Production cockpit presentation is panoramic; `/?scene=radar` is an isolated
orthographic engineering fixture. Historical Rust systems do not establish
browser delivery. Climate, ecology, underground, water, procedural resource types,
full planetary chart, Core and multiplayer remain deferred.

See the [active browser launch/landing contract](browser-launch-landing.md) for the delivered
production loop, supported sample sites, safety/save boundaries and QA coverage.

The browser's default `/` starts at the authored Vesper 2D site with a cutaway
Scout interior and an operable aft boarding door. Walking, collisions, source inspection, automatic doorway
frame handoff and panoramic cockpit entry/exit share the existing runtime. The observation scene
is the existing Three/R3F navigation interface; it does not replace the world.

## Minimal desktop run

Use Node >=22.18. From the repository:

```sh
cd client
npm ci
npm run dev
```

Open the printed URL. Start outside; **WASD** walks. Approach the banded mineral
outcrop west of the ship or the purple plate colony southwest; **E** inspects,
**Escape** cancels. Walk around the hull to the wide aft doorway, north through
cargo, then around the cabin crate on its starboard side and forward through the
partition to the chair. **E / Use cockpit** opens panoramic observation. Use its labelled controls;
**Exit cockpit** returns standing in one action. To fly, first return to the aft
threshold inside, close the door with **E**, and re-enter the cockpit. **Take off**
starts the six-second automatic ascent; arrows and signed throttle control flying
mode. **Land** requires a scanned supported body, clear site, altitude within
0.15 body radii and full relative speed <=20 m/s. After automatic touchdown you
stand in the matching ship interior; open the door to walk onto that site's
surface. During flight only the cabin is reachable; opening the door is blocked.

For a built run: `npm run build && npm run preview`. The default built `/` has the
same gameplay. `/?scene=radar` isolates legacy navigation. Development-only
`/?powerFixture=1` exposes cockpit outage/restoration: blackout returns seated;
restoration stays seated until **E**; **Stand up / Escape** releases the chair.

## Repeatable acceptance

```sh
npm test
npm run build
npx playwright install --with-deps chromium
npm run test:browser -- --project=cockpit
```

`COCKPIT-1` covers ownership/reservation, normal exit, blackout/restoration and
grounded ship/scanner time continuity. `SLICE-1` is one uninterrupted journey through
the **built production `/`**: outdoor spawn → mineral and biological source
inspection → aft doorway → cabin/cockpit → panoramic observation → standing → outside.
Each repeats in a fresh browser context. The original artwork is cached as
fixed-resolution sprites by `topDownSprites.tsx`; the same SVG adapter moves
them without changing gameplay frames or footprints. Inputs are actual Playwright keyboard/
mouse events; DOM attributes are read-only observations. No position, camera or
simulation setters are exposed. Fixed ticks drive movement and five simulated
seconds settle the follow camera before captures.

Both handoffs measure a 0.04 m step and <3 pixel avatar motion, changing frame
exactly once through each doorway crossing. Source IDs, kind, site, frame and
coordinates match before/after; the original SVG stays connected across radar
mounting. Existing unit suites independently verify rotated transforms, collision,
ship relocation and detached location snapshots. The normal Navigation client CI
also runs legacy desktop/deterministic/production radar checks, approved navigation
comparisons, negative mutations, repeat visuals and baseline approval.

Seven original slice checkpoints make the presentation reviewable: outdoor spawn,
mineral inspection, exterior with simultaneous exposed Scout interior, standing
cockpit return, return outdoors, grounded Vesper horizon and reloaded outdoors. Replays use the repository's unchanged
`compareImages` policy, without masks or tolerance changes. A comparison of the
wrong checkpoint must fail. These are review evidence/candidates; they do not
promote or alter approved navigation reference PNGs. Results, original captures,
measurements, visual-review verdict and limitations live in the
[#767 report](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/reports/issue-767/README.md); cockpit evidence lives in the
[#766 report](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/reports/issue-766/README.md). Review is explicitly by the same
implementing agent in the active chat, with actual browser evidence; no separate
reviewer or independent execution is claimed.

## Shared foundation used by gathering #757

| Need | Existing owner / integration surface | Gathering integration |
| --- | --- | --- |
| Player movement, collisions and camera | `topDownRuntime.ts`, `topDownInteraction.ts`, `TopDownView.tsx` | Same world and input adapter |
| Stable source identity | `planetarySite.ts`: `source:landing:mineral:01` and `source:landing:biology:01`, `site:illustrated-landing:v1` | Versioned gram quantities and depletion in `resourceSession.ts` |
| Source selection and interaction | `requestInteraction` / `cancelInteraction`, reach tests, stable target ID | Tool action with capacity/success feedback and interruption semantics |
| Exact spatial locations | `capturePlayerLocation` / `copyPlayerLocation` retain split cells, offsets, facing and frame | Validated durable local save envelope; atomic with inventory/depletion |
| Ship-local / planet-fixed continuity | `crossScoutEntry`, `convertAnchor`; cockpit seat stays ship-local | Existing frame handoff preserved, payload counted once aboard |

**Gathering (#757):** Equip the gathering tool beside Field inventory, approach either
source and use **E / Gather**. It collects up to 1 kg/s directly into the player's
10 kg / 12-slot unified inventory. Movement, Escape or stowing the tool stops it;
unfinished extraction work is saved per source. Weight and remaining source
mass are shown in kg; there is no volume limit. Completed transfers, source depletion, capacities
and frame-relative locations save together in this browser; reload never resumes
gathering automatically. See [the resource contract](../specifications/inventory/resource-inventory-and-gathering.md)
for the catalog, transaction and interruption details. The multi-inventory
ledger foundation (#783) preserves this journey and mining behavior; schema v4
enables the identified 50 kg Scout Resource Container domain (#784), with
its playable E/Use deposit/withdraw panel (#785). Schema v5 adds trusted count-item definitions and exact atomic add/remove (#786),
with count/mass/shared-slot presentation in Field inventory. The production item
catalog remains empty pending approved content. Schema v6 adds the [active survival clock and HUD](browser-survival.md), 200 HP, pause/background handling and launch-only offline fatigue recovery (#787). Existing v1–v5 saves migrate losslessly under the same key.

**Unsupported future features:** loot/machine transfers; actual Core power; Fabricator recipes or
production; multiplayer/backend authority and reconnect; ship damage/destruction;
full planetary generation. Visible Core/Fabricator objects are inspection
placeholders; the Resource Container supports confirmed gram transfers. Gathering reuses this same world and resource-source IDs, with
integer grams and atomic local persistence; no independent scene was added.

The panoramic cockpit and 2D world share one live `ScoutLocation` (#838).
Fresh runs remain grounded on Vesper. `ResourceSession.transitionScout` provides
revision-bound, powered-owner-seat actions for grounded → taking-off → flying →
landing → grounded. Landing resolves validated body-fixed coordinates to a deterministic planet/moon
site (#842), restoring actual original Vesper depletion only in its known region.
Generated regions are sparse and empty. Landing trajectories/controls remain future
work; production Take off and manual flight are delivered (#841); `/?scene=radar` is still an isolated free-flight fixture.
While airborne, the ship frame has no planet parent: exterior drawing, collision,
interaction and doorway conversion are unavailable. The same ship-local player,
interior and stores remain usable; the locked aft exit explains how to leave.
Schema v11 atomically saves visited surface sites, physical target/departure address, split ship pose, lifecycle/maneuver, scanner cadence,
contacts/selection, player location and the resource ledger. Versions 1–10 migrate losslessly; inconsistent flight snapshots retain their original
bytes and stop writes. Reload restores standing inside the ship, with no active
cockpit reservation. Observation direction/FOV stay session-local and survive
lifecycle actions and cockpit exits; they are not ship authority or a durable save.
Synthetic desktop input and
SwiftShader WebGL qualify the existing cloud path; physical input, hardware GPU,
mobile/touch, M1/Metal and native performance are unverified separately.

**Container loop (#785):** Mine material, enter through the aft entry and approach
the starboard Resource Container. Use E, enter positive integer grams, review
deposit/withdrawal and confirm. Escape/Close/focus loss cancels only the draft;
committed amounts survive exiting and reload. The built storage browser scenarios
join the existing cockpit project and retain panel/full/error captures.

## Viewport and HUD (#803)

The default production `/` and the isolated `/?scene=top-down` fixture render the
world edge to edge in a `100dvh` stage. There is no outer page padding or separate
header/footer space. The accessible scene title remains available to screen
readers. `TopDownScene` observes its actual SVG size and expands the reference
1200×640 view symmetrically to match the viewport aspect ratio, preserving uniform
world scale and the overhead camera. Resizing reveals more world along one axis
rather than stretching or cropping the reference scene; SVG screen transforms
remain authoritative at any device pixel ratio.

Survival/pause/help is anchored top left with compact labelled Health (200 HP),
Hunger and Fatigue meters. Low health, hunger, fatigue, exhaustion and terminal
conditions remain explicit; pausing does not replace condition warnings.
Top right retains carried kg / 10 kg, shared slots / 12 and the gathering tool
control. **Field inventory / I** opens a utility panel listing every raw type and
all carried count-item stacks with their exact mass/slots. Escape closes that
panel first and returns focus to its trigger. Menus do not pause active time.
Help is a keyboard-accessible dialog; P / Pause retains existing clock behavior.

The bottom HUD shows the eligible nearby E action, concise feedback and key hints.
No nearby target means no disabled action. Depleted/full sources explain the
actual weight/slot restriction without advertising Gather. Active gathering adds
source identity/remaining kg, exact extraction ticks, rate and capacity; no
permanent mining diagnostics remain. Pointer interception stays within visible
HUD bounds. Focused utility/dialog controls release walking and interrupt mining;
E/WASD inside them cannot reach gameplay. Existing resize/blur/visibility cleanup,
storage top-layer dialog and scene coordinates remain authoritative.

`tests/viewport.spec.ts` covers the built default route at 960×600, 1280×720 and
1920×1080, HUD bounds/non-overlap, no page scrolling, uniform full-edge projection,
focused controls versus walking, pause/resume, inventory/help/Escape isolation,
resize, DPR 2 and the dev fixture. Repeated originals use the existing pixel
policy; an intentional inset-stage mutation must fail. Captures remain review
candidates, not approved navigation baselines. The existing gathering, count-item,
storage, survival and cockpit journeys cover domain adapter continuity.
See [#827 evidence](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/reports/issue-827/README.md).

### Universal ship-up orientation

The active ship's bow always points to the top of the 2D screen, whether the
character is outdoors, aboard, inspecting, gathering, paused, or returning from
the cockpit. `worldToView` rotates planet-axis relative positions by the inverse
ship heading; ship fixtures therefore render at zero angle. Terrain, player
facing and selection cues use the same basis. `viewToWorld` inversely maps
screen-direction W/A/S/D into the existing physical movement/collision adapter.
This is a presentation rule for every heading, not a change to the authored site
or saved physical orientation. Frame handoff does not change the camera basis.
The panoramic cockpit uses inertial observation; the independent orthographic flight fixture keeps its existing orientation controls.
