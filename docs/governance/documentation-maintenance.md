---
title: "Documentation maintenance"
domain: "governance"
status: governance
---

# Documentation maintenance

> **Current design (2026-12-08):** [Navigation and orbital flight](../specifications/navigation/navigation-design.md) governs future 3D world-view and programmed flight. Current browser capabilities are described in [implementation status](../implementation/current-client-status.md). Historical native evidence is in the [archive](../decisions/2d-migration-register.md).

Each implementation PR updates the owning active contract and current status when behavior, commands, schemas or ownership change. Read the actual source/test owners; distinguish approved design, delivered browser, delivered backend, proposals and historical evidence. Keep one authority for each decision and link instead of duplicating implementation history.

## Same-PR author and reviewer gate

- Record documentation impact and changed behavior, source/test paths and owning specification; if no impact, state why and which sources were checked.
- Keep local links/anchors and commands valid at the resulting revision. Reference original historical evidence by immutable commit links, not current paths to retired files.
- Record actual acceptance results and remaining failures or unrun gates. Do not claim a green test or historical feature implies current end-to-end delivery.
- Use GitHub issues for task ownership and dependencies, PR descriptions or one review comment for completion summaries, and CI artifacts (normally 14 days) for generated logs/screenshots/traces. Do not commit past-task report directories. Maintained test baselines and fixtures belong with their owner, not in reports.
- When a requirement is replaced, update the owning contract and link the old version only if needed. Outstanding decisions belong in [project Q&A](../pending/project-qa.md) or their current domain contract. Use [acceptance policy](../engineering/acceptance-policy.md) and [verification workflow](../engineering/verification-workflow.md).

Historical native documentation tooling and evidence are retained in the pinned archive, not active gates.


Historical implementation notes, superseded examples and original wording: [pre-cleanup version](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/docs/documentation-maintenance.md). They are not current implementation or new requirements.
