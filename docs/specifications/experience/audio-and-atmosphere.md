---
title: "Game atmosphere and audio"
domain: "specifications/experience"
status: mixed-contract
---

# Game atmosphere and audio
Approved phase 5 (2026-11-26); [experience](experience-direction.md), [HUD](hud-ui-style-guide.md), [navigation](../../implementation/panoramic-navigation-design.md) and existing domain rules authoritative. Comfort in Scout, isolation outside, curiosity at discoveries, occasional real danger. Silence and continuous player control matter.

## Audio
Centralized Web Audio manager; lightweight library (e.g. Howler) conditional on testing, registry, persistent independent gain channels, spatial stereo, attenuation/room obstruction/filtering, crossfade, instance limits, reuse, disposal, autoplay unlock at first interaction. Initial volumes master 100, music 35, environment 75, machinery 65, character/tools 80, interface 50, warnings 85 percent; tune by review. WAV source, compressed browser-compatible runtime codec selected by test, mono positional where practical, stereo music, seamless loops, category loudness normalization, stable IDs/variations/playback rules, documented origin/rights; offline generation only, no build/runtime AI dependency. Footsteps per material 6–8 variants, mining 4–6, interaction 3–4, transfers 2–3, doors 1–2/model, recognizable warning per severity; small pitch/volume variation except warning identity.
Scout: low Core hum, mechanical Fabricator/bench, airflow, motor/lock doors, quiet cockpit electronics, restrained hull resonance, deep thrust vibration; habitation quieter. Local machinery stops when unsupported/unpowered; closed partitions attenuate. Outside: material footsteps, wind only with atmosphere, biological/geological sounds only with supported sources, vacuum no airborne sound; suit/contact/structure transmission remains. Crossfade door traversal 300–600 ms from actual location/door state, no leakage/life-support mechanic.
Minimal ambient electronic music, sparse melody/synth/orchestral textures, deliberate silence (illustrative 20–30% music time, not mandatory), cooldowns and fades; quiet routine, occasional calm Scout, significant discoveries, travel, known serious danger, return to safety and narrative revelation; no anticipation of unknown threats/spoilers. Independent mute. Loading no world audio until ready; first user gesture unlock; pause stops gameplay-driven sounds/fades ambient, hidden suspends presentation audio; resume current state, no stale replay; view switches preserve settings; death stops gameplay sounds. Domain owns simulation pause/offline behavior.

## Motion and feedback
Natural walk, smooth short turn, settle, breathing, tool/machine motion, restrained damage and collapse; visuals never delay controls. Smooth centered bounded follow, no auto rotation/aggressive look-ahead, keep player clear of HUD, instant option. Bounded smooth wheel zoom/reset, panel scrolling takes priority, no reconnaissance leak. Temporary cyan destination marker, rejected marker with reason, selected approach target, clear on arrival/cancel; no persistent paths/selection ring. 2D↔panoramic sensor transition 250–400 ms fade, no clock/camera reset or changed admission. State-driven engine startup/lift/acceleration/coast/landing/touchdown, no speed-based fake star streaks or airborne vacuum sound. Physical sky, sparse plausible stars, planet silhouettes and atmosphere, minimal overlays, no grid/overdone flare. Vibration rare: none routine, optional damage, light startup, restrained thrust, brief touchdown/collision; visual/input transforms consistent, disable option.
Warnings normal/advisory/warning/critical, actual exposure/protection/damage thresholds, persistent visual + controlled sound cadence, deduplicate; information transient, warning contextual, critical prominent; no focus theft or routine interruption. Fast dialog fades 100–200 ms, context menu immediate, confirmation/rejection/completion/tactile transfers, no hover sound spam.
Accessibility: independent music/environment/warnings etc, stereo/mono, camera smoothing, vibration off/reduced/full, flashing off/reduced, motion/interface effects off/reduced/normal, heat distortion off, particle reduction, essential non-color/non-audio cues. Initial values provisional. Seven acceptance scenes: quiet Scout, expedition, gathering, hazard, power loss, flight/landing, accessibility; test triggers/lifecycle/disposal and actual audible/visual review. No new simulation state or hazard mechanics.

## Browser audio foundation (#942)

The browser expedition uses a single native Web Audio graph shared across its
2D and cockpit views. Native Web Audio supplies gain buses, timed fades,
stereo panning, low-pass filters, decoded buffer reuse and direct lifecycle
control. A library such as Howler would simplify codec fallbacks and playback
conveniences, while adding a dependency and leaving the expedition's scope
and event management in application code. Help → Audio settings controls
independent gains and centered mono playback. Preferences use a separate
browser storage key from the expedition and remain independent of save versions.

The initial cues are short original mono sounds for the committed boarding-door
transition and the existing persistent survival warning. Visual warnings remain
available at zero gain and when the browser cannot play audio. The manager
drops cues before a trusted input unlock, discards pending sounds when the
view, visibility or play state changes, and stops audio on expedition end.
Sound observes the domain's existing state. Sound never advances it.

Authoring WAVs are in `art/sources/audio/`, and compressed runtime clips are in
`client/assets/audio/`. These original Salimon placeholders are redistributable
with the project. Encode mono runtime clips offline with
`ffmpeg -i SOURCE.wav -map_metadata -1 -ac 1 -c:a libmp3lame -b:a 64k CLIP.mp3`.
Opus at 32 kb/s was smaller for these two few-hundred-millisecond clips.
MP3 was chosen for broad browser decoding support and adds about 2.7 kB across
both clips compared with the Opus exports. Use codec and seamless-loop tests
when longer music or environmental content is authored.

## Scout acoustics

The listener uses the pilot's committed ship-local position. The Core hum follows
its reserve and final paid tick. The Fabricator and Gear Crafting Bench sound
only during admitted work. Cockpit electronics and their airflow use the
existing cockpit power state, independent of the industrial Core. The space
around the habitation is quieter because of source distance and the physical
partitions. The actual cutaway walls obstruct direct paths with gain attenuation
and low-pass filtering. Outside the hull, the lock or ramp can transmit its
nearby contact cue. Cabin loops fade out when the pilot crosses the open aft
door. There is no exterior airborne machinery track.

The six new WAVs are original Salimon synthesis with no third-party recordings.
The existing boarding motor and the short latch sample distinguish opening and
closing. Generate the source WAVs and browser clips offline from `client/` with
`node --experimental-strip-types scripts/scout-audio-sources.ts` and FFmpeg.
The one-second loops use periodic sources and lossless mono FLAC, which preserves
sample boundaries. The short door cues use mono MP3. Synthesis normalizes RMS
levels and limits peaks before encoding. The shipping build consumes the
checked-in clips, so FFmpeg is only needed when authoring new samples.

The Web Audio graph smooths positional gain, filtering and stereo pan separately
from the start and stop envelope. Voices follow committed power loss, pause,
visibility and expedition end. Displaying the panoramic view keeps compatible
Scout ambience in the same graph while retiring queued one-shot cues.

## Walking and gathering contact sounds

Footsteps use measured movement between admitted world updates. Pressing
against a closed door or other obstacle does not produce repeated footfalls.
The Scout deck, regolith, sand, rock and ice have six mono variants each.
Canonical v2 geology selects the surface family. Older saves use the established
regolith sound. The gathering tool uses four variants each for contact with
mineral and biological sources, following admitted work. Tool sound ends
when the work stops. Sound adds no item, collider, resource or save field.

Exterior footsteps and tools are heard through the suit and contact with the
surface. The shipped bodies have no atmospheric audio publication, so there is
no exterior wind or airborne ambience. Existing biological matter affects only
the tool contact sound. Actual passage across the open Scout door fades the
cabin in or out over 450 ms. Opening the door without walking through it plays
the door cue while the cabin mix stays stable. The character and tools channel
has its own volume. The sound bank uses the same offline synthesis workflow
as the Scout cues and is distributed with the project.

## Ambient music and discovery

Three original Salimon stereo tracks use the independent Music gain. The
presentation scheduler reads committed expedition ticks and makes a track
available for 14 seconds, then leaves at least 52 seconds of silence. Routine
music first becomes eligible inside Scout after 24 seconds. A new deliberate
landmark inspection or scanner-authorized contact selection, departure, visible
critical health, or recovery inside Scout can select a track when the cooldown
allows it. General notebook notes and unselected scanner contacts do not cue
music. Existing knowledge is seeded when a document opens. Events observed
while muted, paused, hidden or in cooldown are discarded. Music fades in and
out over 1.2 seconds and pauses with the expedition. No narrative cue plays
until the game publishes an approved, player-visible narrative event.

The stereo WAVs in `art/sources/audio/` are original compositions for Salimon
with no samples, third-party recordings or additional usage restrictions.
Regenerate source and 96 kb/s stereo runtime MP3s from `client/` with
`node --experimental-strip-types scripts/ambient-music-sources.ts` and FFmpeg.
Shipped MP3s are bundled from disk. Neither builds nor playback run synthesis.

## Surface camera and mouse feedback

Smooth follow and wheel zoom ease on the existing world ticks. The camera
bounds follow lag to keep normal movement near the center, while middle-mouse
pan stays available for inspection. With the world focused, Space resumes
follow and 0 restores the starting zoom. Help → Graphics settings offers
instant camera motion and off, reduced or full vibration. Vibration is off by
default and respects the operating system's reduced-motion preference.

A ground command shows a temporary diamond. A rejected destination shows a
cross for up to 1.5 seconds and the HUD gives the reason in text. Active
approaches mark the selected target until the command ends. The painted
foreground can take precedence over a target behind it. Pointer picking uses
the inverse transform of the same SVG group that draws the scene, including
any brief camera vibration after the pilot enters critical health. Routes
and collisions continue to use the established world coordinates.

## Interface feedback and warnings

The shared Interface gain controls short original cues for accepted drafts and
confirmations, rejected operations, committed deposits and withdrawals, and
newly completed Fabricator or Gear Bench work. A material-transfer cue requires
a successful save. The active dialog labels rejected, pending and committed
outcomes. Native focus and context-menu behavior remain immediate. Dialogs use
an opacity fade of 180 ms at Normal, 100 ms at Reduced and zero at Off. The
operating system's reduced-motion preference also takes effect.

The Warnings gain controls an advisory chime, a warning tone and a critical
pattern. The strongest published warning gets priority. Repeats use admitted
world ticks and are spaced at least 15 seconds for warnings or 8 seconds for
critical conditions. Advisory transitions play once. A change to a higher level
can sound early, with a minimum 750 ms gap. Current exposure, critical health,
scanner-authorized protection assessments and known navigation alerts use
existing thresholds. The HUD and modal text convey the warning at every gain.
Regenerate the original UI sound sources and bundled MP3s from `client/` with
`node --experimental-strip-types scripts/interface-audio-sources.ts` and FFmpeg.

## Cockpit transition and flight feedback

Switching between the Scout interior and panoramic sensors fades the view for
320 ms at Normal or 250 ms at Reduced. Off and operating-system reduced motion
show the incoming view immediately. The fade accepts pointer input through to
the live controls. View changes retain the same admitted clocks and observation
camera.

The cockpit instrument shows startup, automatic lift, forward or reverse
thrust, coasting and landing from the ship's actual state. The surface HUD
confirms touchdown when the landing returns the pilot to the interior. The load
meter follows the lift acceleration curve or signed manual thrust. The
Machinery channel uses original low-pass hull-transmitted startup, thrust,
landing and touchdown recordings. Thrust fades on coast, and flight sounds
require a listener inside Scout. A brief optional vibration follows startup and
touchdown. Ground shadows still require a playable surface binding. The overhead
dust effect requires committed touchdown on sampled basin regolith and respects
the particle and motion settings. Ice, rock and authored ground stay clear.
Regenerate the original flight WAVs, loop FLACs and one-shot MP3s from `client/`
with `node --experimental-strip-types scripts/flight-audio-sources.ts` and FFmpeg.

## Online sound

The online game ([#1308](https://github.com/mr-exception/salimon/issues/1308)) plays the same cues through the same
manager. [`online/sound.ts`](../../../client/src/online/sound.ts) reads them from the drawn frame, so only what Core
reported makes a sound. There is no pause online. A lost connection stops every sound until the character is back.

- The cabin follows the ship's charge and running jobs. Core tells these only to a character that may use the ship, so
  a guest hears doors, steps and flight, but no machinery.
- Core sends no throttle. The engine follows the part of each velocity change that gravity does not explain, so a
  Scout that waits in orbit for its landing is silent.
- A door sounds for everyone aboard and for anyone in reach outside, whoever moved it.
- Steps outside use the regolith sound of the authored landing zone.
- Warnings use the conditions that the HUD shows. Music has no discovery events yet, because landmarks and scanner
  contacts are not live.
- Panels sound when Core has settled a request, never on the click. Work that finishes out of sight stays silent.

## Reproduce the atmosphere review

Build the client, then run the production and cockpit projects from `client/`.

```sh
npm run build
SALIMON_EVIDENCE_DIR=test-results/atmosphere npm run test:browser -- \
  --project=production --project=cockpit tests/production.spec.ts tests/flight-feedback.spec.ts \
  --grep 'SCOUT-AUDIO-962|FIELD-AUDIO-963|MUSIC-964|FEEDBACK-966|FLIGHT-967|built audio settings' --trace on
```

The tests send keyboard and pointer input to the built client. The seeded
scenarios use the normal save loader and controlled clock. The evidence includes
browser captures and Web Audio voice records. WebM attachments contain Chromium's
post-master mix, including the actual gain and spatial processing. The test tap
mirrors the speaker connection into a recorder without replacing the connection.

| Scene | Inspect |
| --- | --- |
| Quiet Scout | Cabin loops are audible after a trusted gesture. Verify the quieter background before fabrication. |
| Expedition | Compare the opening and crossing of the aft door. The cabin fades on crossing, and outside steps use contact transmission. |
| Gathering | Listen for varied mineral contact and check that cancelling stops the work and preserves the committed mass. |
| Hazards | Compare the critical cue with the visible warning. The warning remains available without focus theft. |
| Power loss | Listen for the machinery stopping at the paid-tick boundary and check the written power status. |
| Flight and landing | Listen for the difference between startup, thrust, coasting and touchdown. Compare the instrument originals and the restored grounded state. |
| Accessibility | Review the muted-critical original and the mono, volume and reduced-motion cases. Essential warnings remain visible. |

Set playback volume to a comfortable level before listening. Record subjective
balance and intelligibility against the tested revision and state the playback
device. Report browser timing alongside its software or hardware renderer.
The WebM files support mix review. Speaker and headphone output require
separate device verification.
