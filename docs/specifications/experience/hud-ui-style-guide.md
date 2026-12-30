---
title: "Salimon Expedition Interface — HUD and equipment UI art direction"
domain: "specifications/experience"
status: mixed-contract
---

# Salimon Expedition Interface — HUD and equipment UI art direction

> **Navigation target updated:** [orbital navigation and interactive 3D world view](../navigation/navigation-design.md) supersede earlier future ship-camera and flight-control assumptions. Retain all compatible design and art requirements.

**Approved experience supplement (2026-11-26):** [Player experience](player-experience.md) and [atmosphere](audio-and-atmosphere.md) extend responsive layouts, help, errors, notifications, motion and audio. Existing semantic tokens, adaptive units, interaction and gameplay contracts retain authority.


**Decision:** Owner-approved 2026-11-07, **hybrid industrial equipment + projected instrumentation**.
**Status:** Mixed approved presentation target and historical implementation record. The #826 shared foundation and later migrations are delivered; the chamfered equipment/control-panel direction below is owner-approved on 2026-12-29. Its [shared frames and controls](#industrial-panel-primitives-1436) ship, and so do the [Stasis Pod layout](#stasis-pod-layout-1437), the [equipment and inventory layout](#equipment-and-carried-inventory-layout-1438), the [Field Notebook layout](#field-notebook-layout-1444), the [Stasis Transfer layout](#stasis-transfer-layout-1446), the [Storage and Locker layout](#storage-and-locker-layout-1439), the [Fabricator layout](#fabricator-layout-1443), the [Gear Crafting Bench layout](#gear-crafting-bench-layout-1448), the [trade layout](#trade-layout-1442), the [Energy Core layout](#energy-core-layout-1440), the [dropped belongings layout](#dropped-belongings-layout-1441), the [cockpit layout](#scout-cockpit-layout-1447) and the [world HUD and overlays](#world-hud-and-overlays-1445). Current online panels, their server requests, and local/test-only predecessors are indexed in [browser status](../../implementation/current-client-status.md#online-ship-and-inventory-panels). Concept images are design references, not verified baselines or mechanics.

The owner-approved [Deep Space menu design](player-experience.md#deep-space-online-menu-owner-approved-target-2026-12-28) governs the online welcome, lobby and settings presentation; shared accessibility, semantic colors and gameplay HUD requirements here remain authoritative.

## 1. Identity and authority

**Equipment feels physical; information feels projected.** Salimon is a grounded, solitary science-fiction expedition. The environment, character, Scout and celestial phenomena remain the artwork; UI is a legible instrument supporting the player's understanding and actions, not a second spectacle.

Two related surface families share typography, semantic colors, spacing, icon grammar, focus, state and audio:

- **Industrial equipment surfaces:** substantive dark graphite/slate opaque panels with small ochre/mechanical details for Resource Container, Core, Fabricator, suit/equipment and Archive. Each machine's data layout reflects its actual mechanics.
- **Projected instrumentation surfaces:** lightweight restrained dark/translucent overlays with cyan functional accents for world HUD, scanner, navigation and contextual cues. Projection does **not** mean strong glow, hologram scan-lines or a permanent grid.

The **strict overhead illustrated 2D** world remains the default. The shipped online cockpit uses the **interactive 3D world view** governed by [N1–N4](../navigation/navigation-design.md) and [live cockpit status](../../implementation/current-client-status.md#online-cockpit-view). The ship-centered panoramic sensor and orthographic radar are local/development predecessors; their presentation does not define online controls or scanner values. Do not turn planets/interiors into 3D or add a physical cockpit frame. See [2D art](top-down-art-direction.md) and [experience direction](experience-direction.md).

**Precedence:** This document governs shared *presentation*. Owning gameplay, state, input, scanner, navigation, storage, survival, cockpit and accessibility contracts still govern behavior. If a visual recommendation conflicts with a current approved mechanic, preserve the mechanic and document a presentation adaptation rather than silently changing it. Never infer implementation from approval.

## 2. Design tokens (initial implementation targets)

Colors below are **sRGB UI design tokens**, not linear-space shader material constants or a rewrite of the [world art palette](visual-style.md). Tune for actual scene/background contrast during screenshot review.

| Role | Starting value | Meaning |
| --- | --- | --- |
| `--ui-void` | `#09141C` | Opaque dark background and dim canvas only where needed |
| `--ui-panel` | `#192B30` | Substantial equipment dialog/panel surface |
| `--ui-surface` | `#314E52` | Buttons, secondary fields and inset instruments |
| `--ui-text` | `#E8E1D1` | Principal readable UI text; avoid pure white everywhere |
| `--ui-muted` | `#AFC2C8` | Secondary text; verify contrast before shipping |
| `--ui-active` | `#69D3DD` | Active systems, focus, selected instrument information |
| `--ui-mechanical` | `#EBC076` | Mechanical affordance, physical emphasis, caution context |
| `--ui-danger` | `#E77F73` | Danger/destructive actions **with text/icon** |
| `--ui-heading` | `#FFE36A` | Heading fixture ink; production compass scopes this to amber `#EBC076` (#908) |
| `--ui-velocity` | `#B6F5A2` | Panoramic compass physical-velocity axis (reserved role) |

Do not communicate condition/severity by hue alone. Do not use heading/velocity colors as generic action success colors. No global bloom, perpetual pulsing, blinking decoration or blanket blur filters; a small highlight/emissive accent can mark an actual active device. Semi-transparent projected backgrounds must be dark enough over both bright ground and near-black space; support stronger opaque backgrounds in accessibility settings if needed.

**Type:** Inter/system sans-serif fallback for prose and labels, tabular numerals or restrained mono for telemetry/quantities. Body 14–16 px, secondary 12–13 px, large readouts 18–24 px, specialized captions 11–12 px only where truly supplementary. Uppercase, tracked micro-labels are for short machine/section identity, not full paragraphs. Use locale-safe numeric formatting and explicit units (kg/g, HP, m/s, reference frame). Display rounding never changes authoritative integer grams or a transaction.

**Shape (owner-approved extension, 2026-12-29):** use visibly chamfered/cut corners (hexagonal-edge visual language) on industrial equipment dialog outer frames, titled inner sections and major action controls. Use the same restrained corner grammar in inventory/transfer panels and compact interaction surfaces; small controls may retain subtle functional corners where clipping would harm readability or focus. Preserve the 4 px spacing unit, 8/12/16/24 px spacing, subtle borders, ~40–44 px primary controls and visible focus. Use restrained cyan/amber edge accents; no excessive pills, glossy gradients, screws, repeated heavy bevels, thick frames or heavy shadows. Reuse shared DOM primitives; a chamfer is a visual treatment, never a clipped hit target, focus indicator, scroll region or inaccessible control.

**Icons:** One coherent outline icon style, same stroke and size hierarchy. Pair obscure icons and high-stakes controls with text. Keep silhouettes and hit targets legible at common desktop zoom. No icon-only representation of critical hazards.

## 3. Common primitives and states

Reusable presentation primitives should include `Button`/`IconButton`, `EquipmentPanel`/`Dialog`, `UtilityPanel`, `Meter`/`Progress`, `KeyHint`/`ContextPrompt`, `StatusMessage`/`Warning`, form `Input`/`Select`/`Slider`, `Tooltip` and `Notification`. These are **component concepts**, not mandated existing API names.

- Primary buttons: solid restrained surface and thin illuminated action/focus treatment; a prominent amber mechanical primary action (such as Enter the Pod) is appropriate for a physical device. Cyan identifies active/selected instrumentation and focus. Secondary buttons use a neutral outline. Destructive buttons use coral, unmistakable text/icon, and the owning confirmation flow if required. Do not turn amber into generic success or override compass colors.
- Hover: subtle color/border change; press: immediate short downshift; focused: at least 2 px visible ring with sufficient contrast. Disabled state includes explanation when reason is non-obvious, never merely opacity/hue.
- Toggles show explicit on/off wording; sliders expose current numbers and meaningful endpoints; progress conveys exact value and process label. Never animate a success before authoritative confirmation.
- Use **micro surfaces** for short prompts/tooltips, **utility panels** for inventory/contacts/telemetry, and **equipment dialogs** for meaningful multi-step machine operations. Avoid turning every action into a blocking full-screen modal.
- Equipment dialog structure: identity/room eyebrow, device name, current state, specific machine content, actions, inline errors/confirmation, dismiss. Share the shell but not generic placeholder contents.

### Owner-approved stasis-pod reference and shared layout direction (2026-12-29)

The selected stasis-pod concept is a wide **two-column industrial control panel** rather than a single scrolling dashboard column. It uses a chamfered outer shell, cyan-edged dark teal section containers, warm ivory labels, amber physical action emphasis and coral destructive treatment. Left: access, end assignment and transfer; right: pod status, condition and maintenance/upgrades. Feedback remains visible. This visual/layout direction is approved; the generated picture is not a literal data contract. The [D1 pod and transfer rules](../characters/stasis-pod-and-transfer.md) and actual server-confirmed states own all accessible actions, confirmation wording, offline survival estimates and transfer codes. Preserve explicit irreversible consequences and pending/rejected states; never enable an illustrative action.

![Owner-approved Stasis Pod visual reference (concept, not runtime screenshot)](assets/stasis-pod-control-concept.webp)

Extend this same visual identity across in-game dialogs, interaction containers and HUD. Equipment surfaces use substantial opaque frames; world/cockpit overlays use restrained lightweight versions. Use clear section titles, actual item/equipment icons and optional small in-world equipment art where helpful, not decorative telemetry, fictitious stats, artificial numbering or mandatory illustrations. Reuse common sections, controls, meters, capacity/slot readouts and feedback. Select a layout by the interaction: two-column for independent groups, paired module/inventory surfaces for item interactions, compact dialogs for short decisions, and on-demand tabs/details for crowded screens. Preserve distinct player/module surfaces within the existing shared modal/focus boundary; do not make separately blocking modals. At normal desktop sizes avoid a single long stack; on narrow windows or larger interface scale use tabs, wrapping and local scroll without hiding essential actions or warnings.

### Existing online surfaces: layout design register

The following is a **candidate layout inventory for subsequent owner review**, not independent gameplay approval or a claim that the redesigned screens ship. The common visual grammar above is approved; layouts other than the selected pod are proposals. Implement against [the online panel registry and request owners](../../implementation/current-client-status.md#online-ship-and-inventory-panels), not historical local controls.

| Surface | Proposed organization | Behavior authority / constraint |
| --- | --- | --- |
| Stasis pod (approved layout direction) | Access and ownership/transfer left; actual condition and service right; dedicated logout/claim confirmation states | [D1](../characters/character-lifecycle-d1.md), [pod transactions](../characters/stasis-pod-and-transfer.md); no safe logout without commit |
| Energy Core | Reserve and operating status, fuel positions, service; carried inventory companion | [R1](../inventory/unified-item-inventory.md#energy-core); waiting fuel removable, active conversion not removable |
| Fabricator | Recipe selection, ingredients, current job/output and source-aware carried inventory | [R1 machines](../inventory/unified-item-inventory.md#fabricator-and-gear-crafting-bench); one active job and explicit output claim, no fictional queue or buffer |
| Gear Crafting Bench | Craft, repair, tool upgrade modes, job/output, ingredients and carried inventory | R1 machine rules; retain repair and tool-specific admission |
| Equipment / carried inventory | Icon grid of everything carried on the left; equipped suit and two module slots above the player's stats and active effects on the right | [R1](../inventory/unified-item-inventory.md), [suit/hazards](../characters/spacesuit-and-hazards.md); actual slots, masses, condition, actions and immediate reversible gear changes |
| Scout Storage / Utility Locker | Distinct player and container item panes, actual mass/slots, quantity and transfer review; locker plan and assembly states | R1 whole-item quantities; separate surfaces in one modal, exact mass and revision checks, no raw-only restriction |
| Dropped belongings | Source container and lifetime, item quantities/gear, carried capacity and selection actions | [D2](../characters/loot-wreck-recovery-d2.md); no invented loot actions or expiration estimates |
| Trade | Both offers, carried inventory, readiness/confirmation and capacity feedback | [Direct trade](../multiplayer/multiplayer-and-npc-interaction.md#direct-trading-approved-2026-12-27); nearby eligibility, authoritative offers and revisions; closing alone does not cancel |
| Stasis transfer | Own code/expiry and received pod-offer review/accept/reject | D1/transfer contract; no transfer of ship ownership, no invented accepted state |
| Field notebook | Observation entry; searchable notes, visited regions and marker list/details; marker deployment review | [Player experience](player-experience.md), online notebook owner; private names/notes, reachable observation and deployment rules |
| Scout cockpit | Interactive 3D world and compact controls for live scanner OR chart, selected object, flight planning/forecast, queues, telemetry and service | [N1–N4](../navigation/navigation-design.md), [power/flight](../navigation/flight-physics-and-power.md), [live scanner](../universe/universe-scanner.md#approved-live-scanner-values-2026-12-24); no revived panoramic inputs |
| World HUD, context and utility | Compact vitals/capacity, current tool, actual nearby actions, warnings, temporary details | [2D interactions](mouse-driven-2d-interactions.md), live status; preserve scene access and priority |
| Help, pause/leave, in-game settings | Lightweight matching controls without fake equipment identity | [Player experience](player-experience.md); online menus do not pause shared time |

The Jump Drive remains excluded from the first online release.

## 4. 2D world: adaptive compact HUD

**Decision: adaptive compact, not always-expanded or aggressively auto-hidden.** The overhead game continues to fill the browser viewport; no sidebars, decorative header/footer strips, body scroll, phone-specific controls or camera repositioning purely to fit HUD. The player and important nearby objects remain readable.

Preferred anchors (adjust responsive positions to prevent overlap; never reserve scene layout width):
- **Upper left:** persistent compact **Health / Hunger / Fatigue** indicators with identity/labels and accessible values; critical state increases prominence. No forced always-expanded numeric detail or status inventory.
- **Upper right:** persistent condensed **carried weight / slots** and current tool status when relevant. Full item list opens on demand in a utility panel; no always-on full list.
- **Lower left or near target:** one selected/nearby **contextual action** with actual key name and current state; hide when no valid action. Do not repeatedly render a large disabled action.
- **Contextual region:** gather progress and source identity while gathering; transaction/error/save feedback near the relevant activity; serious survival/hazard warning has priority.
- **Temporary overlays:** equipment dialog, inventory detail, help and pause, with an explicit focus and occlusion policy.

Preserve the actual `TopDownView` gameplay and [full-viewport 2D contract](../../implementation/playable-2d-foundation.md#viewport-and-hud-803), including accurate SVG-world-to-screen positioning, ship-up orientation and keyboard reach/targeting. Current live values and R1 whole-item quantities (integer grams for physical mass), hunger/fatigue and terminal run semantics remain authoritative. A visual meter does not create new hazard effects, automatic healing or pause behavior. No invented "HUD off" mechanic that hides the last warning.

## 5. Online cockpit: precision world-view instrumentation

The shipped cockpit uses the [N1 interactive 3D world view](../navigation/navigation-design.md) and [current online cockpit view](../../implementation/current-client-status.md#online-cockpit-view), not a first-person panoramic camera. Apply the shared visual identity to its bounded instrument surfaces without changing how it navigates.

- Keep the 3D ship/world/globe view readable; no physical hull frame, permanent decorative grid, fabricated instrument readouts or view-reaching heading/velocity rays.
- Organize existing selected-object, relative motion, flight state, plan/forecast, queue, path toggles, landing-site, service and camera controls into clear regions; use on-demand details where appropriate without eliminating any supported operation.
- Keep live scanner and historic chart mutually exclusive; distinguish last measured, stale and never measured, and never let chart samples act as live targets. Preserve owner seat, power, entitlement, contact identity, retention and current live scanner rules from [scanner](../universe/universe-scanner.md#approved-live-scanner-values-2026-12-24).
- Camera focus/orbit/pan/zoom never command ship motion. Flight programs remain server-authoritative; do not invent manual steering or jump actions. Critical warnings remain visible, including during any plan or dialog.
- Cyan = active camera/instrument information, amber = physical/mechanical emphasis, velocity green remains reserved for its defined physical-vector role. Do not repurpose the old panoramic compass or implement one solely from a concept.

The older [panoramic sensor presentation](../../implementation/panoramic-navigation-design.md) and orthographic radar are retained local/development fixtures, not online UI requirements. For those fixtures only, preserve their reticle, compass, controls and discovery/occlusion semantics, including the scoped heading and velocity colors; the live scanner's parameters and N1 interaction contract supersede their hard-coded range and camera assumptions in production.

## 6. Motion, response and sound

These are **targets to validate**, not gameplay timers:

| Event | Initial visual timing | Rule |
| --- | --- | --- |
| Press/release | 70–110 ms | Input action never waits on animation |
| Hover/focus | 100–150 ms | Focus visible immediately |
| Tooltip | 100–140 ms | Readable without dependence on motion |
| Utility panel | 160–220 ms | Nonblocking and cancellable |
| Equipment dialog | 180–200 ms target | Small fade/translation, no theatrical zoom; aligns with the atmosphere dialog guidance |
| Brief confirmation | 200–350 ms | Only after committed success |
| 2D ↔ cockpit presentation | ~200 ms | Preserve all authority/lifecycle rules |

Never simulate a machine state from client-side display timing. Animations must be interruptible, lightweight and reduced/disabled with `prefers-reduced-motion`. Do not continuously pulse status bars or shake/blur the camera. Critical warnings are persistent/clear until no longer relevant, not repeatedly flashing.

Sounds: restrained neutral press, short mechanical relay for actual machine operations, quiet accepted-transaction acknowledgment and distinct critical alarms; avoid UI chatter or perpetual sci-fi beeps. Every signal has a visual/text alternative and mute/reduced-feedback support. Do not synthesize audio claims without a real playback implementation. Retain the game's silence/atmosphere.

## 7. Input, focus, feedback, and failure edges

1. **Input authority:** Any focused dialog/form/input blocks flight, camera, walking, mining and shortcut side effects. Keyboard-specific controls are shown as actual bindings, not decorative hints. Clickable HUD bounds intercept pointers; the rest of scene remains interactive.
2. **Escape order:** Dismiss topmost modal → expanded utility panel → contextual selection as appropriate, before invoking view-specific Escape/exit/cancel. Preserve existing cockpit normal exit, power-loss seated fallback and 2D interaction cancellation. Never make a closed modal reopen from a held key.
3. **Time:** Ordinary menu openness does not itself freeze survival/ship simulation. The deliberate Pause action retains its owning clock rules. Blur/background follows existing checkpoint/input release behavior; no accidental completion of mining or transfers.
4. **Transactions:** Review/confirm/reject state and exact whole-item quantities and physical mass are visible; no optimistic success banner before commit. Interrupted uncommitted draft cancels without rollback of prior committed resources.
5. **Warnings:** Priority order: terminal/critical danger > actionable error > active work feedback > routine status. Avoid hiding critical warning behind contact list, dialog or inventory panel; preserve actionability and screen-reader alert without repeated live-region announcements each simulation tick.
6. **Small desktop windows:** Collapse secondary detail rather than clipping controls, relocate or scroll *within* panels, and retain full scene occupancy; supported keyboard interaction works at 960×600 and 1280×720 as well as 1920×1080. No mobile requirements.
7. **Power/unavailable:** Distinguish disabled/grounded/seated/paused/unpowered states using text and icons; no fake physical failure or unauthorized ship actions. The online Core and machine panels are integrated; report actual server status and availability, not invented or legacy fixture states.
8. **Contrast/screen readers:** Verify contrast in real captures over bright and dark scenes, logical heading/landmark/label order, visible focus, keyboard-only dialog entry/return, numeric values alongside bars, non-color-only dangers, accessible tooltips, and concise aria-live notifications (deduplicated).
9. **Persistence:** Visual widget expansion state may be local presentation, but stateful gameplay remains with its domain owner. Style changes cannot change save schema, scanner entitlement, combat/collision, equipped contents or world physics.

## 8. Suggested implementation sequencing (planning only)

1. Extend existing scoped tokens and primitives (equipment shell, section frame, button variants, status/meter, item/transfer surface, compact utility/context frame, focus and narrow-layout states). Preserve existing behavior; no parallel UI framework.
2. Apply the approved pod layout as the reference vertical slice, verifying all authoritative D1 states including destructive confirmation, transfer, outage and logout estimate.
3. Review the remaining candidate layouts, then apply common primitives to live machine, equipment, storage, loot, trade, transfer, notebook, cockpit and world interfaces; reuse existing transfer and feedback owners. Do not promote screenshots into baselines or create a feature absent from live scope.
4. Verify the cross-view gallery and live integration at desktop widths, settings scales, keyboard/focus, feedback, transaction/reconnect and failure states. Preserve existing behavior and distinguish visuals from runtime delivery.

Implementation issues are planned separately only after the owner reviews this documentation change. Historical #826–831 migrations and native predecessor issue references below remain evidence, not new tasks.

## 9. Acceptance / review matrix

- **Readability:** contrast over authored bright/dark scene captures, normal zoom, tabular units, distinguishable icon/color states and retained critical alert priority.
- **Viewport:** 960×600, 1280×720 and 1920×1080 desktop; 2D world and panoramic sky reach every edge, no body scroll, clipping or obstructed character/controls.
- **State gallery:** default, hover, focus-visible, disabled-with-reason, pending, accepted, rejected, hazard, terminal, empty inventory, capacity full, scanner zero contacts and selected/occluded/lost contact.
- **Behavior:** focus lock, Escape hierarchy, pause versus menu, grounded cockpit, power interruption, manual observation versus ship steering, transaction interruption and authoritative HUD updates.
- **Accessibility:** mouse, keyboard-only and reduced-motion passes; meaningful accessible names/live regions, no critical color-only signals.
- **Regressions:** existing 2D collisions/navigation, scan permission/occlusion and save tests remain effective. Use the repository's Node/TypeScript tests, build, Playwright/Chromium and original screenshot captures with retained diffs. The owner reviews appearance
in the deployed version and files follow-up issues; no separate human baseline-approval
CI job or approval comment is required (PR #834).
- **Evidence:** each implementation issue reports precise commands, viewport/DPR, SHA, actual PASS/FAIL/NOT RUN and unresolved human/device qualification. Cloud software rendering cannot assert native GPU performance.

## Shared foundation implementation (#826)

`client/src/ui/tokens.css` is the single scoped DOM token source; `primitives.tsx`
and `primitives.css` provide typed Button/IconButton, EquipmentPanel/UtilityPanel,
Dialog, Meter/Progress, KeyHint/ContextPrompt and StatusLabel. Wrap consumers in
`.expedition-ui` (including dialog ancestors); imports intentionally have no
`:root`, body, canvas or scene selectors. The palette remains dark/opaque over
both bright planet and dark space contexts. Heading/velocity tokens are reserved
for compass consumers. These are sRGB display inks, never renderer materials.

Buttons accept `variant`, `active`, `pending` and `disabledReason`; blocked controls
remain keyboard reachable with a visible, associated explanation and cannot invoke
the supplied click action. Native button labels and attributes remain available.
Owners still validate every command. Status labels include explicit words; only
meaningful event changes belong in live regions. Meter/progress display values,
maxima and units, defensively bounding malformed readings without writing state.

Dialog is controlled with `open`/`onDismiss`, uses native modal inertness, labelled
initial focus, Tab wrapping, Escape dismissal, focus return and bubbling keyboard
isolation. Mount it beneath the token wrapper. Keep critical warnings and the
owner's input-release/focus gates when integrating it into a game screen; mounting
a shell never pauses simulation or authorizes actions. No screen migration ships
with this foundation. Input/Select/Slider, Tooltip and Notification concepts from
section 3 remain future extensions, outside #826's requested primitive set.

The development-only `/tests/ui.html` gallery contains illustrative states in both
contexts. `tests/ui.spec.ts` verifies keyboard/blocked actions, readable names and
units, reduced motion, viewport bounds and byte-identical repeated originals.
Run `cd client && npm test && npm run build && npm run test:browser`; focused
iteration uses `npx playwright test --project=ui`. Captures are **candidates for
human review**, not approved visual baselines. See the [#826 report](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/reports/issue-826/README.md).

## Industrial panel primitives (#1436)

`client/src/ui/panels.css` and `panels.tsx` extend the shared foundation with the chamfered look. It applies inside
`EquipmentDialog`, `OverlayDialog`, `EquipmentPanel`, `EquipmentTransferDialog` and `ContextSurface` only. The menu, the account pages,
the plain `Dialog` and the HUD of the local test game keep the plain controls.

- A chamfer is painted with background gradients, never clipped. Hit areas, focus rings and scroll regions keep the whole box,
  and forced system colors show an ordinary border. Set `--ui-cut`, `--ui-fill` and `--ui-line` on a frame, not a border or background color.
- `EquipmentDialog wide` has room for two columns. Its title, corner dismiss button, warnings and feedback stay in view while
  only the content scrolls. `icon` shows an equipment icon beside the title.
- `PanelColumns` and `PanelColumn` put independent groups side by side and stack them when either would be narrower than 340 px
  at the current interface scale. `PanelSection` is the titled frame of a group or pane, with an optional icon and status.
- `PanelRows` and `PanelRow` show items, readings and services. `Capacity` shows weight and slots. `Field` labels an input or select.
  A `stacked` row puts its controls below a longer text.
- `Decision` holds an irreversible consequence and its answers. It takes the focus and comes into view when it appears, also
  when the server asks, and gives the focus back to the dialog when it goes.
- `ui/icons.tsx` has the outline icons of section headers and rows. They only accompany a text.
- `Tabs` switches between parts where there is no room for all, with arrow keys, Home and End. The transfer dialog uses it too.
- `Choices` shows a few options as rows with a radio button, where each is worth seeing. Only the chosen one is a tab stop.
- `ContextSurface` is the compact opaque frame for prompts over the world and the cockpit.
- The `mechanical` button variant is the amber main physical action. A dialog has at most one.

Layouts and values stay with each panel. `/tests/ui-panels.html` is the development gallery over real ground and space
captures (`?scene=space`, `?scale=125`), and `tests/ui.spec.ts` checks it at every desktop size and at the largest scale.
`tests/online-panels.spec.ts` holds the twelve live panels together to these rules at 100% and 125%.

## Stasis Pod layout (#1437)

The live pod panel is the reference for later panels. Left: access, the end of the assignment and the transfer, or the logout
while the character is inside. Right: the pod status (condition, state, assignment, durability level and carried mineral), then
maintenance and upgrades. Every reading comes from the last snapshot. The concept's header picture and its example values are left out.
Offering a pod stays coral, unlike in the concept, because the owner gives no second confirmation when nobody sleeps in it.

`online/ModuleService.tsx` is the shared repair and upgrade section, also of the Energy Core, the thrusters and Scout Storage.
`ModuleCondition` shows the wear, and each panel puts it beside its other readings.

## Field Notebook layout (#1444)

Left: what the character does where it stands, which is recording an observation and deploying a marker. Right: what the notebook
holds, with the notes, visited regions and markers as tabs. The search covers only the list in view, and that list scrolls by itself,
so the tabs and the search stay in view. A new note or marker opens its list. A marker shows the way to it while it leads the player.
Deploying uses `Decision`, because the kit cannot be taken back. The guidance over the world is a compact context surface.

## Equipment and carried inventory layout (#1438)

**Owner-approved 2026-12-30 ([#1489](https://github.com/mr-exception/salimon/issues/1489) to [#1492](https://github.com/mr-exception/salimon/issues/1492)).**
It replaces the first arrangement of #1438. Left: everything carried, as a grid of icons. Upper right: the equipped gear. Lower right: the
player's stats and active effects. The columns stack like in the pod panel.

- The weight, the slots and what is full stand above the grid. The capacities are the ones that Core publishes.
- One tile stands for one kind of item with its whole count, or for one loose piece of gear with its condition. A tile is not a slot:
  a kind of item keeps one tile for all its stacks, and there are no empty tiles. Worn gear has no tile, and a module in a carried suit is listed with that suit.
- A click on a tile, or Enter, chooses it and asks for nothing. Its details and everything that can be done with it stand below the grid.
  The grid is one step for Tab, and the arrow keys move inside it. The choice stays while the count changes, and ends when the last one is gone.
- Counted items keep the shared quantity control. **Eat** follows the rules of the HUD, also for an exhausted character.
- The equipped gear is the worn suit across, and its two slots below it, each as a card with its art, condition bar and exact number. A module also shows the sign of
  its hazard with what it stops, or that it stops nothing in a broken suit. It says "Low" from 20% and "Nearly used up" from 5%, like the warnings of the HUD.
  Without a suit there is one empty place for it and no slots.
- A card is chosen like a tile, and one choice holds for the whole dialog. An empty place lists what is carried for it, and the worn suit lists the suits to switch to. Nothing is replaced: an occupied slot says so.
- Gear changes only while the character stands inside a Scout. Elsewhere each action says that, and nothing is asked.
- Below the cards, one line says whether the gathering tool is in hand and that it still uses the inventory. It is no equipment slot.
- A carried suit names its empty slots.
- A suit has no protection of its own, so none is shown for it. At exactly 0 HP it says that its modules do not protect.
- The lower right starts with health, hunger and fatigue, drawn by the same component as in the HUD, with "Low" and "Critical" in words. One line says that higher is better.
  Below stand the abilities, the suit protection and the exposure as numbers, then the conditions outside, then the active effects.
- What the suit stops, what the place does, what has built up and what does harm now are four separate things. The assessment of each hazard outside is the one of the survival HUD.
- Active effects are grouped by the stat that they change. Each has its signed change with a unit, its source, the kind of source, and "Helps" or "Harms" in words.
  Food, medicine and potions have a dashed line. Only an effect with an end shows a clock and the time left. No food, medicine or potion has a lasting effect yet, so none is shown.
- "Nothing changes your stats now." is only said when it is known. While the connection is down the readings stay with "Last known", and the effects are not known.
- The section announces nothing by itself. Urgent conditions stay in the warning above every panel.
- `ui/statIcons.tsx` has the one sign of each stat for the HUD, panels and effects, and the sign of each kind of source. A new stat or kind does not compile without one.
  A shield around the sign of a hazard means protection against it. The heart with a pulse is only for health, and the segmented shield (`ConditionIcon`) is for the condition of things.
- A piece of gear keeps its identity in `data-gear-id`, `data-tile` and `data-card`. The focus and the choice follow it to its new place after a change.
- `online/ItemGrid.tsx` is the grid, `online/EquippedGear.tsx` the cards and `online/StatsSection.tsx` the stats. `online/ItemQuantity.tsx` is the shared row to drop, take or offer some of one kind of item. Use it inside `PanelRows`.
- Set `--ui-row-icon` where the art of gear stands in place of an outline icon.

## Dropped belongings layout (#1441)

Left: each container within reach with its mass, grade and lifetime, then its items and gear. Right: the carried weight, slots,
items and gear, only to read. Inside a wreck the wreck comes first with the one grade and lifetime that everything in it shares.

- The lifetime follows Core's time from the last snapshot (`online/lifetime.ts`). `LifetimeRows` shows it in a panel, and
  `Lifetime` in one line of the nearby interaction. Without a connection both say that it is what was last seen.
- A container keeps its number while the panel is open. When everything is gone, the panel lists the possible causes, because Core does not name one.
- Items that fit only in part say for how many there is room. The focus returns to the dialog when what it was on is taken.
- `online/LooseGear.tsx` and `ItemRow` in `online/ItemQuantity.tsx` are the shared rows of gear and items that can change hands, also for the trade.

## Stasis Transfer layout (#1446)

Left: the character's own code with its expiry, and the actions to replace or cancel it. The time left and the expired state follow
Core's time from the last snapshot. Right: the pod offer, or how one arrives. An offer is read, accepted and then confirmed. It
shows the owner and the Scout as Core names them, the deadline and what happens to the current pod. Accepting and moving each repeat
what stays behind, and only the move is coral, because nothing changes before it. A new offer comes into view without taking the focus.

## Storage and Locker layout (#1439)

Both panels put the container on the left and the player's inventory on the right, in one modal. Each side has its title, weight and
slots, and one row for each stack or piece of gear. Its list scrolls by itself. The review, the server's answer and the way out stay in
view below the container. Below 680 px the sides become tabs.

- A stack row shows the count, the mass of one item and of the stack, a whole-item amount, **Max** and the action. **Max** is what the
  other side still takes by weight and slots. A row says why an amount cannot move.
- A row of gear shows its condition, its mass with what is installed in it, and the names of those modules, so two suits can be told apart.
- The review names both sides, the amount and what the destination holds then. Escape drops the review first and closes the dialog after that.
- Scout Storage has its upgrades below the stored items.
- Until the Utility Locker stands, its side shows the plan, the materials in place or the assembly, and never a container.

`EquipmentTransferDialog wide` gives two equal sides that scroll separately. `ui/itemIcons.tsx` has the icon of each item and piece of
gear. `ui/WholeItemStorageDialog.tsx` owns the rows and the review, also in the local development game.

## Fabricator layout (#1443)

Left: the one job or its output, then the recipes. Right: the player's inventory, then the ship storage that a job may use. The product
of the chosen recipe, its time and power, the start and the way out stay in view below the left side.

- Each recipe says what it takes and for how many the material is there. The chosen one shows what is carried and what is in ship storage.
- Before a start, both lists mark what the recipe would take from them, in Core's order: carried items first. Core names no single
  container, so none is shown. Nothing is marked while the machine is occupied or material is missing.
- A job shows its paid progress and the powered seconds behind it. A pause says why. The panel shows no queue and no deposit.
- The amber action is the start, or the claim while an output waits. A claim that does not fit says so, and the output stays.

`online/MachineJob.tsx` has the parts of a machine: `MachineJob`, `IngredientList` and `MachineStock`. The Gear Crafting Bench uses them too.

## Gear Crafting Bench layout (#1448)

The Fabricator's arrangement with three modes as tabs below the one job or its output: craft, repair and tool upgrade. The mode decides the
one action and its summary, which stay in view with the way out, and what the right side marks.

- **Craft:** every gear recipe with its cost and for how many the material is there, then the ingredients of the chosen one.
- **Repair:** each carried spacesuit and stabilizer with its number, condition and installed modules. Suits have the same numbers as in the
  equipment panel. The amount is exact, belongs to one piece of gear, and restores everything when left empty. The summary names the gear,
  the HP restored and the HP afterwards. An amount that two decimals cannot show reads "just over". Worn gear has to come off first.
- **Tool upgrade:** the gathering speed now and after the upgrade. It takes carried material only, so ship storage is not shown, and it neither
  waits for the job nor uses energy.
- Core names no gear for the repair under way, so its job and output read "Repaired gear", and whether it fits is known only after the claim.
- Carried gear beside every machine shows its condition, so that two suits can be told apart.

## Trade layout (#1442)

What the player gives is on the left and what the player gets on the right, each with its items, gear, mass and whether that side confirmed.
Below them, the player's inventory offers more, beside what both loads are after the trade. In one column, both offers come before the inventory.

- What holds for the terms now, a warning, the server's answer, the amber confirmation and the way to stop stay in view below the content.
- When something changes after the player confirmed, the panel says so, brings both offers back into view and drops the old answer. It asks for a new confirmation of what it shows.
- The player's own weight and slots after the trade follow Core's rules for both offers. Of the other load the panel only says whether it fits,
  because Core tells nothing else. Core alone decides whether a trade is too heavy.
- Without a trade, the left side lists the travelers in reach, or the request that waits for an answer. The right side shows what the player carries.

## Energy Core layout (#1440)

Left: the reserve with the operating status and the condition, then the fuel. Right: the player's inventory, then maintenance and
upgrades, because both fuel and service are paid from what is carried. The columns stack like in the pod panel.

- The fuel to load is chosen once, with its energy and mass per item and how many are carried. Each empty position has its own button.
- Every position is a row. Waiting fuel shows its energy and mass and can be withdrawn. The item in use shows the energy that is left and
  its whole mass, and has no button. The header counts positions and gives the mass of all loaded items.
- The status says when the Core converts, when the reserve is full, when no fuel is loaded and when a worn-out Core has stopped.
- Core does not send the present generation or the draw of the consumers, so the panel shows neither. The generation level is with the upgrades.

## Scout cockpit layout (#1447)

The owner chose to build the cockpit to its proposed layout. The world view is the largest part, in the middle, and the instruments stand
around it instead of over it, so that no panel hides an object. Every panel is a `PanelSection` in a darker fill than the equipment on board.

- **Bar:** title, flight state, altitude, speed, turning, energy reserve and thrusters, and when the flight queue waits for the pilot. Persistent warnings follow below it.
- **Left:** the switch between live scanner and navigation chart. The scanner has its objects, the selected object and the paths. The chart has
  its places, the selected place, the saved routes and the form for a new one. Each header says how much was found or known, or that there is no power, no report or only an old one.
- **Right:** the program under way, the flight queue, the flight plan with its forecast, docking and stabilizers. The server's answer and the way out stay below them.
- **Over the picture:** only the camera buttons and the camera reading. They never move the Scout.

Below 1200 px of width at the current interface scale, the two sides share one column with the tabs Flight and In view. Both keep what was entered.
Starting a planned flight is the one amber action. Before the pilot sits down, a wide dialog shows the flight state beside the thrusters and their
maintenance. It also shows the flight programs while the Scout has no energy for the view.

## World HUD and overlays (#1445)

The online HUD is a set of compact context surfaces over the world, which reaches every edge of the window. They stand in one grid
(`.online-hud` in `online/online.css`), so they cannot cover each other or the character at any supported size and interface scale.

- **Upper left:** health, hunger and fatigue with their exact values, then what is critical, what needs care, and the conditions outside.
  A low vital says "Low" or "Critical" beside its color.
- **Upper right:** carried weight and slots, which say "Full", and whether the gathering tool is in hand, carried or missing. **Items** opens the
  carried items with **Eat**. **Menu** opens help, the stasis transfer, settings and leaving. An open trade and an offered pod have their own button there.
  The way to a followed marker stands below, in the lower right.
- **Lower left:** the reported flight, the gathering with its source and progress, and what is in reach. The nearest action comes first and shows **E**. Nothing
  is shown where nothing can be done. The shortcut strip can be hidden in the settings.
- **Top:** one first-use tip. A long one scrolls, so that it stays above the character.
- **In the world:** a walk to a chosen spot shows a thin dashed cyan line with a dark edge and a diamond where it ends. The dashes stand still on the ground and
  vanish as the character passes them, so nothing is animated. A chosen spot that is not the end keeps a fainter cross. None of it takes clicks.
  A right-click on a thing opens the shared object menu. A row that needs a walk says so in a second line, and one that cannot be used says why. **Nearby** names the thing while the
  character walks there, and the reason if it does not work out.
- **Overlays:** help, settings and leaving use `OverlayDialog`. It has the equipment shape with cyan accents and no equipment identity, and says that the world goes on.
  Help has the real keys on the left and the field manual on the right, where each topic opens on demand and a search opens what it finds.
- **Warnings:** every open window repeats the critical conditions (`dangersOf` in `online/condition.ts`), because it covers the HUD. Milder ones stay in the HUD.
- **Focus:** a clicked HUD button gives the keys back to the world. With the keyboard, the focus stays, and returns after a window or a menu closes.
  Escape closes an open menu before it stops a walk.

## Equipment transfer implementation

Use the shared equipment dialog/focus boundary and separately titled inventory and equipment surfaces. The [R1 contract](../inventory/unified-item-inventory.md) owns whole-item transfers, physical mass, capacity and confirmation; the [online panel registry](../../implementation/current-client-status.md#online-ship-and-inventory-panels) owns delivery status.


## 10. Explicit non-goals and delivery state

No new UI framework, physical 3D cockpit art, mobile interface, simulated machine operation, new game resource, gameplay balance change, authoritative backend, save migration, scanner discovery change, unscanned names, automatic pause, or photorealistic fidelity requirement.

**Approval applies to design direction.** Each view's actual rendered result needs its own implementation PR, tests and screenshot review; one document cannot certify production styling. Existing #803 fullscreen 2D, #785 storage transfers, #814 panoramic compact HUD and #815 cockpit integration remain delivered as their own distinct feature scopes.


## Panoramic adoption (#828)

Historical local panoramic fixture adoption; not the online N1 cockpit surface.

The delivered local panoramic HUD consumes the shared DOM token source and control,
utility-panel and dialog skins. Its compact native controls preserve the existing
disabled and keyboard contract. Opaque `--ui-void` surfaces isolate text contrast
from celestial brightness; warning/terminal text uses mechanical/danger inks and
the compass consumes heading/velocity inks, with a scoped amber heading after #908. Seated survival remains available
in its own bounded column above the compass, with expanded telemetry beside it.
See the [panoramic contract](../../implementation/panoramic-navigation-design.md#shared-projected-instrumentation-828)
and [original captures/results](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/reports/issue-828/README.md). Styling acceptance
in the deployed version remains separate from functional passes; no separate
human reference-approval CI job is required.

## Cross-view interaction and feedback (#830)

`ui/interaction.ts` registers open utility layers in opening order; native modal
layers always take priority. Escape dismisses one layer and consumes the event
before scene handlers. Repeated Escape cannot dismiss multiple layers. Dialog
focus returns only to a connected, visible, enabled origin. Help uses the same
shell with heading focus; inventory, contacts and telemetry block gameplay keys
while focused. Ordinary menus still advance active time; explicit pause and the
cockpit power/occupancy owners keep their existing authority.

`ui/Feedback.tsx` exposes StatusMessage and persistent FeedbackScope warnings.
Priority is critical > error > pending work > ordinary status > confirmation.
Warnings are deduplicated by text, ordered, and mirrored inside each native modal
because its background is inert. State and transaction owners supply messages;
progress and scanner pulse counters are not live announcements. Unchanged text
does not mutate live regions on frame renders. Errors/critical conditions use
assertive announcements and explicit Error/Warning words; other changes are polite.
Container review remains pending until its real save succeeds. Scanner contact
loss explicitly removes target actions and reports loss. Critical conditions stay
readable with ordinary panels and within modal scroll. Reduced motion removes
entry animation without removing state changes. No high-contrast preference is
introduced; existing opaque surfaces and semantic ink remain in use.

#830 itself added no playback or simulated audio events. Current online audio is documented in [online sound](audio-and-atmosphere.md#online-sound); do not introduce a parallel audio system.
Verification uses unit priority tests, production surface/storage/survival and
cockpit browser routes plus shared component tests. Originals/logs remain under
ignored `client/test-results/`; completion and exact evidence belong in the
implementing PR (`Closes #830`), with CI awaiting user report. Visual candidates
are not automatically approved baselines.

## Deterministic cross-view acceptance (#831)

The [client verification guide](../../../client/README.md#cross-view-expedition-interface-visual-regression-831)
owns the reproducible gallery and full desktop screenshot/state matrix. It uses
production styles/components, built surface/cockpit/storage routes and existing
scanner/bright-scene fixtures rather than another QA runtime. References live in
`client/tests/expedition-baselines/`; missing/corrupt references, pixel changes,
focus loss, clipping, overlap or body scroll fail explicitly. Deliberate visual
and focus defects must fail the corresponding browser assertions.

Intentional new/changed references remain pending owner review; automated passes
do not grant appearance approval. Preserve original/repeat/expected/diff images
and canonical per-scenario state in ignored `client/test-results/` and existing
14-day CI artifacts. The delivering PR records revisions, commands, criteria,
environment and unverified qualifications; do not add new committed reports.

### Scanner marker states (#908)

Muted open ticks are the default; hover/focus reveals bright corner brackets,
and selected contacts/groups retain cyan brackets. Active landing destinations
add an amber diamond. Dangerous approaches use a red diamond with an exclamation
and a textual description from the existing warning owner. These cues combine
without replacing the selected state. Their fixed 32 px hit area preserves
existing clustering and edge/panel policies. The cyan reticle has an open center;
short amber heading and dashed light-green velocity lines live only inside the
mini compass. See the [navigation contract](../../implementation/panoramic-navigation-design.md#targeting-and-orientation-refinement-908).

## Adaptive metric readouts (#910)

`client/src/metricFormat.ts` owns display-only `formatDistance` (metres) and
`formatSpeed` (metres/second). Navigation, scanner range, selected contact centre
distance/surface clearance/relative speed, landing, impact and coordinate readouts
share m, km, Mm, Bm, Tm and Pm at powers of 1000, with at most two decimals,
trimmed zeros and rounding carry into the next unit. **Bm is deliberate game
notation for billion metres; the SI equivalent is Gm.** Pm is the largest suffix;
larger values retain Pm (scientific notation with at most two mantissa decimals
when fixed notation is exhausted). Nonfinite inputs show an em dash; rounded
negative zero shows zero. Readouts use tabular numerals. Exact SI values remain
available in selected-contact and inertial-speed tooltips. Physics, split
coordinates, persistence, scanner admission and control/input units are unchanged.

`metricFormat.test.ts` covers examples, signs, zero, every unit boundary, carry,
invalid inputs and extreme finite values. METRIC-910 in `tests/panoramic.spec.ts`
and `tests/production.spec.ts` covers rendered integration; originals belong in
ignored test output and CI artifacts, with the validation summary in the PR.


## Equipment and contextual hazard HUD (#920)

The survival panel keeps suit condition and local temperature/actual damage visible;
two slot details expand on demand. Radiation/toxicity meters appear with exposure
or actual damage. Persistent text labels distinguish low (20%) and critical (5%)
module budgets without color-only signals. A destruction alert lasts 300 admitted
active ticks; pause freezes expiry. Resolved or removed equipment clears warnings.

Field inventory and the cargo cabinet context menu open the shared equipment
industrial dialog. Confirmation names both endpoints (and the removed suit's
chosen location during a switch). Disabled controls retain keyboard-focusable
reasons; the domain repeats admission and both capacity checks on commit. Escape
cancels a draft/dialog without committing. Existing modal focus trapping, reduced
motion tokens and viewport-bound scrolling apply. No second hazard/UI timer.
