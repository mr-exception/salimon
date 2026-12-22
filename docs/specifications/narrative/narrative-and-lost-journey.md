---
title: "Narrative canon: the lost journey"
domain: "specifications/narrative"
status: mixed-contract
---

# Narrative canon: the lost journey

> **Navigation target updated:** [orbital navigation and interactive 3D world view](../navigation/navigation-design.md) supersede earlier future ship-camera and flight-control assumptions. Retain all compatible design and art requirements.

> Historical native evidence is available in the [archive](../../decisions/2d-migration-register.md); current delivery is tracked in [browser status](../../implementation/current-client-status.md).


Status: **approved narrative direction, not a claim of implemented gameplay**. Source: owner story discussions, 2026-10-20/21. Related documentation issue #457. See [experience direction](../experience/experience-direction.md), [Archive and discovery](archive-recovery-and-navigation.md), [Absenat](absenat-and-hall.md), and [roadmap](../../implementation/experience-implementation-map.md).

## Premise and player knowledge

Salimon is a grounded cinematic science-fiction survival exploration sandbox with a vast, largely lonely universe. Each new run begins **outside a landed Scout on an unknown alien planet**, at an eligible canonical site randomly allocated within the approved 40–75 light-year starting zone from Earth. The [starting-zone contract](../universe/canonical-planet-generation.md#approved-starting-zone-placement-2026-12-21) owns allocation, survivability and reservation. The traveler has lost autobiographical memory of the journey, but knows they are a traveler, remembers Earth as **home**, and retains practical familiarity with operating their spaceship. Their personal identity/history, the landing, and what occurred after departing the Solar System are unknown. Do not force an explanation or imply practical amnesia.

**Earth is remembered but not charted**: the character does not know the current position or route to the Solar System. The game catalog's authoritative celestial coordinates must not implicitly become player discovery. The traveler has two viable independent long-term motivations: chart a route home to Earth, or follow clues to Absenat. They may also freely survive, travel and investigate unrelated locations. Neither storyline is a forced linear quest. If a mission requires a physical item, a later legitimate holder may use the same item for that mission purpose regardless of the original discoverer, subject to its other approved prerequisites. Mission-critical items do not expire automatically, including inside lost loot and wrecks; see [D1.7](../characters/character-lifecycle-d1.md#d17--primary-items) and [D2.2](../characters/loot-wreck-recovery-d2.md#d22--valuation-and-retention). If a globally unique mission-critical item is genuinely destroyed, the server may publish a new discovery opportunity only after the approved configurable delay and terminal uniqueness checks in D1.7; another player must physically discover it. Loss, abandonment or hiding does not trigger a replacement. This policy does not introduce a particular required artifact or change the approved endgame.

The Core remains lore canon: an unknown entity delivered a Core to Earth every 18 hours with the message **“Reach the Absenat, where everything started.”** Humanity used the extraordinary energy-storage technology; the Core, its sale/commercialization and the entity remain important to the larger mystery. Do not change origin/explanation without a later explicit decision. Absenat remains the final destination and gate ending.

**Future Stasis Pod continuity (2026-11-06):** A fresh run provisions its own functional, character-assigned [Stasis Pod](../characters/stasis-pod-and-transfer.md) **inside** the starting Scout, but **the opening scene remains outside the landed ship**. This is the first safe-logoff/spawn module; it must not rewrite the approved lost-memory premise or make the player wake inside the pod. Old intact ships from dead runs may persist in the shared world but are not inherited by new characters. Exact pod depiction and narrative explanation are **TBD**.

## Last intact voyage evidence

The physical Ship Archive holds ordinary logs and messages before the data break:
1. Departure from Earth orbit.
2. Passing/transiting Mars.
3. Ordinary ship maintenance, provisioning and unrelated/personal communications. Mundane records make the lost life believable; do not replace them with only exposition.
4. Leaving Solar System territory, the last intact outbound boundary record.

These records establish a historical departure, **not** a present-day route back, nor necessarily the traveler's ultimate intentions. Avoid assigning unapproved dates, addresses, named family members or specific long-distance trajectory.

## Historical chronology versus what can be proven

After Solar System exit, the proposed underlying past is:
1. A distress transmission was received with a location; the traveler diverted to investigate.
2. At the destination they found evidence/clues suggesting a wormhole might lead somewhere near Absenat.
3. While approaching or moving toward that possible wormhole, a hostile/warning communication arrived from a different distant origin claiming it was a **trap** and advising against passage.
4. The traveler distrusted the warning and continued the approach.
5. The later traveler wakes on the unknown planet.

**Critical retained ambiguity:** Whether the traveler actually **entered** the wormhole is itself an unresolved mystery. Earlier descriptions of passage are not binding fact. Do not encode “traversed wormhole” as certain history, log truth, gameplay tutorial text, achievement, or foreshadowing. Equally undecided are the reason for waking on the planet, whether the ship landed itself, who may have helped, what caused the memory loss, and what happened during the missing interval.

Separate:
- **Observed evidence:** recorded received packets, verified navigational/timestamp records, physical traces.
- **Message claims:** distress, promised wormhole shortcut, “trap” warning; neither is automatically true.
- **Traveler inferences:** possible route near Absenat, motives of sender, whether they entered the anomaly.
- **Unknown:** actual senders, intentions, origin and physics of wormhole, event sequence after approach.

## Opening recovery and investigation

The player encounters a physical Archive computer in the familiar Scout, then a power-hungry recovery need that motivates resource exploration. The approved first damaged-message investigations, in player-facing **recovery order**:
- **Recovered message 1:** location tied to the distress/accident site, giving a planetary investigation lead and possible evidence of the wormhole.
- **Recovered message 2:** a threatening or warning transmission from a separate distant location, providing a second place to explore. It asserts “trap” but its truth remains unverified.
- Further corrupted messages and broader clue chronology **are deliberately unspecified**; do not invent additional canonical revelations, mandatory steps or an automatic Absenat coordinate.

The chronology of the original traveler and the order in which the current player recovers fragments are different concepts. Site discoveries should deepen ambiguity and offer evidence, not require combat, NPC encounters or incessant quest markers. A possible wormhole pointing near Absenat is **not** proof of its destination.

## Narrative delivery and anti-spoiler rules

Favor inspectable logs, physical traces, instrument context, quiet environmental storytelling, and credible routine details. Avoid lore dumps, forced dialogue, constant objectives and exposition that knows more than the traveler. A recovered message should help the player investigate, not automatically fill every missing fact. No Hall of Absenat, gate interior or inscription mechanic is revealed in pre-completion UI, menus, tutorials, achievements, hidden disabled entries or incidental hints.

## Existing-document reconciliation

The older [project vision](../project-vision.md) Earth spawn and early Mars-first-quest assumptions are historical and superseded **for the new future opening**, not evidence that the current prototype already uses the alien start. The [approved universe expansion](../universe/universe-expansion-approved-design.md) provides the real-scale environment; the approved starting-zone allocator selects the actual awakening planet; the story adds memory loss and uncharted origins without changing astronomical truth. Neither the Absenat gate nor the wormhole is ordinary fast travel available on the ship. Any technology that traverses such a passage requires its own future, explicit physics/gameplay contract.
