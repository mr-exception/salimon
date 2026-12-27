---
title: "Complete browser player experience"
domain: "specifications/experience"
status: mixed-contract
---

# Complete browser player experience

> **Navigation target updated:** [orbital navigation and interactive 3D world view](../navigation/navigation-design.md) supersede earlier future ship-camera and flight-control assumptions. Retain all compatible design and art requirements.
Approved phase 6, 2026-11-26. Future presentation targets; preserve [narrative](../narrative/narrative-and-lost-journey.md), [Archive](../narrative/archive-recovery-and-navigation.md), [endgame](../narrative/absenat-and-hall.md), [HUD](hud-ui-style-guide.md) and actual gameplay/save contracts.
 
Minimal cinematic main menu with celestial background/static reduced-motion option; Continue, New journey, Settings, Credits; no spoilers, promotions or forced accounts. Playable awakening with short fade, unfamiliar environment, equipment, Scout shelter, physical investigation and fragmented records; actual approved start conditions govern. Optional short contextual first-use guidance for movement/right click, gathering, weight/storage, Core, crafting, hazards, cockpit, takeoff; dismiss without immediate repeat, completion tracked on actual action, preserve preferences, new mechanic guidance, searchable/reopenable help by category. No mandatory tutorial campaign.
Self-directed immediate needs, personal objectives and narrative leads; no compulsory quests, XP gates, daily missions or permanent quest arrows. Progress through equipment, knowledge and continuous expansion of same Scout; no packaged ship classes. Prepare future character/ship naming, suit cosmetics and personal decorations, not initial character creation/customization UI.
Narrative through physical places, records, signals, Archive and rare sites; distinguish confirmed, incomplete, unverified and corrupted; no forced explanations. Searchable structured Archive (recovered facts) separate from expedition journal (player observations/visits); respect scanner knowledge. Discovery confirmation scaled to significance, optional notes, restrained music for major discoveries, no confetti or artificial rewards. During travel support existing onboard actions, truthful location, velocity, destination, estimated duration if calculable, energy and warnings; no new autopilot/time acceleration. Jump Drive quantum staging follows approved separate contract.
Initial loading truthful progress/error/retry, no artificial delay; seamless ordinary movement/door/flight, short sensor transition. Pause menu Resume, Settings, Controls/help, Return to main; preserve current pause semantics, future multiplayer separate. Settings independent of journey: graphics, audio, controls, accessibility, general/tutorial/language. Persistent preferences, accessible scale, key/mouse settings subject to existing controls. Autosaves use existing persistence, temporary verified saving indicator, truthful failure and recovery, Continue, confirmation before destruction; no new slots/cloud checkpoints. Refresh restores valid save, single-writer tabs, compatible update, GPU recovery, missing asset fallback/essential error, unsupported browser explanation, corrupted save safe options; never silently reset/overwrite. 
Death restrained Journey ended with actual cause and available location/duration/visited/distance stats, no invented metrics, explicit new journey and existing terminal/reset rules; no resurrection/rollback. Absenat/Hall distinctive ending with actual record, closure and music; no spoilers, mechanics separate.
UI consistent empty/loading/unavailable/error states with explanation/action, no raw exceptions. Desktop-first CSS viewport targets 1280x720 minimum, 1366x768, 1920x1080 reference, 2560x1440, 3440x1440, 3840x2160; no stretch, bounded HUD scale, usable panels, mobile deferred. Readable sans-serif, tabular numerals, existing adaptive SI formats authoritative; locale-ready strings separate from art/domain, variable length, number formatting, future direction/fonts; English initially, translations separate.
Branding: minimal wordmark with orbital symbol, mono variant, favicon, app icon, social preview, typography/spacing, owner-approved reference package, no spoilers. Website shares identity but prioritizes usability, actual gameplay screenshots vs clearly labeled concept, description/version/credits; no misleading marketing. Avoid engagement pressure, FOMO, login rewards, artificial timers, excessive notifications, intrusive promotion; business model separate.
Acceptance: built actual-control start → guidance → gather/store → Core/manufacture → protection → exposure → safe return → cockpit → takeoff/travel/land → second environment → save/reload → accessibility/death; future narrative/endgame only when underlying contracts delivered. Actual screenshot/audio/functional evidence, not unit tests alone.

## Player settings

Open Help during an expedition to find Graphics, Audio, Controls, Accessibility
and General settings. Graphics quality and audio gains retain their existing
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

The root page opens the main menu. Continue opens the existing expedition through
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

Help (F1) opens the field manual, the control reference and the reset. The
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
