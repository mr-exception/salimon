# Authority map

| Domain | Governing target | Additional required reading |
| --- | --- | --- |
| Character lifecycle | [D1](../specifications/characters/character-lifecycle-d1.md) | [Pod transactions](../specifications/characters/stasis-pod-and-transfer.md), [persistence](../architecture/backend/backend-persistence-recovery.md), [cockpit](../specifications/navigation/cockpit-navigation-and-reconnect.md) |
| Loot, wreck recovery, docking and relative navigation | [D2](../specifications/characters/loot-wreck-recovery-d2.md) | [D1](../specifications/characters/character-lifecycle-d1.md), [R1](../specifications/inventory/unified-item-inventory.md), [N1–N4](../specifications/navigation/navigation-design.md), [progression](../specifications/spaceships/module-progression-and-expeditions.md), [persistence](../architecture/backend/backend-persistence-recovery.md) |
| Inventory | [R1](../specifications/inventory/unified-item-inventory.md) | [gathering](../specifications/inventory/resource-inventory-and-gathering.md), [machine predecessor](../implementation/browser-core-fabricator-vertical-slice.md), [construction](../specifications/spaceships/scout-and-modular-construction.md) |
| Flight | [N1–N4](../specifications/navigation/navigation-design.md) | [power](../specifications/navigation/flight-physics-and-power.md), [jump](../specifications/navigation/jump-drive-and-interstellar-travel.md), [progression](../specifications/spaceships/module-progression-and-expeditions.md) |
| Backend | [architecture](../architecture/backend/backend-architecture.md) | [authentication](../architecture/backend/backend-authentication.md), [persistence](../architecture/backend/backend-persistence-recovery.md) |
| Current browser | [status](../implementation/current-client-status.md) | Source/tests linked by status; distinguish fixtures from integrated features |

## Migration review
Baseline: [9e6f08296045f0e3040cee7f42ec3179145faf05](https://github.com/mr-exception/salimon/tree/9e6f08296045f0e3040cee7f42ec3179145faf05/docs). Older documents mix approved requirements, historical examples, proposals and implementation evidence. Audit remaining raw-gram buffers, machine schemas, flight examples and presence wording against R1, N1–N4, J1–J4 and D1. Never silently interpret predecessor behavior as the future target. Report unresolved contradictions with exact references and obtain owner approval. Relocation alone does not establish semantic completeness.

## Review status
All 66 topic documents have been assigned canonical categorized paths; the legacy paths are compatibility links. Explicit stale D1 and R1 wording in selected contracts has been corrected, but the semantic audit and exhaustive link/anchor validation remain pending. Mixed contracts must be reviewed section-by-section before claiming complete consolidation.
