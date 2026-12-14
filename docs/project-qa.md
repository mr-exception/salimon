# Open product and design questions

> **Current design (2026-12-08):** [Navigation and orbital flight](navigation-design.md) governs future 3D world-view and programmed flight. Current browser capabilities are described in [implementation status](current-client-status.md). Historical native evidence is in the [archive](2d-migration-register.md).

This page routes unresolved decisions. Do not retain completed task history here; record answers in owning contracts. Follow [issue completion](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/docs/coding-conventions.md#issue-completion-and-follow-up) and the existing GitHub dependency queue.

## Approved navigation — implementation and validation remaining

See [navigation decisions and open topics](navigation-design.md) for N1–N4. Do not reopen already approved propulsion, gravity, shared time, planetary identities or backend fundamentals. N1–N4 were approved on 2026-12-10. Numerical balancing, rotation coefficients, orbital tolerances and implementation validation remain; do not reopen approved design. J1–J4 product design is approved; numerical balancing and implementation remain. See [progression and expeditions](module-progression-and-expeditions.md).

## Other domains

- [Backend and persistence](backend-architecture.md), [recovery](backend-persistence-recovery.md), [authentication](backend-authentication.md) and [external configuration](backend-b1-configuration.md): follow existing explicit TBDs and owner handover.
- [Core/Fabricator](browser-core-fabricator-vertical-slice.md), [construction](scout-and-modular-construction.md), [equipment](spacesuit-and-hazards.md), [Stasis Pod](stasis-pod-and-transfer.md), [planet environment](planetary-environment-art-direction.md), [Jump Drive](jump-drive-and-interstellar-travel.md): retain owner-specific outstanding decisions in their owning documents.
- Legacy M1 profiling (#722), native save/reload scope (#268) and all previously recorded historic questions remain available in the pinned prior version below; not active browser prerequisites unless separately reopened. No legacy issue is closed by this cleanup.


Historical implementation notes, superseded examples and original wording: [pre-cleanup version](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/docs/project-qa.md). They are not current implementation or new requirements.

R1 unified item inventory approved 2026-12-11; [implementation and migration gates](unified-item-inventory.md) precede dependent economy and module progression work.

D1.1–D1.7 character lifecycle approved 2026-12-14; see [D1 contract](character-lifecycle-d1.md). Implementation and balancing remain. Future primary-item rarity/uniqueness distribution is deferred; D2 loot, D3 salvage and D4 recovery details remain open.
