# Authority map

| Domain | Governing target | Additional required reading |
| --- | --- | --- |
| Character lifecycle | [D1](../specifications/characters/character-lifecycle-d1.md) | [Pod transactions](../specifications/characters/stasis-pod-and-transfer.md), [persistence](../architecture/backend/backend-persistence-recovery.md), [cockpit](../specifications/navigation/cockpit-navigation-and-reconnect.md) |
| Loot, wreck recovery, docking and relative navigation | [D2](../specifications/characters/loot-wreck-recovery-d2.md) | [D1](../specifications/characters/character-lifecycle-d1.md), [R1](../specifications/inventory/unified-item-inventory.md), [N1–N4](../specifications/navigation/navigation-design.md), [progression](../specifications/spaceships/module-progression-and-expeditions.md), [persistence](../architecture/backend/backend-persistence-recovery.md) |
| Inventory (whole-item counts; grams only for physical mass, including all raw resources) | [R1](../specifications/inventory/unified-item-inventory.md) | [online panels](../implementation/current-client-status.md#online-ship-and-inventory-panels), [construction](../specifications/spaceships/scout-and-modular-construction.md) |
| Flight | [N1–N4](../specifications/navigation/navigation-design.md) | [power](../specifications/navigation/flight-physics-and-power.md), [jump](../specifications/navigation/jump-drive-and-interstellar-travel.md), [progression](../specifications/spaceships/module-progression-and-expeditions.md) |
| Backend | [architecture](../architecture/backend/backend-architecture.md) | [authentication](../architecture/backend/backend-authentication.md), [persistence](../architecture/backend/backend-persistence-recovery.md), [client migration](../architecture/backend/client-migration-contract.md) |
| Delivery status | [Capability status](../STATUS.md) | Source/test owners, issue/PR evidence; not a specification |
| Current browser | [status](../implementation/current-client-status.md) | Source/tests linked by status; distinguish fixtures from integrated features |
| In-game presentation / interaction surfaces | [HUD and equipment UI style guide](../specifications/experience/hud-ui-style-guide.md) | [Player experience / Deep Space menu](../specifications/experience/player-experience.md), [R1](../specifications/inventory/unified-item-inventory.md), [D1](../specifications/characters/character-lifecycle-d1.md), [N1–N4](../specifications/navigation/navigation-design.md); behavior remains with its owning specification |

## Migration review
Baseline: [9e6f08296045f0e3040cee7f42ec3179145faf05](https://github.com/mr-exception/salimon/tree/9e6f08296045f0e3040cee7f42ec3179145faf05/docs). Older documents mix approved requirements, historical examples, proposals and implementation evidence. Audit remaining machine schemas, flight examples and presence wording against R1, N1–N4, J1–J4 and D1. Never silently interpret predecessor behavior as the future target. Report unresolved contradictions with exact references and obtain owner approval. Relocation alone does not establish semantic completeness.

## Review status
Topic documents have canonical categorized paths. Superseded inventory and machine specifications and their compatibility links have been removed. Selected stale D1, D2, R1, navigation and backend delivery claims have been reconciled. The current [pending register](../pending/project-qa.md) lists unresolved decisions; a complete section-by-section semantic audit remains pending. Mixed contracts must be reviewed section-by-section before claiming complete consolidation.
