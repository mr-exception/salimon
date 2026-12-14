---
title: "Planetary visual production"
domain: "specifications/experience"
status: mixed-contract
---

# Planetary visual production

> **Navigation target updated:** [orbital navigation and interactive 3D world view](../navigation/navigation-design.md) supersede earlier future ship-camera and flight-control assumptions. Retain all compatible design and art requirements.
Approved phase 4, 2026-11-26. Supplements [planetary environment](planetary-environment-art-direction.md), [canonical generation](../universe/canonical-planet-generation.md) and [renderer](../../architecture/client/browser-rendering-architecture.md). No new environmental mechanics. Use canonical versioned physical inputs + independent visual seed/algorithm version to derive reproducible material, palette, distribution, regional and orbital recipes; visual revision never moves resource, collision, player or save identity. No fixed planet classes or individually generated scene backgrounds.
Layer base material → blends → cracks/erosion/details → geological objects/deposits → biology → effects. Reusable rock, sand, dust/regolith, ice, basalt, organic material families; seamless varied textures, seeded rotation/tint, large-scale patterns, global coordinates; no visible grid or chunk seams. Natural gradual transitions except actual faults/cliffs/crater edges; relief through overhead shaded contours, erosion, shadows only corresponding to actual terrain, no walk-through fake cliffs. Material colors derive from geology/biology/illumination, unusual colors need plausible explanation, no random palette. Density based on geology/ecology, empty regions intentional; decorative density does not alter resources/obstacles. Deposits visible veins/organic silhouettes, distinguish nongatherable objects, depletion/remnant/marker/harvest visuals from saved state; no persistent decorative footprints/particles. Biological families coherent shape/growth/density, microbial mats/colonies possible, no fantasy forest assumption/new resource type. Rare natural landmarks from canonical data; artificial wrecks/narrative sites only approved world/narrative placement, no guaranteed interval.
Dynamic daylight from stellar position/rotation when available; different periods/tidal lock, minimum navigable visibility, local Scout lights, future suit-facing light requires separate mechanic/power approval. Natural viewport visibility, no strategy fog of war, respect physical occlusion and bounded zoom/knowledge; no graphics advantage or remote discovery. Vacuum sharp light/no airborne weather; atmosphere scattering/haze/cloud diffuse light as physically justified. Toxicity not automatically green, radiation not glowing; invisible hazards use suit instruments. Heat distortion/frost/fire/corrosion only justified and supported; exact exposure/protection/damage from domain. Weather particles follow authoritative wind/conditions, gradual transitions, no invented events/damage; low quality retains warnings; reduced flash/distortion/particles/shake. Hydrology unapproved. Sound per [atmosphere](audio-and-atmosphere.md).
Stream visible chunks + nearby preload, release distant visuals, global-coordinate reproducibility independent of arrival/load order, no physics existence by render availability. Zoom LOD removes decorative detail only, preserves essential object/cue/knowledge; chunk size/distance benchmark. Landing uses existing terrain/actual ship footprint, supports/shadows, material/thrust disturbance, no artificial circular pad/regeneration. Gas giants/stars not invented solid terrain; admission rules authoritative, extreme uns survivable environments may exist. 3D orbital texture from lower-resolution same canonical geology/ice/atmosphere/biology/regions, no hidden scanner information. 
Production: materials, composition, geological/resource families, transitions, streaming/LOD, lighting, atmosphere/hazard cues, orbit consistency, acceptance. Four reference environments starting site, airless, hazardous, cold; reuse existing bodies or dev fixtures for missing combos, no forced catalog expansion. Actual browser captures and domain invariants, not visual-only claims.

## Planetary material library

The version 1 recipe derives a palette, variation and quarter-turn per material family from the published terrain and geology identifiers and the independent visual seed. The recipe has its own content digest. It is derived at render time and carries no save, resource, collision or knowledge authority. Rock, sand, dust, ice, basalt and organic albedo have three periodic variations each. Each 64×64 tile represents an 8 m square at the authoring density. The organic library is available for use with confirmed biological art, so its presence carries no discovery information.

The checked-in PNG sources are generated with `node --experimental-strip-types scripts/planetary-material-sources.ts` from `client/`. The asset registry records origin, rights and revision. The existing build publishes the terrain category as a lossless WebP atlas with content-hashed URLs. Future art-only revisions can change the recipe algorithm version independently of the canonical planet publication.

## Streaming composition in the SVG adapter

The renderer blends dust, sand, rock, basalt and ice using canonical province weights. Each material samples the same periodic recipe in body-fixed coordinates, and local grade supplies the shade. Height and walking-grade contours are sampled from geology. The authored Vesper clearing retains its existing transition.

The current zoom and viewport select a bounded 5×5 visible window of eight-cell chunks and one adjacent preload. Neighbours share their boundary vertices. The adapter discards distant chunks and attenuates albedo texture at coarser zoom while retaining the physical contour and source cues. This presentation cache follows the camera. The separate geology cache, save, colliders, deposits and knowledge remain domain-owned.

## Geological and biological sprite families

The retained SVG sprite cache rasterizes the original vector sources in
`SurfaceObject.tsx` at the existing world-sprite density. Three bounded variants
per family derive from the stable entity ID. Ordinary rocks and scattered stones
use muted facets, mineral deposits use exposed bands, and the authored plate
colony uses layered growth. Existing decorative mats have subdued silhouettes
with no source cue. The supplied art uses repository-authored vector geometry
and palette, with no third-party images. Only the presentation reads the
committed source mass to choose intact, worked or remnant art; footprints,
gathering, marker placement and save records keep their existing owners.

Small scattered stones are presentation-only. Their slots are assigned inside
canonical surface cells with the visual seed, with density from existing
province weights. They are culled by the viewport and omitted on Low or at
coarse zoom. The physical terrain cues and domain entities draw above that
decoration, so a vein or remnant remains legible on every quality preset. The
scatter adds no interaction target, save field, collider, or discovery.

## Atmospheric and hazard feedback

The suit instrument reports each present hazard's coverage from the same
functioning installed protection and rate interpretation used by the scanner.
Exposure and damage remain separate admitted readouts from the session. These
instrument cues stay visible with reduced graphics and motion.

The separately built hazard test page demonstrates single-scattering from an
explicit optical column. A zero (vacuum) or unavailable column produces no
veil, and the display can suppress the optional effect. The current catalog
has environmental hazard rates but no physical atmosphere or wind publication.
Production haze, weather, and airborne particles await those inputs. Local
toxicity and radiation use the suit display and do not color the environment.

## Orbital and surface correspondence

The panoramic sky projects the existing canonical v2 geology and the same
material recipe as the walking view into 64×32 body-fixed albedo tiles. A
bounded WebGL atlas wraps longitude, clamps latitude, and shades the resolved
disk from the shared star direction. Its orientation follows the physical
body's published rotation at the Scout tick. Legacy publications and
uncatalogued optical objects use their existing swatches. Scanner identity and
contact occlusion stay with the existing owners. Atmospheric optics and
planet-wide biology await canonical data; local authored colonies and deposits
do not become orbital markers.

## Planetary acceptance references

Use the built client at 1280×800 and DPR 1 with the Playwright clock fixed to
the expedition fixture epoch. Capture these four references twice before
movement or changes to the scene.

| Reference | Source | Browser coverage |
| --- | --- | --- |
| Starting | Fresh Vesper expedition | `ART-961 starting` checks the safe clearing and Scout, then walks, interrupts mining, reloads and gathers from the same deposit. |
| Airless | Separate non-shipping optics fixture with a zero optical column | `ART-961 built airless` checks vacuum, then switches to unknown and atmospheric columns and suppresses optional detail. The production catalog supplies no pressure or optical column. |
| Hazardous | Caligo at the positive X equator from the canonical terrain publication | `ART-850 barren production` checks the suit warning, walks and reloads. Its wrong-material mutation must fail comparison. |
| Cold | Vesper Moon north polar region from the canonical terrain publication | `ART-850 ice production` checks subzero temperature, surface illustration, movement and reload. |

The Caligo pan and zoom case compares overlapping albedo pixels and measures
shared edges, chunk reuse and generation. The cell-crossing case verifies that
the same scatter and physical position return on reload. Built Land controls
cover descent, surface access and rejected admissions separately. The capture
tests retain originals, repeat comparisons, traces and raw state in the browser
test output. Work counts and compose times describe this browser run. Physical
GPU performance and subjective art review require separate qualification.
