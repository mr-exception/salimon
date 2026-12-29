---
title: "Salimon — approved browser art direction"
domain: "specifications/experience"
status: mixed-contract
---

# Salimon — approved browser art direction

> **Navigation target updated 2026-12-08:** [interactive world view and orbital programs](../navigation/navigation-design.md) supersede prior forward camera/manual-flight assumptions; preserve the approved art, interface, discovery and narrative constraints that do not conflict. Existing browser flight remains the predecessor until migration.
Owner-approved 2026-11-26: six phases and implementation strategy, 151 decisions. This is the active forward art contract, not a claim of delivery. Existing domain specifications govern mechanics, identity, physics, save, permissions and knowledge. For presentation this and linked new contracts supersede incompatible historical native/3D authoring requirements; retain historical material as reference. [Current status](../../implementation/current-client-status.md) governs delivered behavior; [acceptance](../../engineering/acceptance-policy.md) governs QA. Strict overhead 2D main world; the online cockpit uses the [N1 interactive 3D world view](../navigation/navigation-design.md). The 360° panoramic sensor and orthographic radar are local/development predecessors. The [HUD/UI guide](hud-ui-style-guide.md) owns shared in-game presentation, including chamfered equipment and interaction surfaces.

## Phase 1 core visual identity
Grounded cinematic science fiction; stylized semi-realistic digital illustration, believable materials/proportions, restrained soft shading and texture, strong silhouettes, no heavy cartoon outlines, pixel art, photorealistic packs or decorative 3D meshes. Exact 90° overhead, no tilted furniture, no perspective distortion; ship bow up, character continuous facing, meter-based authoritative footprints, no resizing physics. Character approx 1.8 m height/0.6 m width as visual reference only, actual footprint authoritative; natural movement/breathing, brief smooth turn, no permanent health/name/selection rings. Same always-equipped suit indoors/outdoors, visible installed modules and equipped tools; modular layers and condition per [equipment](equipment-art-direction.md). Industrial graphite #303942, slate #788894, ivory #D8D5C4, ochre #B68B51 as illustrative starting swatches; functional cyan #65CBD5, caution #DDB65E, danger #CE6660, healthy #77A98B, existing HUD tokens authoritative. Planet palettes from physical materials, not ship colors. Warm maintained Scout vs unfamiliar exposed planet. Neutral baked material shading, separate contact shadows, dynamic environment and state lights. Detail hierarchy high player/interactive, medium structures/features, low background; readability over decoration. Human tech chamfered housings, replaceable panels, integrated connections, recessed screens, small marks, restrained functional accents. Alien language future. Permanent accessible cutaway, low-profile walls, fade obstructing tall objects ~150–250 ms to ~20–30% opacity, preserve collision and door state; no reveal of inaccessible/undiscovered interiors. Default natural object, hover thin cyan silhouette, selected stronger contextual cue; disabled reasons in menu, no persistent red labels. Distinct visual durability states and cosmetic aging independent per equipment guide. Priority gameplay correctness > readability > art consistency > illustrative realism > detail (scientific/domain physics never overridden). Cross-view shared planet composition/lighting/knowledge, different rendering techniques allowed. Explicit placeholders, screenshot review, no arbitrary neon/bloom, cyberpunk clutter, fake mechanics or rarity colors.

## Phase 2 production
[Art production](../../engineering/art-production-guide.md), [renderer evaluation](../../architecture/client/browser-rendering-architecture.md): reproducible offline asset pipeline, metadata, source scale, atlases, modular animation, versioning, caching, quality, rights and reference acceptance; PixiJS conditional, not mandatory.

## Phase 3 Scout and equipment
[Equipment and modular ship](equipment-art-direction.md): one starting Scout, expanded continuously, no complete ship purchase/craft packages. Modular artwork, interior, machinery, tools, iconography, state-driven visuals and initial reference slice; no construction mechanics authorized.

## Phase 4 planetary appearance
[Planetary environment](planetary-environment-art-direction.md) remains physical/environmental source; active browser art supplement [planetary visual production](planetary-visual-production.md) defines layered materials, seeded recipes, relief, regional continuity, weather, ecology, hazard cues, streaming and orbital consistency.

## Phase 5 atmosphere
[Audio and atmosphere](audio-and-atmosphere.md): silence, meaningful sound, physical context, motion, camera, warnings and browser lifecycle.
## Phase 6 player experience
[Player experience](player-experience.md): menus, playable awakening, optional help, free exploration, progression, narrative/Archive, travel, saves, death, branding, localization, recovery and settings.

## Scope and acceptance
No new combat, multiplayer, construction, power networks, ship packages, hydrology, weather/biology simulation, survival, universe expansion, mobile or business model through art changes. Future presentation requires underlying authorized domain; no fake mechanics. Owner approves reference families/style changes; agents produce consistent variations. [Delivery map](../../implementation/art-implementation-map.md) separates A–H dependencies. Exact performance, asset densities, chunk/zoom, codecs, timing, light and preset values are engineering targets to validate, not measured guarantees.
