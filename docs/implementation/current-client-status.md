---
title: "Current browser implementation and contract routing"
domain: "implementation"
status: implementation-record
---

# Current browser implementation and contract routing

For the current cross-project capability and integration summary, start with [delivery status](../STATUS.md). This page retains browser source ownership and predecessor context; it is not the backend delivery ledger.

> **Navigation redesign (2026-12-08):** This guide records the existing browser implementation or retained integration contract. The future 3D celestial world view and physically funded takeoff-to-orbit, orbital insertion, landing and programmed maneuver target are in [navigation design](../specifications/navigation/navigation-design.md). Current scripted assists, manual controls and infinite-energy flight are predecessor behavior, not approved future flight mechanics. No implementation status is changed by the redesign.

**Shipped client (#1219):** on a computer, every address opens the online game, which requires a sign-in and a Core
[set in the build](../architecture/backend/backend-b1-configuration.md#client-build-for-online-play). The start screen
([`OnlinePlay.tsx`](../../client/src/online/OnlinePlay.tsx)) also leads to Settings, Credits and the About page. The [sign-in screens](../architecture/backend/client-migration-contract.md#sign-in-screens-1402)
are in `client/src/authPreview`, and the draft policies at `/terms` and `/privacy` in `client/policies`. The build fails if the local game gets into it. The local
game that the rest of this page calls the default, normal or production route is a development and test build with its
own entry in [`tests/offline`](../../client/tests/offline/main.tsx).

**Menu look (#1415):** [`client/src/menu`](../../client/src/menu/MenuLayout.tsx) holds the layout, sections and entries of the
[Deep Space menu](../specifications/experience/player-experience.md#deep-space-online-menu-owner-approved-target-2026-12-28).
[`backgrounds.ts`](../../client/src/menu/backgrounds.ts) is the one owner of the three approved pictures. A page loads only its own picture
and keeps working on a dark color without it. Before Core has answered, a page loads none. [`Authentication.tsx`](../../client/src/authPreview/Authentication.tsx)
has the screens without a session (#1416) for the game and the account preview, and [`useAccount.ts`](../../client/src/authPreview/useAccount.ts) their state.
After the sign-in, [`OnlinePlay.tsx`](../../client/src/online/OnlinePlay.tsx) opens the lobby (#1417). Only **Enter the world** opens a
connection. A player without access reads the reason there and can check again or ask for the verification email. Every way out of the
world leads back to the lobby, which asks Core for the session again. [`AccountPage.tsx`](../../client/src/authPreview/AccountPage.tsx) (#1418) has
the parts Profile, Security, Connected accounts and Delete account, for the game and the account preview. Core tells the client neither the
email address nor whether a password or Google is linked, so the page says that instead of guessing.
Settings and Credits (#1419) are pages too, open to everyone. [`OnlineSettings`](../../client/src/PlayerSettings.tsx) has the parts
Graphics, Audio, Controls, Accessibility and General, and the world shows the same parts in a dialog. The local test game keeps its own menu (`MenuScreen.tsx`).
Both show the approved [logo](../../art/references/branding.md) (#1433) through [`Logo.tsx`](../../client/src/ui/Logo.tsx): the whole one, or the wide one in a window that is less than 900 px high. On the sign-in pages it stands over the middle of the box.
Hosting keeps files below `/assets/` for a year, so a changed picture needs a new name. `npm run test:browser:menu` checks
the built menu without Core, with answers that the [test](../../client/tests/menu/core.ts) gives itself. Its
[list of pages](../../client/tests/menu/screens.ts) holds every page and the errors that a player can meet (#1420). Each one is checked from
390×844 (a narrow desktop window, since phones get the page below) to 3840×2160 at 100%, 115% and 125%, and compared with a [reference](../../client/tests/menu-baselines/README.md) that waits for the owner's
review. A new page of the menu belongs in that list. The daily client workflow runs these checks.

**Phones and tablets (#1478):** [`main.tsx`](../../client/src/main.tsx) asks [`device.ts`](../../client/src/deviceGuard/device.ts) for the kind of device before
it loads anything else. A phone or tablet gets [`DeviceGuard.tsx`](../../client/src/deviceGuard/DeviceGuard.tsx), the
[welcome page](../specifications/experience/player-experience.md#phones-and-tablets-owner-approved-2026-12-29) with the countdown from
[`countdown.ts`](../../client/src/deviceGuard/countdown.ts), and never downloads the game. A computer gets [`Game.tsx`](../../client/src/Game.tsx). `main.tsx` also
imports the shared styles first, because the game's own styles must come after them. `deviceGuard.test.ts` checks the
devices and the countdown, and `tests/device-guard.spec.ts` the built page, as part of `npm run test:browser:menu`. These are emulated devices in Chromium. No
real phone or tablet, Safari or Firefox has been checked. Mobile gameplay is not delivered.

**Online client (#1217):** `client/src/online` owns the shared world.
It uses the shared [message codec](../../core/src/gameplay-network/protocol.ts) and [walking step](../../core/src/movement/step.ts)
and draws snapshots with the existing Scout and surface art. Core decides every position, door and outcome. The page predicts only its
own walk, draws others 150 ms in the past and stops all input while the connection is down. It never reads or writes a
local expedition. Right-click walks to a spot, and a click on a wall or another solid thing without actions walks to the nearest place beside it that can be reached (#1487). A right-click on a
door, a machine, the stasis pod, an outcrop, dropped belongings or another person opens a menu instead (#1493). [`objects.ts`](../../client/src/online/objects.ts) decides what was hit and what it offers, and
[`objectCommands.ts`](../../client/src/online/objectCommands.ts) lets Core walk the character there and then does the chosen action once, through the same code as E. A dashed line shows
the turns that Core still has ahead, with a diamond at its end and a faint cross at a chosen spot that is inside something solid. [Two built browsers](../../core/README.md#checks) check this against the compiled Core. Everything else that the page offers is described under [online panels](#online-ship-and-inventory-panels).

Celestial art (#906) adds deterministic triangular surface facets and distinct
planet, moon, asteroid and stellar palettes to the existing panoramic optical
sky. `bodyPalette.ts` shares the illustrated terrain pigments. Physical spherical
silhouettes, positions, angular sizes, depth and scanner-gated overlays retain
their existing owners. Screen-size shading fades continuously to the existing
energy-limited unresolved representation; the sky still uses one quad/draw.
The live session publication enables the Moon’s geological v2 polar ice;
legacy v1 and generic catalogs keep their original material classification.
Gas and atmospheric effects remain unsupported rather than inferred from names.
Stellar limb emission stays inside the physical disk. See the [art checks](../../client/README.md#celestial-art-906).

Planetary exploration V1 (#847–#853) delivers versioned canonical geology,
continuous illustrated regional walking, mineral deposits, deliberate landmarks/marks
and schema-v13 sparse persistence in the React/TypeScript browser.
[Combined acceptance and current limits](../engineering/browser-planetary-qa.md) cover #854.
Production cockpit presentation is panoramic; `/?scene=radar` is an isolated
orthographic engineering fixture. Historical Rust systems do not establish
browser delivery. Climate simulation, ecology, underground, water, procedural resource types,
a full planetary chart and multiplayer remain deferred.

See the [active browser launch/landing contract](browser-launch-landing.md) for the delivered
production loop, supported sample sites, safety/save boundaries and QA coverage.

> **Shared UI foundation (#826), compact 2D HUD (#827) and panoramic styling (#828):** the [Expedition Interface HUD/equipment style guide](../specifications/experience/hud-ui-style-guide.md) specifies the shared industrial/projected visual system. Scoped tokens and typed primitives now have a development-only light/dark gallery (`client/src/ui`, `tests/ui.html`); the production 2D HUD now consumes its tokens, meters, progress, inventory utility and help dialog. Production panoramic instruments now consume the shared control, utility-panel and dialog skins, with opaque readouts and warning summaries inside help; compact survival/help/pause remain available in the cockpit. The storage dialog uses the shared industrial shell (#829), and cross-view focus/feedback uses shared priority and Escape owners (#830). The deterministic gallery and cross-view screenshot matrix (#831) extend existing Playwright coverage; see the [verification guide](../../client/README.md#cross-view-expedition-interface-visual-regression-831). See [#828 evidence](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/reports/issue-828/README.md). No new gameplay mechanics follow from the style approval.

> **Panoramic cockpit (#815):** Default `/` opens shared panoramic observation at the Scout desk, with authorized takeoff, manual flight and assisted landing. The isolated `/?scene=radar` keeps the orthographic free-flight engineering fixture. See [the delivered integration](../../client/README.md#cockpit-gameplay-766).

The [full 2D migration register](../decisions/2d-migration-register.md) classifies every documentation file, maps historical 3D concepts onto active 2D design, and identifies the unfinished browser adapters.

Geology-driven mineral deposits (#851) join authored starting sources on geological v2 bodies, with bounded candidates, source-bound fractional work and atomic counted depletion across eviction and reload. See [deposit contracts](browser-planet-surface.md#geology-driven-mineral-deposits-851).

Checked against `client/src` on 2026-11-15. The default `/` is the playable
React/TypeScript 2D Scout/planet world. The 3D panoramic scene opens at its cockpit and shares the grounded Scout / Vesper surface
anchor with the 2D world. Authorized pilots can close the aft door and start an uncancellable six-second takeoff, then steer and use signed thrust in the same panoramic scene (#841). Deterministic planet/moon surface mapping and durable local sites are delivered (#842); the saved speed-gated landing trajectory and automatic touchdown are delivered (#843); the production Land control, live admission/progress readout and automatic return to the matching 2D ship interior are delivered (#844).

Start with the [playable journey](playable-2d-foundation.md),
[client setup and verification](../../client/README.md), and
[active architecture owners](../architecture/client/technical-architecture.md#active-browser-world-and-navigation).
The [docs index](../README.md) includes both approved designs and historical contracts;
an issue closure or native implementation note does not establish browser delivery.


Fresh expeditions store whole deposit counts and retain source-bound partial work. The [provisional R1 playtest catalog](../specifications/inventory/unified-item-inventory.md#gathering-and-construction) enables a small utility locker, counted suit repair and one gathering tool upgrade through normal New Journey. The locker mounts at a marked position, accepts carried items, assembles on the foreground clock and opens a separate counted storage dialog after clearance. Repairs retain paid ticks, exact HP and suit identity. Tool upgrades preserve accrued work. Legacy conversion, general blueprint placement and ship-module commissioning retain their own boundaries.

## Code-checked reconciliation

All source paths below are relative to `client/src/`. “Approved future” records
requirements, not playable behavior. “Decision pending” identifies missing rules.

| System | Browser-delivered evidence | Approved future / decision pending / legacy boundary |
| --- | --- | --- |
| 2D navigation and cockpit | `topDownRuntime.ts`, `topDownTraversal.ts`, `cockpit.ts`, `TopDownView.tsx`: continuous walking, collision, doorway frames, owner chair, panoramic entry/exit, session-local observation persistence; `scoutLocation.ts` binds world frames and radar physical state; `navigationRuntime.ts` continues time/scans while grounded | Local power fixture is not Core power. Explicit lifecycle endpoints and ship/scanner saves are delivered (#838); airborne interior detaches the exterior. The aft boarding door is a real E/mouse interaction with a saved v10 open/closed state, matching collision/art and flight lock (#839). Launch requires a live authorized powered seat, a validated grounded site, all occupants aboard, a closed door and no conflicting work/maneuver. The deterministic uncancellable 360-tick takeoff trajectory is delivered (#840), including thrust/mass feasibility, swept admission and validated save/resume; production Take off admission/progress and flying-only controls are wired (#841). `landing.ts` adds scanner-gated <=20 m/s full surface-relative admission, bounded dynamic descent and automatic validated touchdown (#843); production landing HUD/command presentation and verified-touchdown interior handoff are delivered (#844). The world owns the only clock, including held cockpit steering; exit to the detached 2D interior preserves flight and selected throttle. [Cockpit/reconnect contract](../specifications/navigation/cockpit-navigation-and-reconnect.md) separates future authority |
| Field exploration | `exploration.ts`, `ExplorationHud.tsx`: nearby geological inspection, deliberate named marks, projected non-color cues and bounded local Scout walking estimates (#852) | Marks/notes and bounded physical visit history persist atomically in v13 (#853); the walking fix retains session-local uncertainty. No omniscient map, remote discovery, scanner or autopilot. Reload away from the Scout loses its fix. E07 manufactured markers are separate from free notes, persist on the surface and provide local direction/range within 384 m. |
| Mining | Fresh journeys gather whole catalog items from finite counted deposits; accrued partial work remains source-bound | [R1 gathering](../specifications/inventory/unified-item-inventory.md#gathering-and-construction) owns quantities and provisional work rates; server depletion writes are B4.3 |
| Inventory | Fresh R1 journeys use integer stacks, unique items, trusted unit mass and 10 kg / 12 shared slots | [R1 playtest](../specifications/inventory/unified-item-inventory.md#fresh-browser-inventory-playtest) owns the catalog and boundaries. Earlier saves retain predecessor paths; no conversion is implied |
| Ship storage | [Fresh R1 browser cargo](../specifications/inventory/unified-item-inventory.md#fresh-browser-inventory-playtest) uses whole-item stacks and unique gear in twelve shared slots with a 50 kg limit | Atomic expedition writes cover both endpoints. Inspect opens Scout Storage alone. Transfers frame Your Inventory separately and recheck reach, revision, available items and capacity before saving. Fresh machine sourcing follows R1; predecessor buffers are limited to earlier saves |
| Suits | `equipment.ts`: persistent basic suit and nine module definitions, exact HP, ownership/mass validation, starter and legacy-migration grant; schema v18 terminal generation reset (#914). `scoutEquipment.ts` adds ship-only atomic equip/install/transfer and independent 4-suit/12-module compartments at the cargo cabinet (#915). Equipment/storage UI and contextual hazard HUD delivered (#920) | [Approved tierless suits and hazard design](../specifications/characters/spacesuit-and-hazards.md): starter identities delivered; recipes and ship-only switching delivered; proportional wear and safe boundaries approved in #913; environment queries delivered (#916); live proportional wear delivered (#917); Gear Bench delivered (#918); spacesuit repair delivered (#919); equipment/HUD delivered (#920); scanner environment and equipment assessment delivered (#921); combined expedition verification tracked by #922 |
| Hazards and health | `survival.ts` provides 200 HP and terminal local-run state; `hazards.ts` adds exact temperature, radiation/poison exposure and 1,000 HP module budgets via schema-v11 atomic saves | [Browser hazard domain](browser-hazards.md) has a live physical-frame/equipment bridge (#917); `planetEnvironment.ts` supplies versioned local queries/body summaries (#916), with safe-start override and saved publication binding. Live exposure/proportional wear is delivered by #917; unspecified categories remain pending |
| Core | Fresh R1 journeys use five nonstacked fuel positions, counted items with J/item, funded conversion and exact stored energy | [R1 Core](../specifications/inventory/unified-item-inventory.md#energy-core) and [counted machine playtest](../specifications/inventory/unified-item-inventory.md#1102-browser-machine-playtest) govern fresh journeys. Older per-gram conversion and prototype propulsion are predecessor behavior; live integration is B4.4/B4.5 |
| Fabricator | Fresh R1 jobs source whole ingredients directly from carried inventory and ship containers; committed output uses a tray | [R1 machine contract](../specifications/inventory/unified-item-inventory.md#fabricator-and-gear-crafting-bench) owns crafting and the Gear Bench. Live transactions are B4.4 |
| Survival | [Browser survival](browser-survival.md): active hunger/fatigue, starvation, passive regen, offline fatigue, persisted HUD and explicit terminal reset | Historical Rust survival implementations are legacy-only; suit/hazard requirements govern future 2D work |
| Multiplayer | Normal browser gameplay remains local; the B8 account preview is opt-in and does not admit a player into the universe | Internal Core lifecycle, persistence and simulation services exist. B6–B8 deliver admission, transport and client migration; see [delivery status](../STATUS.md#backend) |
| Universe | `sampleUniverse.ts`, `scanner.ts`, `contact.ts`: illustrative radar catalog, scanning, conservative contact; `planetarySite.ts`: original authored site; `surfaceSite.ts`: deterministic sparse planet/moon patches, tangent frames, clearance and saved local site state | [Versioned canonical surface and P02 geology](browser-planet-surface.md) are delivered (#847/#848): deterministic provinces/relief, swept slope collision, landing footprints, body-wide revision binding and bounded physical ground preview. Continuous regional walking and bounded baseline streaming are delivered by `regionStream.ts` and the chart handoff in `topDownRuntime.ts` (#849). Scientific catalogs, travel/opening narrative and full universe integration remain future browser work; native catalog claims are historical |
| Ship damage | `contact.ts` supplies terminal whole-ship flight impacts; `TopDownView.tsx` and `topDownRuntime.ts` expose terminal status and block walking/interaction without a landed site (#844) | [Approved 2D damage](../specifications/navigation/cockpit-navigation-and-reconnect.md#current-ship-damage-scope-simplification) is **ship-wide**. Localized room/module damage is legacy/deferred, never silently restored. [D2](../specifications/characters/loot-wreck-recovery-d2.md) defines the future persistent wreck and recovery contract |

## Online ship and inventory panels

[#1218](https://github.com/mr-exception/salimon/issues/1218) moves the panels to the live server. The shipped client
opens the online versions. The local panels and saves exist only in the development and test build.

The owner-approved [chamfered equipment presentation direction](../specifications/experience/hud-ui-style-guide.md#owner-approved-stasis-pod-reference-and-shared-layout-direction-2026-12-29) is a visual refactor without new requests. Its [shared frames and controls](../specifications/experience/hud-ui-style-guide.md#industrial-panel-primitives-1436) are delivered, so every equipment dialog below has the chamfered shell and buttons. The Stasis Pod has its [approved two-column layout](../specifications/experience/hud-ui-style-guide.md#stasis-pod-layout-1437), and its repair and upgrade section is shared with the Energy Core, the cockpit and Scout Storage. Stasis Transfer has its [own code and the received offer side by side](../specifications/experience/hud-ui-style-guide.md#stasis-transfer-layout-1446). The equipment panel shows everything carried as a grid of icons beside the equipped suit, its two module slots and the conditions outside, in its [own two-column layout](../specifications/experience/hud-ui-style-guide.md#equipment-and-carried-inventory-layout-1438). The Scout cockpit has its [instruments around the world view](../specifications/experience/hud-ui-style-guide.md#scout-cockpit-layout-1447). Scout Storage and the Utility locker have their [side-by-side lists](../specifications/experience/hud-ui-style-guide.md#storage-and-locker-layout-1439). The Fabricator shows its job and recipes [beside what is carried and in ship storage](../specifications/experience/hud-ui-style-guide.md#fabricator-layout-1443). The Gear Crafting Bench does the same with [one tab each for crafting, repair and the tool upgrade](../specifications/experience/hud-ui-style-guide.md#gear-crafting-bench-layout-1448). The Energy Core shows its reserve and five fuel positions [beside what is carried and its service](../specifications/experience/hud-ui-style-guide.md#energy-core-layout-1440). Trade shows [both offers side by side](../specifications/experience/hud-ui-style-guide.md#trade-layout-1442), above the player's inventory. Dropped belongings shows [the containers beside what is carried](../specifications/experience/hud-ui-style-guide.md#dropped-belongings-layout-1441). The world HUD, help, settings and leaving have their [compact surfaces and overlays](../specifications/experience/hud-ui-style-guide.md#world-hud-and-overlays-1445). The table below remains the live functional inventory; the local gram-transfer panel, panoramic sensor and jump-drive fixture are not online redesign targets.

- [`online/OnlineControls.tsx`](../../client/src/online/OnlineControls.tsx) offers what is in reach. **E** uses the
  nearest thing, and every other one has a button. [`online/uses.ts`](../../client/src/online/uses.ts) finds them with
  Core's published distances, and Core checks each use again.
- [`online/OnlineHud.tsx`](../../client/src/online/OnlineHud.tsx) shows health, hunger, fatigue, the carried weight and slots and the gathering tool
  from the latest snapshot. Its **Items** list has **Eat**, which works anywhere. **I** opens the equipment panel.
- Gathering takes a carried tool in hand by itself. Without one, nothing is asked and a message says where to get one. Core does the work and hands over each whole item.
- [`online/panelServer.ts`](../../client/src/online/panelServer.ts) is all that the panels need from the gameplay
  connection of [#1217](https://github.com/mr-exception/salimon/issues/1217).
- [`online/shipRequests.ts`](../../client/src/online/shipRequests.ts) sends one request at a time with the revisions
  that the player saw. A panel shows a result only after a snapshot holds it. A request without an answer is asked
  again with the same operation ID after a reconnect, so it settles once. Nothing is sent for another character.
- Core's receipts give no reason for a refusal. A panel explains what it can check with the shared rules before it
  asks, and otherwise says whether the contents changed first.

| Panel | Server requests |
| --- | --- |
| [Scout Storage](../../client/src/online/OnlineStoragePanel.tsx) | `move-items`, `move-gear`, and `upgrade-module` for the storage |
| [Utility locker](../../client/src/online/OnlineLockerPanel.tsx) | `plan-locker`, `supply-locker`, `cancel-locker`, then `move-items` and `move-gear` |
| [Energy Core](../../client/src/online/OnlineCorePanel.tsx) | `load-fuel`, `take-fuel`, and `repair-module` and `upgrade-module` for the Core |
| [Fabricator](../../client/src/online/OnlineFabricatorPanel.tsx) | `start-job`, `claim-output` |
| [Gear Crafting Bench](../../client/src/online/OnlineBenchPanel.tsx) | `start-job`, `repair-suit`, `claim-output`, `upgrade-tool` |
| [Equipment](../../client/src/online/OnlineEquipmentPanel.tsx) | `place-gear`, `switch-suit`, `drop-items`, `drop-gear`, `eat` |
| [Dropped belongings](../../client/src/online/OnlineLootPanel.tsx) | `take-loot`, `take-loot-gear` |
| [Scout cockpit](../../client/src/online/OnlineCockpitPanel.tsx) | `forecast-flight`, `start-flight`, `cancel-flight`, `forecast-free`, `start-free`, `queue-free`, `drop-queued`, `resume-queue`, `interact` for the pilot chair, consent and stabilizer programs, `send-stabilizer`, `take-stabilizer`, and `repair-module` and `upgrade-module` for the thrusters |
| [Stasis pod](../../client/src/online/OnlinePodPanel.tsx) | `interact` to enter, `confirm-claim` and `cancel-claim` for someone else's pod, `unassign-pod`, `confirm-unassign` and `cancel-unassign`, `prepare-logout`, `confirm-logout`, `cancel-logout`, `submit-transfer`, `confirm-transfer-death`, and `repair-module` and `upgrade-module` for the pod |
| [Stasis transfer](../../client/src/online/OnlineTransferPanel.tsx) | `issue-transfer-code`, `revoke-transfer-code`, `review-transfer`, `commit-transfer` |
| [Trade](../../client/src/online/OnlineTradePanel.tsx) | `invite-trade`, `accept-trade`, `offer-trade`, `confirm-trade`, `cancel-trade` |
| [Field notebook](../../client/src/online/OnlineNotebookPanel.tsx) | `record-mark`, `deploy-marker`, `rename-marker`, `read-notebook`, `follow-marker` |
| World and inventory | `interact` for doors and gathering, `eat`, `leave` |

[Sound and music](../specifications/experience/audio-and-atmosphere.md#online-sound) follow the snapshots and the
answers of Core. Settings has the volumes, also on the start screen.

[First-use tips and the help window](../specifications/experience/player-experience.md#online-guidance) have their own
online topics and progress.

Dropped belongings shows what lies within reach beside what the character carries, with the grade and the time left of each container
([`lifetime.ts`](../../client/src/online/lifetime.ts)), or of the wreck that they lie in. Inside a wreck the nearby interaction shows the same.

The Trade window opens next to another character that Core lets the player trade with, and from the menu while a trade or a request is open.
Characters have no public name, so the window tells them apart by their direction on the screen. It shows both offers as Core has them, who
confirmed them, the player's own load after the trade, and whose load would be too full. A present is named as one. A change after the player
confirmed is named too. Closing the window keeps the trade open.

The Field notebook (**M**) holds the character's notes, visited regions and field markers. Each has its own list with a search over the entries that Core gave to this character.
[`online/notebook.ts`](../../client/src/online/notebook.ts) reads each part again when a snapshot names a newer revision, and
asks for marker guidance again after a reconnect. Deploying a marker needs a confirmation. A step, a changed load, **Esc** and
a lost connection end that review without a request. Everyone nearby sees a deployed marker as "Field marker". Its name, the
notes and the guidance are only for its owner.

Gear changes in the online panel happen at once, without the local panel's second confirmation, because each can be
undone. Item transfers keep theirs. The panel also shows the stats of the character, their active effects and the conditions outside against what the worn suit stops, and says when
a destroyed suit makes its modules useless.

The condition panel shows the temperature, radiation and poison outside, also from inside a Scout on the ground, what the worn suit does against them,
and the buildup. It warns while something takes health, while exposure builds up, and when a worn module has 20% and 5% left,
and says when one is used up. A death outside names its cause.

[`online/playerStats.ts`](../../client/src/online/playerStats.ts) reads the stats of the character, their active effects and the conditions outside from the latest snapshot, by
[Core's own rules](../architecture/backend/backend-architecture.md#live-hazards). It keeps "nothing active" apart from "not known", and drops the effects while the connection is down.
The lower right of the Equipment panel shows them ([`online/StatsSection.tsx`](../../client/src/online/StatsSection.tsx), [layout](../specifications/experience/hud-ui-style-guide.md#equipment-and-carried-inventory-layout-1438)).

The cockpit asks Core for a plan before each flight program and shows its duration, energy, wear and touchdown
speed. Core flies the ship, also while the page is closed. The HUD shows the reported state, height and speed. Steering by hand and
jumps have no server rules, so the page does not offer them.

In orbit the pilot can also [fly freely](../../client/src/online/FreeFlight.tsx): turn the bow, burn Ahead or Reverse at 1 to 100 %, coast, reach a velocity, brake or match a
target, and return to the default orbit, within the [approved values](../specifications/navigation/flight-physics-and-power.md#free-flight-approved-2026-12-28).
Directions and speeds are entered along named axes, seen from the orbit, the planet or a ship, wreck or station that the scanner shows. The form shows the present velocity
and bow along the same axes. Core forecasts each program first, and only then the pilot can start it now, after the queue or at a time.
A forecast is dropped when the form, the queue or the flight changes, when its target leaves the scanner, or a minute after its start has passed.
The flight queue shows the running program, the next ones, why the queue waits and how the last programs ended, as Core reports them. Times follow Core's clock.
An interrupted program can be prepared again for what was left of it, and starts only after a new forecast. The HUD says when the queue waits for its owner.

Before a landing the pilot chooses the site that the Scout left, its home site or another place. A click on the globe, the S key
or typed coordinates name a place. The starting area lies at 0, 0, and the poles are the cold places of the planet. The panel shows
the published conditions there, and Core says why it refuses unsuitable ground. The view of the ground follows the character to any site:
[`world.ts`](../../client/src/online/world.ts) converts Core's positions into the axes of the
[ground there](../architecture/backend/backend-architecture.md#ground-outside-the-starting-zone).

In orbit the pilot can also choose a flying Scout that the scanner found and meet it. The panel says why Core refuses one.
From the waiting place beside it the pilot can dock, once the other owner has pressed "Allow docking" in their own cockpit. Two docked Scouts are drawn as one
interior. Beside the aft opening the prompts offer both doors, and with both open the character walks across. The cockpit view shows
the pair aft to aft, without a drawn port. In free flight it still draws the bow along the main thrust, so a Scout seems to turn when it docks. Either owner can undock when both doors are closed. The station is a target like another ship and is drawn as a
turning square hall. Docked there, its hall and all Scouts at its ports are drawn as one interior, and the character walks from one Scout through the hall into another. A port without a Scout is shut. A Scout that turns freely only offers to stop that first.

**Several planets ([#1535](https://github.com/mr-exception/salimon/issues/1535)):** the page carries the published documents of all four
[approved planets](../specifications/universe/canonical-planet-generation.md#approved-starting-planets-2027-01-01) in
[`worlds.ts`](../../client/src/online/worlds.ts) and has no default one. The `catalogRevision` of each snapshot chooses the planet, and everything
that depends on it comes from there: ground, sky, climate, walking limit, collision, gravity, orbit, landing sites, scanner names and the station, which only the first planet has.
An unknown revision, a body, a frame or a station that does not belong to the planet stops the page with the notice about another version.
When a Stasis Transfer leads to another planet, the page drops the predicted walk, the picture between two snapshots, the picked
object, the open flight plan and the caches of the chart and the notebook. A snapshot of the old planet that arrives late is ignored.
The chart shows only marks of the present planet. The notebook keeps all and says which lie on another planet. The climate of a far planet
is that of its published document: mild around the 16 sites and the modelled cold beyond.
[Two journeys](../../client/tests/online-planets.spec.ts) play this against the compiled Core.

The abandoned Scout that circles the planet is a target too, named "Wreck in orbit". Beside it the cockpit view draws its dark hull as it turns, and the texts say that nobody has to allow anything.
Docked, it is the darkened half of the shared interior, and its opening has no door to use.

The [stabilizer controls](../../client/src/online/StabilizerControls.tsx) stand below the flight programs. They hold the consent for the own hull, and beside another
Scout they send units, choose what these do and take them back. The unit in the best condition goes first, to the first free place. On a wreck they also list what others left there, for anyone to take. The world view does not draw the units.

### Online cockpit view

Taking the pilot chair of a powered Scout opens the [approved world view](../specifications/navigation/navigation-design.md#approved-n1--interactive-world-view)
instead of the local game's older panoramic view. It has its own camera, which orbits, pans, zooms and focuses, and it
never commands the Scout. The scanner or chart stands on its left and the flight programs on its right, or both share one side with tabs where the window is narrow.

- **What it shows:** the Scout at the position and heading that Core reports, and what its
  [scanner](../architecture/backend/backend-architecture.md#live-scanner) found. The planet and the star appear after their first pulse and move as published.
  Ships and wrecks stay where the latest pulse found them, with the time since then. A flying Scout
  within sight is shown as it is now, with its heading. Far ones are unknown objects without a speed. Where labels would cover each
  other, the picture keeps one of them and the list keeps all: the selected object first, then the own Scout, then planets, stars and the station. The star, the planet and the station stand
  where Core's own time puts them. Every snapshot carries it, so a wrong clock of the computer changes nothing.
- **Navigation chart:** a switch goes from the live scanner to the [chart](../architecture/backend/backend-architecture.md#navigation-chart)
  and back. The chart lists only the planets and stars that Core sends, draws them where they were measured and says how old that is. A body that was never measured is listed and
  not drawn. The pilot can search, select and focus, look at saved routes, and save a new one. A route is drawn as a line and flies nothing. The flight programs
  stay beside it, and a landing site can only be picked in the live view. [`chart.ts`](../../client/src/online/chart.ts) reads the chart only while it is open. Without a connection it stays as
  last seen and says so.
- **Landing site:** while the pilot chooses another place, the camera shows the planet, and a mark stands on the chosen place.
- **Paths:** the coasting path (blue) follows from the reported position and velocity under the planet's gravity. In free flight it shows
  where the Scout would go without more thrust. It is hidden during takeoff, landing, meeting and docking. The planned path (pink) is the way that Core
  foresees for the free program on the form, and its dashed part is the lap after it. The page draws the places that Core sent and computes none.
  Both go as soon as the forecast is out of date. The planet's orbit is the published one.
- **The way in and out:** one action leaves the view and the chair. Without energy the view closes, the pilot stays seated,
  and only the player can open it again. A lost connection frees the chair in Core, so the view closes on return.
  The cockpit still opens its panel first, because that is where the thrusters are repaired and upgraded.
- **Drawing:** reports from Core can arrive faster than a slow device draws, so the view draws at most one picture per
  frame, of the latest report.
- **Loading:** the renderer is a separate download that starts when an owner opens the cockpit. If it fails, or without
  WebGL, the flight programs and readings stay usable.

[`cockpitWorld.ts`](../../client/src/online/cockpitWorld.ts) turns a snapshot into the scene.
[`client/src/worldView`](../../client/src/worldView) draws it and is shared with the isolated previews.

A safe logout shows Core's estimate of how long the pod lasts before the player confirms it. If the answer to a logout
is lost, the page asks for its outcome before it enters the world again, so a logout is never undone by reconnecting.
Snapshots say which pod belongs to the character, and the condition panel warns while it has none. The
[connection](../../client/src/online/connection.ts) keeps the transfer code, which stays in memory only. Core tells a code once, so if its answer is lost, the panel asks the player to create another one. An owner who offered
the pod is warned before leaving, because the other traveler can take it at any moment. Both sides show an offer exactly as long
as the snapshots do, also after closing the panel, and say so when it ends by itself.

At [someone else's pod](../architecture/backend/backend-architecture.md#claiming-another-pod) the panel says what taking it means.
If a character sleeps in it, a second warning asks for its death. The panel can also end an assignment without taking the pod. It warns before a player gives up the own pod, and
before a sleeper dies. A player whose character died in either way learns why on return.

The [browser checks](../../client/tests/online-panels.spec.ts) run with `npm run test:browser:panels`. They use a
[sample server](../../client/tests/online-panels/sampleServer.ts) that settles requests with Core's own rules and the
shared codec. It has no reach checks, other players or database. One check opens all twelve panels at every desktop size, at 100% and 125%, with a
critical warning: everything in them can be reached, frames side by side start at one height, and the focus returns. The
[journeys](../../client/tests/online-journey.spec.ts) play the built page against the compiled Core with
`npm run test:browser:online`.

## Legacy contracts and supersession

The native Rust source, models and tools are absent from the active checkout.
The [pinned historical tree](https://github.com/mr-exception/salimon/tree/8f112bb6e6be9f813174efb47d706a8601930d04)
retains them. [Maintenance map](maintenance-map.md) routes active browser owners
first and labels the old crate map; the historical sections of the
[historical root README](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/README.md#historical-native-reference),
[architecture](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/docs/technical-architecture.md#historical-native-architecture) and
[phases](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/docs/project-phases.md#historical-native-post-baseline-prototype) remain accessible.
Historical mechanics, numbers and reports are preserved as revision-specific records.
R1 counted inventory with weight/slot limits, ship-wide damage and 200 HP hazard design take
precedence over incompatible native/earlier designs. No approved number changes here.

## Browser/cloud validation

Use Node >=22.18, `cd client`, `npm ci`, `npm test`, `npm run build`,
`npx playwright install --with-deps chromium`, and `npm run test:browser`.
The [PR Navigation client workflow](../../.github/workflows/navigation-client.yml)
runs domain tests and build/typecheck. The
[daily full workflow](../../.github/workflows/navigation-client-full.yml) runs
every browser project, including production browser smoke cases, negative
mutations and repeated visual comparisons in five parallel groups.
Scheduled/manual failures create or update a bug per failing group, with revision
and run/artifact links. The owner removed the
human baseline-approval job in PR #834; deployed-version visual review and
follow-up issues replace that gate.
Use affected suites during iteration; honor each issue's mandatory matrix.
Documentation-only changes require links/semantic checks; browser/runtime/E2E
checks are N/A when behavior is unchanged. Native/M1/Metal checks do not gate
routine 2D cloud delivery. Synthetic input and software rendering establish only
their actual context, not physical hardware performance.

Review code, criteria and actual evidence in the active implementation chat;
no independent reviewer or retired automated QA gate is required. Preserve failed
and unrun checks. The owner retains deployed-version visual review and merge authority.

The #810 perspective camera foundation is available in development fixture
`/tests/observation.html`: inertial full-sphere observation, ship-relative origin,
75°–0.1° optical zoom and session-local snapshots. It is now composed with the physical sky/HUD in the production cockpit by #815.
See the [camera API and checks](../../client/README.md#perspective-observation-camera-foundation-810).

### Physical optical sky foundation (#811)

A reusable scanner-independent `client/src/OpticalSky.tsx` now provides physical
angular sphere rendering, diffuse terminators, unresolved point spread and a
sparse deterministic starfield. `opticalSky.ts` owns split-origin subtraction and
stable near-surface ray geometry. The development-only optical fixture exercises
75°/0.1° free-space views and Vesper's shared `scoutLocation.ts` grounded anchor,
including real globe/horizon occlusion. No discovery names or actions are emitted.
Production now composes this sky with #812 scanner overlays and #815 cockpit lifecycle. See the
[client optical guide](../../client/README.md#physical-optical-sky-foundation-811)
and [local evidence](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/reports/issue-811/README.md).

### Perspective sensor overlay foundation (#812)

The separate `/tests/perspective.html` development fixture composes the optical
scene/camera with scanner-authorized markers and a searchable, paginated contact
browser. Physical line-of-sight tests suppress occluded/behind-camera/off-screen
marker hit targets; those scanned IDs stay in the browser. Live guards remove
stale selection actions on range loss. Production composes this overlay through #815; the standalone orthographic fixture remains isolated.
See the [overlay API](../../client/README.md#perspective-sensor-overlay-foundation-812)
and [local evidence](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/reports/issue-812/README.md); remote acceptance is pending.


### One-time perspective contact observation (#813)

The reusable perspective overlay now offers scanner-guarded Look at (camera)
and Set direction (ship), with separate cancellation and live flight gates.
Look at captures direction once, preserves zoom/ship motion, and deterministically
handles opposite directions. Shared grounded Scout permits other detected bodies
while identifying Vesper and disabling self-body actions. Scanner loss removes
commands without a selectable ghost; foreground optical geometry remains opaque.
The development-only `/tests/look-at.html` verifies flying and shared grounded
composition; #815 also integrates this into the default grounded cockpit.
See [API/help](../../client/README.md#one-time-contact-observation-813) and
[local evidence](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/reports/issue-813/README.md); CI awaits the user's report.

### Illustrated geological terrain (#850)

The shared P02/P03 geological field now feeds blended illustrated ground,
physical height contours and steep-rock footprints in the production SVG world.
Supported icy bodies receive a distinct substrate; flat seeded pigment detail
adds no resource IDs or collision. The authored Vesper opening, fixed HUD and
Scout/player cutaway layers retain their ownership. Fixed art, repeat/negative,
region-walk and obstacle approach coverage is documented in the
[client guide](../../client/README.md#illustrated-streamed-geology-850). P04 itself adds no climate, weather or organisms; geological mineral sources
now come from the separate #851 resource publication.

### Stylized panoramic scanner environment (#905)

`PanoramicNavigation.tsx` enables the presentation-only navy gradient and stable
inertial stars in `OpticalSky.tsx`, with a default-off **Orientation grid** toggle.
The angular grid fades out for telescope views and near the poles. One fullscreen
shader preserves physical optical occlusion and never consumes ship translation
for background directions. The standalone optical fixture remains a physical
calibration view. `tests/panoramic.spec.ts` owns ENV-905's original captures,
repeat/negative/invariance, FOV contrast and resource checks; see the
[client contract](../../client/README.md#scanner-environment-905).


### Equipment and contextual hazard UI (#920)

Field inventory opens **Equipment and storage** for inspection anywhere; mutations
explain the standing-inside-Scout requirement. The cargo cabinet's right-click
**Manage equipment and storage** uses shared auto-approach. Suit switching names
the removed suit's destination; every move requires a separate confirmation,
rechecks capacity/reach/state, and preserves state on rejection. Bench-reserved
suits and attached modules remain locked. Shared dialog owns focus and Escape.
The compact survival HUD reads actual committed suit/slot/module HP and protection,
local temperature, last admitted tick's environmental HP/s and independent exposure
meters. Text warnings persist at 20%/5% levels and clear when resolved; destruction
notices expire after 300 admitted ticks. No additional simulation timer is used.
Stable rounded HUD readouts and equipment admission signatures avoid idle tick
rerenders. Three-viewport production Playwright, focus/capacity/field negatives,
repeat and CSS-negative captures live in `tests/equipment-ui.spec.ts`.
