---
title: "Salimon delivery status"
domain: "implementation"
status: implementation-record
---

# Delivery status

Reviewed against main [76d7a51](https://github.com/mr-exception/salimon/tree/76d7a51f994855069481b9ef6dd4045db6507f81) on 2026-12-21. This is a capability index, not a specification, issue tracker or declaration of release readiness. [Open issues](https://github.com/mr-exception/salimon/issues?q=is%3Aissue+is%3Aopen) and [PRs](https://github.com/mr-exception/salimon/pulls) own work and evidence. Update this page when a capability boundary changes; link its owning contract rather than copying its rules.

**State vocabulary:** browser-local = available on the current normal local client; internal = implemented/tested behind a domain or qualification boundary; integrated = composed at the actual production entry point with authoritative dependencies; qualified = acceptance evidence for the selected revision, including live/human gates where required. A merged PR or closed issue alone does not establish integration or qualification.

## Browser

The normal browser route remains an independently deployed local game until B8. See [browser source and validation](implementation/current-client-status.md). Legacy saves and isolated previews are not evidence of fresh-journey or online behavior.

| Capability | Delivered boundary | Remaining |
| --- | --- | --- |
| 2D Scout/planet traversal, exploration, hazards and survival | Browser-local, including local persistence and cockpit presentation | Authority migration B4/B8 |
| R1 inventory, gathering, storage, Core and crafting | Fresh browser journeys use counted items and direct machine sourcing; earlier saves retain predecessor paths | Authoritative transactions B4.3–4.4 and client migration; approved fresh-start cutover, no local-save import |
| N1–N4 | World-view and site selection previews; funded shared physics, flight programs, takeoff/landing and offline qualification slices | Production flight/power/survival composition B4.5, shared restart B5.2, B8 |
| J1–J4 | Jump Drive domain and construction/panel integration, module upgrade/wear/repair, energy economy and reserve/emergency/journal slices | Live funded programs, balance and B4.5/B8 migration |
| Art, experience and audio | Browser deliveries and reference-scene validation | Product-specific future visual work and actual online acceptance |
| Account UI | Opt-in private account preview ([#1203](https://github.com/mr-exception/salimon/issues/1203)), no gameplay admission | B8 shipping cutover |
| Narrative, Archive/Hall, multiplayer interactions | Approved/deferred product scope where specified; not a claim of full playable delivery | Follow owning specifications and issue queue |

## Backend

The compiled Core entry point supports explicitly configured authentication; public registration and online gameplay are **not established** by this record. [Core README](../core/README.md), [B1 validation](../core/B1-validation.md), [architecture](architecture/backend/backend-architecture.md), [persistence](architecture/backend/backend-persistence-recovery.md).

| Phase | Current boundary | Remaining work |
| --- | --- | --- |
| B1 accounts and mail | Deployable auth composition, encrypted recovery ingress, durable mail worker, SNS processing with an [SQS consumer](../core/B1-validation.md#automatic-bounce-and-complaint-intake-1237), migrations and maintenance; [PR #1228](https://github.com/mr-exception/salimon/pull/1228) | Owner-reported [external configuration checklist](architecture/backend/backend-b1-configuration.md#owner-configuration-status); live SQS queue setup and qualification, not yet run; owner-run staging provider, restore and rollback results not verified in [PR #1231](https://github.com/mr-exception/salimon/pull/1231) / [#1202](https://github.com/mr-exception/salimon/issues/1202) |
| B2 character and pod | Internal atomic run provisioning, all-item custody without protected exceptions (D1.7), lifecycle, power/wear, logout and transfer ([#1164](https://github.com/mr-exception/salimon/issues/1164), [#1167](https://github.com/mr-exception/salimon/issues/1167), [#1173](https://github.com/mr-exception/salimon/issues/1173)) | Live player drop and trade commands |
| B3 canonical world | Shared catalog, published site/frame/epoch and fenced arrival reader [PR #1232](https://github.com/mr-exception/salimon/pull/1232). [Starter publication and atomic allocation](architecture/backend/backend-authentication.md#b22-internal-starter-provisioning) | Live actor and scanner/reach dependencies [#1210](https://github.com/mr-exception/salimon/issues/1210), [#1211](https://github.com/mr-exception/salimon/issues/1211) |
| B4.1 scheduler | Internal 60 Hz simulation owner with explicit limits, fence and tick/TT epoch; [PR #1229](https://github.com/mr-exception/salimon/pull/1229) | Live domain composition, transport |
| B4.2–4.5 gameplay | [Live walking, collision, boarding, door, pod entry and pilot seat](architecture/backend/backend-architecture.md#live-character-admission) for admitted characters ([#1211](https://github.com/mr-exception/salimon/issues/1211)), and [gathering from shared outcrops](architecture/backend/backend-architecture.md#live-gathering) with [transfers to and from ship storage](architecture/backend/backend-architecture.md#live-item-transfers) ([#1212](https://github.com/mr-exception/salimon/issues/1212)). [Live Energy Core, Fabricator and Gear Bench](architecture/backend/backend-architecture.md#live-ship-machines) with the approved starter Core, fuel, crafting from shared stock and single claims, and [live gear](architecture/backend/backend-architecture.md#live-gear) with storage, suit repair and the gathering tool upgrade ([#1213](https://github.com/mr-exception/salimon/issues/1213)). Existing inventory, ship command, physics and equipment foundations. [Live health, hunger, rations and tiredness](architecture/backend/backend-architecture.md#live-health-hunger-and-tiredness). [Live takeoff, orbit and landing](architecture/backend/backend-architecture.md#live-flight) of the starter Scout, with crashes that leave a wreck. Core shares the browser's hazard rules, not yet run by the live region | [Ship modules](architecture/backend/backend-architecture.md#live-ship-modules) have a live condition, with wear and repairs of the Core and thrusters, and upgrades of both and of the storage. The [Stasis Pod](architecture/backend/backend-architecture.md#live-stasis-pod) draws power, wears, fails, and can be repaired and upgraded ([#1214](https://github.com/mr-exception/salimon/issues/1214)). Landing on other sites, live hazards and the scanner need approved values [#1280](https://github.com/mr-exception/salimon/issues/1280) |
| D2 / B4.6 | Internal physical loot and wreck custody, rendezvous, boarding, ship-to-ship and ship-to-station docking and funded remote stabilization ([#1176](https://github.com/mr-exception/salimon/issues/1176), [#1177](https://github.com/mr-exception/salimon/issues/1177), [#1178](https://github.com/mr-exception/salimon/issues/1178), [#1179](https://github.com/mr-exception/salimon/issues/1179), [#1180](https://github.com/mr-exception/salimon/issues/1180), [#1181](https://github.com/mr-exception/salimon/issues/1181), [#1182](https://github.com/mr-exception/salimon/issues/1182); [PR #1230](https://github.com/mr-exception/salimon/pull/1230)) | [Live loot](architecture/backend/backend-architecture.md#live-loot) can be seen and taken ([#1215](https://github.com/mr-exception/salimon/issues/1215)). Live wreck boarding, docking, stabilization and loot lifetimes [#1282](https://github.com/mr-exception/salimon/issues/1282); internal station docking [#1225](https://github.com/mr-exception/salimon/issues/1225) still needs qualified port geometry and limits |
| B5 checkpoint and offline | [Fenced physical checkpoints, causal replay and Chrony-backed restart clock](architecture/backend/backend-persistence-recovery.md#internal-core-checkpoint-composition) | Hosted clock qualification and live domain advancement [#1207](https://github.com/mr-exception/salimon/issues/1207) |
| B6 transport and presence | [Opt-in authenticated WebSocket and shared protocol](architecture/backend/backend-architecture.md#internal-gameplay-websocket) with [live character admission, presence and shared visibility](architecture/backend/backend-architecture.md#live-character-admission) at the compiled entry point, off by default. [Two-browser acceptance on a slow, reordering network](../core/README.md#checks) | Qualified network budgets and client cutover |
| B7 integrated backend | Not yet qualified as a composed system | [#1216](https://github.com/mr-exception/salimon/issues/1216) |
| B8 online client | Private account preview, and an [opt-in `/online` page](implementation/current-client-status.md) for walking in the shared world ([#1217](https://github.com/mr-exception/salimon/issues/1217)), off by default | Online gameplay [#1218](https://github.com/mr-exception/salimon/issues/1218), authenticated fresh-start cutover (no local-save import; retain valid backend accounts) [#1219](https://github.com/mr-exception/salimon/issues/1219) |
| B9 rollout | Not qualified | Owner-operated private rollout [#1220](https://github.com/mr-exception/salimon/issues/1220) |

## Integration gates

- Follow the actual GitHub dependencies, not numerical phase labels. B5.2 offline advancement and B3.2 starter allocation build on B5.1 checkpoint recovery. B6.2 integrates those foundations with the WebSocket transport.
- [#1202](https://github.com/mr-exception/salimon/issues/1202) is closed after the staging runbook merged, but the delivering PR explicitly records all live acceptance criteria as unverified. Keep private rollout gated on revision-bound owner results.
- [#1204](https://github.com/mr-exception/salimon/issues/1204) is closed after the fenced world reader merged; its PR records the live scanner/actor/reach acceptance as outstanding. B6.2/B4.2/B4.3 must supply those dependencies.
- Hosted CI and live services were not rerun by this documentation reconciliation. Consult the corresponding PR validation record and owner reports.
- [Pending decisions](pending/project-qa.md) route unresolved contracts; do not treat numerical examples or fixtures as production approval.

