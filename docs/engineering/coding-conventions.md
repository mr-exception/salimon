---
title: "Coding conventions"
domain: "engineering"
status: engineering-guide
---

# Coding conventions

> **Current design (2026-12-08):** [Navigation and orbital flight](../specifications/navigation/navigation-design.md) governs future 3D world-view and programmed flight. Current browser capabilities are described in [implementation status](../implementation/current-client-status.md). Historical native evidence is in the [archive](../decisions/2d-migration-register.md).

## Active browser/2D TypeScript conventions

The active game uses React, TypeScript, Vite, a fixed-step top-down world and a separate Three/R3F panoramic cockpit (orthographic radar is an isolated flight fixture). Read [browser code owners](../implementation/current-client-status.md) and [navigation design](../specifications/navigation/navigation-design.md).

- Keep deterministic world/ship-local frames, stable entity IDs, interaction/collision footprints and fixed tick rules in pure domain owners; the SVG/React presentation cannot mutate the source of gameplay truth.
- Keep 3D observation behind cockpit authority. Mounting/unmounting a view never reinitializes ship physics, positions or persistent player state.
- For live gameplay and fresh browser journeys use [R1](../specifications/inventory/unified-item-inventory.md): positive whole-item counts and stable equipment identities, with integer grams only for trusted unit/payload mass. Gram-quantity machine boundaries remain in legacy local fixtures only. Preserve one 10 kg / 12 shared-slot player inventory, no volume constraints. Resource transfers and depletion are atomic, revision-bound and verified under failed writes and reloads.
- Separate proposed ship buffers and modules from active functionality. A visible Core, Fabricator or storage case is not working power, crafting or transfers. Do not invent item masses, suit recipes, module capacities or power rates.
- Browser verification: Node >=22.18; `cd client && npm ci && npm test && npm run build` plus affected Playwright suites and original evidence. Do not impose legacy native/M1 signoff as a routine cloud gate.
- Update source-status and migration register in the same PR when a feature actually ports.

## Responsibility, units and validation

Keep domain logic independent of rendering and network I/O; stable identifiers, deterministic input order, explicit SI units and reference frames; trusted integer-gram physical mass, R1 whole-item quantities for live and fresh local play, and exact funded energy accounting. Add focused unit/integration/regression checks and update owning docs in the same PR. Follow [backend architecture](../architecture/backend/backend-architecture.md) for server ownership and [documentation maintenance](../governance/documentation-maintenance.md) for evidence.

## Issue completion and follow-up

Follow the current [acceptance policy](acceptance-policy.md) and
[two-label verification workflow](verification-workflow.md). Independent review
and passing current-revision mandatory checks precede QA acceptance; keep
implementation issues open until the accepted delivering PR merges.
`auto-verification` means AI executes cloud checks and creates/updates a PR and
issue. `human-verification` means an issue gives ordered review/capture steps;
the person returns evidence to Codex for assessment and an issue update. Codex
opens a PR when repository documentation, evidence, code or baselines change;
only a complete evidence-only human decision requiring no repository change may
close directly, with reviewer/date, provenance, outcomes and evidence retained
in the issue. This is the sole exception to the report-file/PR rules below.

Deliver an issue's completed work in the current PR and close the source issue
on merge, using a closing reference such as `Closes #123` in the PR description.
Required implementation or cloud acceptance failures keep the source issue
incomplete. Separately scoped release qualifications or explicitly approved
scope changes may transfer to a linked follow-up before source closure; preserve
original requirements and never turn transferred/unrun checks into passes.

For each follow-up:

- Give it a focused title, the exact unresolved requirement or decision,
  acceptance criteria, relevant evidence and any explicit blockers.
- Link back to the source issue, delivering PR and completion report. Link the
  follow-up from the source issue's completion update, PR and report as well.
- State which original acceptance criteria passed and which were transferred.
  Preserve failed, skipped and unrun checks and their reasons. Closing the
  source issue records delivery and transfer of remaining scope; it does not
  turn those checks into passes, approve a pending decision or waive a limit.

Update affected dependency links so work blocked by an unresolved point follows
the new issue rather than treating the closed source issue as a resolved blocker.
Keep unresolved product/architecture questions in [Project Q&A](../pending/project-qa.md)
linked to the follow-up until a decision is made. Preserve historical reports
as evidence at their recorded revision; current workflow belongs here.

For example, a cloud-verified optimization may deliver while a linked human
issue owns reference-hardware qualification. A failed required cloud timing
gate still blocks acceptance; a follow-up cannot waive it.

## Task completion reports

Put new completion/validation records in the delivering PR description or one
maintained PR comment, following [acceptance policy](acceptance-policy.md).
Record tested SHA/head/base, criteria, commands/results, same-session review,
limitations and documentation impact. Link the issue to this PR record. Do not
add new committed reports or evidence-only folders; retain historical reports.
Original logs/captures belong in ignored `client/test-results/` and existing CI
artifacts (14-day retention). Required tests, fixtures and approved baselines
remain versioned with their owning source. CI tracking belongs to the user.

Historical implementation notes, superseded examples and original wording: [pre-cleanup version](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/docs/coding-conventions.md). They are not current implementation or new requirements.
