---
title: "Validation matrix"
domain: "engineering"
status: engineering-guide
---

# Validation matrix

> **Current design (2026-12-08):** [Navigation and orbital flight](../specifications/navigation/navigation-design.md) governs future 3D world-view and programmed flight. Current browser capabilities are described in [implementation status](../implementation/current-client-status.md). Historical native evidence is in the [archive](../decisions/2d-migration-register.md).

> **Current browser scope:** Start with [code-checked implementation and validation routing](../implementation/current-client-status.md). Native crate, tooling and build sections below are historical; they require the archived revision and do not gate routine 2D work.

Follow the current [issue acceptance policy](acceptance-policy.md) for criterion
matrices, review in the active chat and current-revision evidence. For documentation-only
changes, check changed links/paths and semantic consistency; record runtime gates
as N/A with reasons when runtime behavior is unchanged.

## Verification ownership

Follow [cloud and human verification](verification-workflow.md): reproducible
Linux cloud checks are the default completion path (`auto-verification`).
Subjective reviews, physical OS/device experiments and explicit owner decisions
belong to instructed `human-verification` issues; return evidence to Codex.
References below to older native/M1 issue gates follow the current issue labels
and transferred ownership, not a blanket desktop prerequisite. Preserve actual
failures and context: software Vulkan cannot certify Metal or hardware FPS.
The existing native graphical commands below run the actual application on Linux;
no game-engine or browser migration is implied. Existing numerical budgets remain
in force for their stated workload/hardware.

Run commands from the repository root. Use `python3` on macOS/Linux where
`python` is not available, and `python` on Windows. Native builds require Python
3.10+, stable Rust 1.89+ with rustfmt/Clippy, locked Cargo dependencies, and the
[platform build prerequisites](https://github.com/mr-exception/salimon/blob/8f112bb6e6be9f813174efb47d706a8601930d04/scripts/BUILDING.md#platform-prerequisites).
Use Python 3.12 for tooling checks. Initial installation/builds require network access.

## Browser radar checks

For the fresh browser client use Node >=22.18 and `cd client && npm ci && npm test && npm run build`. Run `npx playwright install --with-deps chromium && npm run test:browser`, followed by `npm run test:browser:negative`. The deterministic seeded/fixed-clock navigation routes supplement existing desktop and production WebGL checks. See the [criterion matrix and mutation procedure](../../client/README.md#deterministic-navigation-regression-750). System Chromium can be selected with `CHROMIUM_PATH`; CI uses the lockfile-selected Playwright Chromium on Ubuntu 24.04. Revision-named results, originals, failure traces and negative-demonstration reports are retained for 14 days; record delivery results in the PR and keep original evidence in ignored local output or CI artifacts; do not commit new reports. Browser captures exercise the real WebGL canvas and identify the adapter. Software WebGL does not establish hardware performance. The native commands below are historical and do not gate the fresh client.

## Automatic CI

[Source build](https://github.com/mr-exception/salimon/blob/8f112bb6e6be9f813174efb47d706a8601930d04/.github/workflows/native-build.yml) runs one Ubuntu 24.04 job
on pull requests, main pushes and manual dispatch: `cargo build --workspace --locked`
in the debug profile. It uses Cargo caching, a 15-minute timeout and cancels
superseded runs for the same PR/branch. The same cached Ubuntu job also runs `cargo test --workspace --locked`, including
portable session E2E contracts (#347). Graphical suites remain periodic. It does
not stage executables, build release profiles or upload artifacts.

The separate [Periodic verification workflow](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/docs/periodic-ci.md) runs Linux tests,
model processing and graphical/smoke checks nightly, with CPU benchmarks and
macOS/Windows build verification weekly. It supports manual runs, summaries,
artifacts and a history dashboard, with optional GitHub Pages deployment. It has
no PR/push trigger. All local verification commands below remain available.

The new check name is **Source build (Ubuntu)**. If branch protection or rulesets
require the old `build (ubuntu-24.04)`, `build (macos-14)` or `build (windows-2022)`
checks, a maintainer must replace those requirements with the new check before
merging under that policy. This workflow change does not edit protection settings.

Historical report-local commands below require the commit linked by their report;
see [archived evidence references](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/reports/README.md#archived-evidence-references).
Current test fixtures live under `scripts/fixtures/` and preserve their original
machine context and unapproved budget status.

## Current required evidence

Use the active client package scripts and CI workflows for the exact revision. Record actual passed, failed and unrun checks. Future navigation acceptance must cover physics reference fixtures, energy accounting, stable orbit, capture/landing failures, 2D/site consistency, reconnect and multiplayer authority. See [navigation design](../specifications/navigation/navigation-design.md).


Historical implementation notes, superseded examples and original wording: [pre-cleanup version](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/docs/validation.md). They are not current implementation or new requirements.
