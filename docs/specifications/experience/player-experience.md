---
title: "Complete browser player experience"
domain: "specifications/experience"
status: mixed-contract
---

# Complete browser player experience

> **Navigation target updated:** [orbital navigation and interactive 3D world view](../navigation/navigation-design.md) supersede earlier future ship-camera and flight-control assumptions. Retain all compatible design and art requirements.
Approved phase 6, 2026-11-26. Future presentation targets; preserve [narrative](../narrative/narrative-and-lost-journey.md), [Archive](../narrative/archive-recovery-and-navigation.md), [endgame](../narrative/absenat-and-hall.md), [HUD](hud-ui-style-guide.md) and actual gameplay/save contracts.
 
The shipped online menu follows the [Deep Space target](#deep-space-online-menu-owner-approved-target-2026-12-28); the local development/test menu retains Continue and New journey. No spoilers or promotions. Playable awakening with short fade, unfamiliar environment, equipment, Scout shelter, physical investigation and fragmented records; actual approved start conditions govern. Optional short contextual first-use guidance for movement/right click, gathering, weight/storage, Core, crafting, hazards, cockpit, takeoff; dismiss without immediate repeat, completion tracked on actual action, preserve preferences, new mechanic guidance, searchable/reopenable help by category. No mandatory tutorial campaign.
Self-directed immediate needs, personal objectives and narrative leads; no compulsory quests, XP gates, daily missions or permanent quest arrows. Progress through equipment, knowledge and continuous expansion of same Scout; no packaged ship classes. Prepare future character/ship naming, suit cosmetics and personal decorations, not initial character creation/customization UI.
Narrative through physical places, records, signals, Archive and rare sites; distinguish confirmed, incomplete, unverified and corrupted; no forced explanations. Searchable structured Archive (recovered facts) separate from expedition journal (player observations/visits); respect scanner knowledge. Discovery confirmation scaled to significance, optional notes, restrained music for major discoveries, no confetti or artificial rewards. During travel support existing onboard actions, truthful location, velocity, destination, estimated duration if calculable, energy and warnings; no new autopilot/time acceleration. Jump Drive quantum staging follows approved separate contract.
Initial loading truthful progress/error/retry, no artificial delay; seamless ordinary movement/door/flight, short sensor transition. Pause menu Resume, Settings, Controls/help, Return to main; preserve current pause semantics, future multiplayer separate. Settings independent of journey: graphics, audio, controls, accessibility, general/tutorial/language. Persistent preferences, accessible scale, key/mouse settings subject to existing controls. Autosaves use existing persistence, temporary verified saving indicator, truthful failure and recovery, Continue, confirmation before destruction; no new slots/cloud checkpoints. Refresh restores valid save, single-writer tabs, compatible update, GPU recovery, missing asset fallback/essential error, unsupported browser explanation, corrupted save safe options; never silently reset/overwrite. 
Death restrained Journey ended with actual cause and available location/duration/visited/distance stats, no invented metrics, explicit new journey and existing terminal/reset rules; no resurrection/rollback. Absenat/Hall distinctive ending with actual record, closure and music; no spoilers, mechanics separate.
In-game dialogs, interaction containers and utility HUD follow the [approved chamfered industrial/projected presentation](hud-ui-style-guide.md#owner-approved-stasis-pod-reference-and-shared-layout-direction-2026-12-29); out-of-game menus retain their distinct Deep Space direction below. UI consistent empty/loading/unavailable/error states with explanation/action, no raw exceptions. Desktop-first CSS viewport design reference/minimum normal layout 1280x720 (retain the HUD guide's 960x600 compact regression/fallback), 1366x768, 1920x1080 reference, 2560x1440, 3440x1440, 3840x2160; no stretch, bounded HUD scale, usable panels, mobile gameplay deferred: phones and tablets get the [welcome page](#phones-and-tablets-owner-approved-2026-12-29). Readable sans-serif, tabular numerals, existing adaptive SI formats authoritative; locale-ready strings separate from art/domain, variable length, number formatting, future direction/fonts; English initially, translations separate.
Branding: the approved [Salimon: Echoes of Absenat logo](../../../art/references/branding.md) (#1433; the orbital S is the lasting mark, the subtitle belongs to this game), mono variant, favicon, app icon, social preview, typography/spacing, owner-approved reference package, no spoilers. Website shares identity but prioritizes usability, actual gameplay screenshots vs clearly labeled concept, description/version/credits; no misleading marketing. Avoid engagement pressure, FOMO, login rewards, artificial timers, excessive notifications, intrusive promotion; business model separate.
Acceptance: built actual-control start → guidance → gather/store → Core/manufacture → protection → exposure → safe return → cockpit → takeoff/travel/land → second environment → save/reload → accessibility/death; future narrative/endgame only when underlying contracts delivered. Actual screenshot/audio/functional evidence, not unit tests alone.

## Player settings

In the online game, open Settings from the sign-in page, the lobby or the world. In the
local test game, open Help during an expedition. Both have Graphics, Audio, Controls,
Accessibility and General settings. Graphics quality and audio gains retain their existing
browser preferences. The Controls section lists the bindings currently available.

Accessibility offers interface scaling for the field HUD and dialogs, reduced
motion, and a switch for the brief cockpit light pulse. Reduced motion selects
instant camera follow and suppresses optional transitions, camera shake and
walking animation. The system preference still suppresses the effects it
previously controlled. Audio includes individual gains and mono positional
playback. General settings can hide the surface shortcut strip. Essential
warning text remains visible.

These preferences are saved separately from the expedition. Changing them does
not alter the pilot's position, inventory, clock or saved game.

## Main menu and pause

### Deep Space online menu (owner-approved target, 2026-12-28)

**Status:** approved presentation and navigation target. The screens are
[implemented](../../implementation/current-client-status.md) (#1415 to #1420); the owner has not reviewed their final look yet. The shipped game requires a Core session. The
[authentication contract](../../architecture/backend/backend-authentication.md#browser-sign-in-and-google-continuation-owner-approved-target-2026-12-28)
and [client migration contract](../../architecture/backend/client-migration-contract.md#sign-in-screens-1402)
retain authority for identity, admission, registration and account lifecycle.
The local Continue/New journey behavior below is a development/test fixture only.

**Art direction.** Use the owner-selected Deep Space concept: dark navy and near-black
surfaces, cinematic blue planetary light, restrained ice-blue/cyan actions, thin subtle
borders, matte/translucent panels, readable modern sans-serif typography and generous
negative space. Use the approved [logo](../../../art/references/branding.md) (#1433) and keep the shared functional color meanings
from the [HUD style guide](hud-ui-style-guide.md); avoid excessive neon, decorative
grids, fake instrumentation, promotional copy, lore spoilers or visual noise.
Illustrative starting swatches: background `#080E19`, panel `#15253B`,
accent `#5CC8E8`, text `#E6EDF5`; contrast and semantic states take precedence.
This is menu artwork, not a change to the illustrated world or physical Scout model.

**Approved background assets.** These three original AI-generated static illustrations
were previewed and approved by the owner on 2026-12-28. They are decorative concept art
(not a gameplay screenshot or representation of a player's actual location/ship).
The deployed WebP images live under `client/public/assets/menu/` and are served from
`/assets/menu/`; no remote image requests, runtime AI generation or gameplay atlas.

| Context | Approved artwork | Composition |
| --- | --- | --- |
| Anonymous authentication (sign-in, register, Google completion, recovery/help) | [authentication.webp](../../../client/public/assets/menu/authentication.webp) | Luminous blue planetary limb on right; dark left form area |
| Authenticated main menu/lobby | [lobby.webp](../../../client/public/assets/menu/lobby.webp) | Small exploratory spacecraft in orbit, right-aligned; quiet left navigation |
| Account management, settings and credits | [account-settings.webp](../../../client/public/assets/menu/account-settings.webp) | Subdued dark starfield suitable for dense readable forms |

Use a CSS cover/crop with a deliberate focal position, dark fallback and a contrast
scrim as needed. Do not stretch the image, animate the entire scene, or mount a
3D renderer for the menu. Reduced-motion mode must remain static; any optional
transitions must respect system and player preferences. Load only the relevant
background; reuse the account/settings asset and avoid downloading all three on first
paint. Missing artwork must not prevent use of any control.

**Separate screen families.**

- **Authentication:** cinematic welcome screen, compact independently framed form on
  the darker side, readable labels, prominent Sign in and one Continue with Google,
  Create account and recovery links. Separate registration and Google completion screens;
  keep all required fields, consent, Turnstile, status, retries and navigation defined by
  the auth contract. No account-management actions or game-admission controls while
  anonymous. No extra sign-in step after a successful authoritative Google callback.
- **Signed-in lobby:** dedicated welcome/main menu, not an account form. Prominent
  **Enter the world** for Core-eligible accounts, Account, Settings, Credits, About and
  Sign out. Show available account/character information only from authoritative existing
  data; do not invent a character roster, customization, stats or a new character API.
  When admission is unavailable, state the actual reason/status and relevant next action
  without entering the world. Signing out or session expiry returns to authentication,
  and returning from the world retains the correct session state.
- **Account management:** separate navigable settings surface with Profile, Security and
  Connected Accounts; clear back/return to lobby. Profile includes immutable username,
  verification state/deadline and supported email change. Security includes supported
  password setup/change, session list/revocation and sign out all sessions. Connected
  Accounts exposes existing explicit Google link/unlink behavior and restrictions.
  Isolate destructive account deletion behind clear consequence and explicit confirmation.
  Never show fabricated email/password/provider details: render only fields the current
  contract exposes. Do not introduce credential persistence, user enumeration, or new
  backend endpoints just to populate the design.
- **Game settings and credits:** dedicated organized presentation for the existing Graphics,
  Audio, Controls, Accessibility and General controls (only actual supported settings);
  credits and About remain reachable. Preserve current preference persistence, gameplay
  pause/return behavior and the pre-auth availability of settings/credits/About.

**Acceptance.** Use shared components/tokens and preserve semantics, keyboard traversal,
visible focus, announcements, pending and error/empty states, password-manager compatible
forms and safe destructive confirmations. At the supported desktop viewport sizes and
interface scales, layouts must reflow without cropped controls or horizontal overflow;
at smaller widths, prioritize an accessible form/scrollable settings over artwork. This is for
narrow desktop windows and the isolated account preview, because phones and tablets get
[their own page](#phones-and-tablets-owner-approved-2026-12-29) instead of the menu. Collect actual built-client captures for signed-out, manual and
Google registration, authenticated lobby, each account section, settings, loading/errors,
and reduced motion. Verify the isolated Core/synthetic-provider workflow, admission,
recovery, account actions, session expiry, preference persistence and no local-game
production regression. Live Google qualification remains owner-run. Use the existing
[acceptance](../../engineering/acceptance-policy.md) and
[verification](../../engineering/verification-workflow.md) policies; generated design art
does not approve a screenshot baseline or establish implemented behavior.

### Phones and tablets (owner-approved, 2026-12-29)

The game needs a mouse and a keyboard. Until mobile support is delivered, a phone or tablet gets one welcome
page (#1478) at every address of the shipped game, also at the return address of Google, instead of the sign-in, the
menu and the world. The About page, the policies and the account preview keep their own addresses and stay open. The page is
presentation only: it asks Core for nothing, stores nothing and offers no way to continue anyway.

**Page.** From top to bottom: the authentication artwork with the logo, a laptop outline, "Your journey awaits.",
"Salimon is currently available on desktop and laptop computers only.", a divider, "Mobile support is coming", the
date, four tiles for days, hours, minutes and seconds, and "Until then, visit salimon.net on your computer to begin
your expedition." It uses the Deep Space colors, fits portrait and landscape, puts the tiles in two rows where four
do not fit, scrolls where the window is too low, and stays complete without its picture. Nothing on it is animated.

**Countdown.** The announced date is fixed: **12 June 2027, 12:00 UTC** (`2027-06-12T12:00:00Z`, 13:00 in London), the same
instant in every timezone. The time left is always read from that instant and the device's clock, at the start, every second and when the
tab comes back. It never goes below zero. Screen readers can read it, but the seconds are not announced. At the
target "Mobile support launch update pending" replaces the countdown, and the page stays. The date is an
announcement and not a delivery: only separate work that delivers mobile support may remove this page.

**Which devices.** The browser's own signals decide, once, while the page loads:

- A browser that names a phone or tablet system, or says that it is mobile, gets the page.
- A browser that claims to be a Mac or a Linux computer gets it only with a touchscreen whose finger is the main pointer. iPads and many
  Android tablets ask for desktop sites like this.
- Everything else counts as a computer: a narrow or zoomed window, a laptop with a touchscreen, a Windows hybrid, a Chromebook and every
  unclear device. The size of the window never decides.

This is a best guess and no security boundary. No signal is stored or sent.

### Local development/test menu and pause

The local development/test root page opens the main menu. Continue opens the existing expedition through
the same browser save lock and decoder used by the expedition route. The
opening status follows the actual storage operation. If another tab holds the
save or the expedition cannot load, the menu shows the failure and offers a
retry. The world presents loading and retry status for its own artwork.

New journey asks for confirmation when a save already exists. The new
expedition is validated and written as one save under the exclusive lock.
A save that changed after confirmation or a failed write preserves the previous
bytes. Settings remain independent of that replacement.

Pause stops the admitted expedition clock as before. Resume returns to play.
Settings and Help remain accessible while paused. Returning to the main menu
requires confirmation, checkpoints the expedition and releases the save lock.
The game uses `?scene=expedition` while playing so a refresh restores the
expedition directly. The menu background remains static under reduced motion.

## First-use guidance and help

Starting or continuing through the main menu enables optional first-use prompts.
The expedition shows one prompt at a time when its controls or context are
available. Before first use, the prompt can be dismissed. Completing an action
records its topic even if its prompt was dismissed. Progress is kept separately
from the expedition and survives reloads. General settings can hide prompts at
any time.

Open Help or press F1 to reach the field manual. Search the Surface, Survival,
Scout and Flight topics for the currently implemented controls and equipment.
Reset first-use guide clears topic progress without changing the saved
expedition or the preference to show prompts.

### Online guidance

The online game follows the same rules with its own topics: movement, gathering,
the entry door, safe logout in the pod, crafting, the Energy Core and storage, the
cockpit, flight, equipment, trading, the notebook, and hunger and tiredness. It teaches only what the
online game offers. A tip appears where its action is possible, one at a time,
and stays away while a window or a connection notice is open. Its progress is a
browser preference, separate from the local game's, and Core never learns of it.

Help (F1, or in the menu of the HUD) opens the field manual, the control reference and the reset. The
setting to show prompts is the shared General preference.
[`guide.ts`](../../../client/src/online/guide.ts) owns the topics and their
conditions.

A successful write briefly shows “Expedition saved.” A failure pauses the
expedition and offers a confirmed return to the last saved state. The main
menu can download the stored bytes before a player explicitly replaces an
unreadable save. The save lock and confirmation both protect another tab’s
changes.

Journey ended shows the recorded active time and retained region count, with
the pilot’s terminal condition or the Scout’s destruction. A pilot reset
requires confirmation and preserves the existing world ledger. A destroyed
Scout requires a separate new journey through the main menu.

The expedition interface wraps longer labels and keeps menus, panels and
focused controls usable at the supported scales. English menu, settings and
unavailable-state messages live apart from saved preferences and domain IDs.
Instrumentation uses tabular figures and adaptive distance and speed units.
Cargo readings keep kilograms throughout each comparison with gram precision.

The Field notebook shows deliberate notes and physical observations separately
from retained surface visits. Search covers only stored records. The cockpit
shows the current world or an admitted landing destination, live inertial speed,
and remaining simulation time for automatic takeoff and landing. Manual flight
has no arrival estimate.

The Archive, narrative awakening, Absenat and Hall, and Jump Drive remain
separate future mechanics. The journal and cockpit expose the currently
delivered observations and maneuver plans.

## Integrated expedition replay

The built cockpit-project replay in
[`survival-expedition.spec.ts`](../../../client/tests/survival-expedition.spec.ts)
starts at the menu and checks guidance, materials, Core and crafting, gear,
flight, a different surface environment, sheltered return, reload and terminal
recovery. The reduced-motion preference is set through the menu and checked
after reload. The replay retains original images, an audio recording, an
action trace, saved state and browser measurements in the test output. The
separate Vesper and Moon revisit checks use the built landing controls from
valid saved approaches.

Software-rendered measurements and recorded audio describe the test
environment. The owner reviews the artistic and audio reference decisions.
Physical GPU and listening qualification remain separate.
