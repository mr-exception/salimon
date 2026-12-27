---
title: "Product Requirements"
domain: "specifications"
status: mixed-contract
---

# Product Requirements

> **Current design (2026-12-08):** [Navigation and orbital flight](navigation/navigation-design.md) governs future 3D world-view and programmed flight. Current browser capabilities are described in [implementation status](../implementation/current-client-status.md). Historical native evidence is in the [archive](../decisions/2d-migration-register.md).

## Product direction
- The game is browser-based, with illustrated overhead 2D planetary/interior gameplay and an interactive 3D celestial navigation view. The approved target is a shared server-authoritative multiplayer universe.
- The primary experience combines **space exploration** and **survival**.
- The world should follow a **realistic / believable direction** rather than arcade-only rules.
- Players can own, upgrade, customize, and eventually build or structurally modify spaceships.
- Players can collect resources from **asteroids, space, and planets**.
- Players can interact with **NPCs** in the world.
- Multiplayer is a foundational design requirement, including shared time and persistent world state.
- The project is developed through **small, reachable phases**.
- Every phase must have a clear goal and a bounded set of tasks.
## Current playable implementation

See [current browser status](../implementation/current-client-status.md) for verified functionality. The shipped client is an online game: it requires a sign-in, and Core owns the world, including the redesigned flight programs of the starter planet. Public hosting is not established. The Jump Drive is [not in the first online release](navigation/jump-drive-and-interstellar-travel.md#not-in-the-first-online-release-approved-2026-12-26). See [delivery status](../STATUS.md).

## Planning rule
A phase should produce a demonstrable improvement to the playable application. Avoid phases that are only broad infrastructure projects unless that infrastructure is required to unlock the next playable goal.
## Engineering quality rule
- Development must include automated testing continuously as modules and packages are built.
- Every module/package should have focused unit tests for the logic it owns.
- Bug fixes and fragile behavior should be protected with regression tests so previously solved problems do not silently return.
- Cross-module contracts and important integrations should have contract/integration tests where appropriate.
- Test creation and test maintenance are part of the implementation task itself, not a separate optional cleanup phase.
- A task or module should not be treated as complete if its important behavior cannot be automatically verified.
## Documentation flow
1. Resolve open design questions in **Project Q&A**.
2. Update the relevant system specification.
3. Define or refine the next small phase.
4. Break that phase into tasks in **GitHub issues**.
5. Complete and validate the phase before expanding scope.


Historical implementation notes, superseded examples and original wording: [pre-cleanup version](https://github.com/mr-exception/salimon/blob/3434c4b45a42539236d97e8d9298c758a9fddc3c/docs/product-requirements.md). They are not current implementation or new requirements.
