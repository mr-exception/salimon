---
title: "Backend persistence, strict checkpoint window and recovery"
domain: "architecture/backend"
status: mixed-contract
---

# Backend persistence, strict checkpoint window and recovery

> **D1 owner-approved (2026-12-14):** [Character lifecycle D1](../../specifications/characters/character-lifecycle-d1.md) governs power/wear death, dynamic pod claims/unassignment (including offline PvP), confirmed logout, 60-second network grace, transfer codes, suitless arrival and primary items. Conflicting predecessor wording or TBDs below are superseded; unrelated open questions remain.


**Status:** Approved checkpoint/recovery design baseline (2026-11-05). Internal durable custody, operation receipts, fenced scheduling and physical checkpoint recovery are available in Core. Offline advancement and live domain composition remain integration work. See [delivery status](../../STATUS.md#backend). This is the server persistence contract, not the browser-local save or archived native schema.

## 1. Explicit decisions and invariants

1. **Recovery policy A: checkpoint recovery.** On unexpected server failure, a bounded interval of uncommitted *continuous* movement/physical motion may be lost. No successfully **confirmed critical outcome** may disappear or be applied twice.
2. **Strict checkpoint-staleness policy (the selected "section 9" recommended A).** Target one verified checkpoint every **5 seconds** initially. If the newest verified checkpoint becomes older than a configured maximum age, **suspend affected gameplay admission/simulation** until a new checkpoint is verified. Five seconds is a target cadence, **not a guaranteed rollback bound**. The owner-approved maximum verified checkpoint age is **30 seconds**; suspend the entire gameplay simulation and new gameplay command admission at that age until safe recovery. Global suspension is owner-approved for the initial single-owner deployment (2026-12-21). Operational retry budgets remain TBD.
3. **Durable before confirmation.** Counted resource debits/credits, item transfers, ship-wide destruction/death, ownership changes and accepted irreversible machine jobs are critical and require an acknowledged durable commit before final presentation to clients.
4. **Conservation and identity.** Each transfer changes the authoritative source and destination together, using [R1](../../specifications/inventory/unified-item-inventory.md) integer item quantities, unique item instances, trusted unit mass and capacity rules, validated capacity, stable entity IDs, revision and one unique operation receipt. No item duplication, fractional counts, resource creation or partial credit on error.
5. **No resurrection.** Ship destruction and death are terminal durable facts. A restored physical checkpoint must never revive a ship, player or expended source that a newer committed event invalidated.
6. **Never invent safe progress.** Offline coasting, collision detection, power/machine processing and published canonical planet/catalog versions must be validated; missing source/epoch/geometry rejects resume or suspends affected entities. No blind post-crash movement extrapolation through possible collisions.
7. **One writer per logical region.** Initially a single NestJS process owns the world. Generation-based fencing must prevent a stale owner from committing snapshots or terminal writes if another process is taking over.

These are correctness requirements, not statements that MongoDB guarantees all of them automatically; the application must implement and test reconciliation, fencing and transaction discipline.

## 2. State classes and persistency boundaries

| State class | Examples | Data owner / behavior |
| --- | --- | --- |
| Ephemeral | WebSocket, open UI, key state, predicted movement, pending menu, camera, chair lease/session lock | Live process only; clear on disconnect/recovery |
| Continuous checkpoint | Authoritative player/ship physical pose, velocity, orientation, tick/epoch, noncritical simulation state | Fixed-step in-memory state + periodic validated durable snapshots |
| Durable current state | Accounts/characters, ownership, inventory, remaining source item counts (R1), registered stores, processing commitments, terminal ship/death status | MongoDB authoritative documents and revisions |
| Durable operation receipt | Accepted source-to-inventory transfer, crafting reservation, death/destruction or ownership change | Stable `operationId` with deterministic result, affected IDs, revisions and causal tick |
| Canonical immutable source | Published catalog/body/planet definition ID, version and digest | Pinned external/versioned source contract; checkpoint/region only references it |

The future [shared universe catalog and starter pool](../../specifications/universe/universe-catalog-and-starter-pool.md#3-storage-and-core-resolution) stores verified materialized definitions, source/import provenance and pool state in separate durable owners; checkpoints retain immutable catalog references, not a copy of every resolved body. Keep staged imports separate from active revisions and make ready-allocation claim atomic with the existing run/site/receipt/recovery transaction. Catalog/pool worker writes must not compromise the checkpoint freshness guarantee. The catalog has [collections of its own](../../specifications/universe/universe-catalog-and-starter-pool.md#catalog-storage), and no checkpoint, receipt or reservation refers to them.

An acknowledged ordinary walk or ship-frame advance is **not** an acknowledged durable checkpoint; clients need to understand that a server failure may reconcile continuous position backward. An orderly disconnect explicitly saves a safe frame-relative anchor durably before confirming clean exit.

### Initial suggested MongoDB collections (proposal)

```text
accounts
characters
ships
inventories
resource_sources
world_deltas
simulation_checkpoints
checkpoint_heads
gameplay_events
processed_operations
presence_records
simulation_metadata
```

Domain records are not required to be one collection per NestJS module. Prefer atomic document boundaries where cohesion makes sense, and MongoDB transactions for cross-document critical commits. Index (1) account and character ownership, (2) ship and anchored offline passenger membership, (3) region+checkpoint generation, (4) region+event sequence, and (5) globally or scope-uniquely identified operations. Avoid a giant unbounded world document. Exact schemas/indexes are an implementation deliverable.

## 3. Periodic checkpoint publication

**Initial target cadence:** once every five seconds of active authoritative simulation time, with suitable wall-clock staleness monitoring. The time of the last successfully persisted checkpoint, not the last attempt, determines staleness.

A checkpoint envelope includes:

```ts
type CheckpointHeader = {
  schemaVersion: number;
  regionId: string;               // One global region in phase one is valid
  generation: string;             // Losslessly encoded monotone identifier
  ownerFence: string;             // Current simulation owner generation
  simulationTick: string;
  universeEpoch: string;          // Canonical game epoch; not a random client timestamp
  catalogId: string;
  catalogVersion: string;
  catalogDigest: string;
  durableWatermark: string;       // Last canonical committed operation in this snapshot
  stateDigest: string;            // Canonically computed integrity hash
};
```

The checkpoint manifest references the complete set of validated physical/scheduler state chunks needed to reconstruct at that tick, with stable IDs and reference-frame information. Astronomical position **split cells** and any integer outside JSON safe-number bounds must be losslessly encoded (for instance decimal strings); no flat `Number` galactic coordinates. Derived presentation caches, WebSocket sessions, held inputs, authoring sprites and browser-only state are excluded.

**Owner-approved chunked storage (2026-12-21):** Store an immutable manifest for each checkpoint generation and separately persisted immutable, integrity-addressed chunks for ship state, character motion, active planetary regions, and active flight/machine scheduler state. The manifest binds every required chunk to one consistent simulation tick, epoch, schema, owner fence and durable watermark. Reuse unchanged chunk contents only when identity, schema, integrity and the manifest's tick-consistency checks prove they are applicable; never mutate a published chunk. Verify every required chunk before head publication. Retained manifests protect their referenced chunks from garbage collection, including reused chunks; unreferenced/incomplete candidates may be collected only after the current owner can prove that no live or recoverable manifest depends on them. Benchmark exact chunk sizes, compression and performance parameters before choosing operational limits; this is not gameplay tuning.

**Safe writer protocol:**

1. Capture an immutable, internally consistent tick/region snapshot and its associated durable operation watermark; do not serialize a partially advanced tick.
2. Validate finite/physical values, unique stable identities, declared catalog/source digests, coordinate frames and state integrity. Serialize immutable chunk candidates and a manifest with schema/owner fence, chunk references and digests.
3. Write all required chunks and the manifest durably without modifying the previously active checkpoint generation.
4. Confirm the manifest and every required chunk were acknowledged and are readable/validated before atomically compare-and-setting `checkpoint_heads` to the new generation, using current owner fencing. Head publication itself must have the required write concern.
5. **Owner-approved retention (2026-12-21):** retain the latest twelve verified checkpoint generations (including the current head; approximately one minute at the normal five-second cadence). Automatically prune older checkpoints only after a newer head is verified and required durable-history coverage is safe. Fall back to the newest valid previous generation only when it can be safely reconciled; otherwise suspend. Preserve critical transaction records independently of checkpoint cleanup. Operational database backups are separate from rolling checkpoint retention.
6. Any failed/unknown publication is **not** a valid freshness update; log it and keep existing verified head. A process crash mid-write cannot replace a valid head.

A snapshot's `durableWatermark` is a **real committed-sequence barrier**, never inferred from elapsed simulation ticks or client acknowledgments. The snapshot must agree with the durable entity revisions visible at capture, or recovery must have sufficient history to reconcile their divergence.

## 4. Critical operations: commit and idempotency

Example: deposit/source -> player's 10 kg / 12-slot inventory. [R1](../../specifications/inventory/unified-item-inventory.md) uses positive whole-item counts, trusted integer-gram unit mass, stack and weight limits, counted source depletion and revisions; unique gear uses instance identity. Backend authority preserves those rules.

1. Receive a client-authenticated command with a stable **operation ID** distinct from movement input sequence and a claimed expected revision; the server looks up canonical state and checks reach/tool/authority/capacity.
2. The authoritative simulation produces a validated transfer proposal at a definite server tick; conflicting entity modifications wait until this operation finishes.
3. Within a MongoDB transaction, condition on current entity revisions, debit the exact source amount, credit precisely the same quantity into the inventory, update both revisions, append a durable event and insert the unique operation receipt.
4. Use supported transaction retry/unknown-commit-result handling. If the acknowledgment is ambiguous, resolve via the operation receipt; **never blindly re-execute** an unknown-commit operation.
5. Confirm and broadcast only when a successful majority-acknowledged journaled commit is established (appropriate replica-set transaction write concern, along with transaction-level read concern/isolation requirements). A failed transaction cannot leak a provisional credit to gameplay clients.
6. If two miners contend, only one can commit against the matching source revision at a time; re-evaluate against the now-current source quantity instead of overspending it. The final depleted resource remains a stable known entity.

`processed_operations` records scoped unique ID, operation kind, initiator, affected stable IDs, causal tick, result, revisions, server owner fence and committed sequence. Its retry retention must cover the supported reconnection/retry window. **Owner-approved receipt retention (2026-12-21):** successful operation receipts are retained for seven days after settlement; definitive failed/rejected receipts for 24 hours. Unreconciled or ambiguous transactions must remain until safely resolved and cannot be expired as definitive failures. Death, ship destruction and immutable ownership history remain permanent gameplay facts independently of receipt cleanup; account privacy obligations still apply. Keep any required underlying durable history until every retained recovery candidate that depends on it can be safely reconciled. After the supported retry window, reject expired operation identities rather than execute them as new operations. Enforce expiry using authoritative admission identity/sequence and server time, not a mutable client timestamp or absence of a receipt. The owner approved a single committed-outcome sequence per region for B5.1. The
owner increments it in the transaction that changes canonical state and commits
the recovery record, receipt and operation marker. Checkpoints may cover only
the last contiguous sequence already applied to physical state. A marker keyed
by region, authenticated scope and operation ID binds the normalized intent and
settlement for as long as its receipt. Cleanup never makes that ID eligible for
execution again, because of the [operation window](#operation-windows-and-history-cleanup-1468)
that is part of it. Definitive rejection leaves canonical gameplay state and
the committed sequence untouched.

**Event versus snapshot:** the transaction updates *canonical materialized critical state* and commits a compact durable event/receipt together. The event is for causality, recovery and outbound retries; do not interpret an uncommitted in-memory event as permanent. No requirement to event-source every ordinary 60 Hz movement tick.

### Operation windows and history cleanup (#1468)

| Record | Kept |
| --- | --- |
| Receipt and marker of a committed operation, and the character's own receipt | 7 days after settlement |
| Receipt and marker of a definitive refusal | 24 hours after settlement |
| Markers from before operation windows | Always. They carry no removal time |
| Recovery events | Until all twelve retained checkpoints cover them |
| Checkpoint manifests and contents | Twelve generations, and every content that one of them names |
| Death, ship destruction, ownership, loot and wreck outcomes | Always, in their own collections |

**A name proves when it was made.** Core issues each account a [window](../../../core/src/online/operation-window.ts), and an operation ID is that window
plus a name that the client chooses. The window holds the protocol version, the time of issue on Core's clock and an
HMAC-SHA-256 over them, the first region of this Core and the account, under `GAMEPLAY_TRANSFER_KEY` with its own domain. Nothing about it is stored.

- For one hour an ID can name a new operation. A connection gets a new window every ten minutes.
- After that, the same ID only finds the outcome that it already has. Without one the answer is `rejected`, and nothing is written.
  The shortest retention is 24 hours, so an ID is closed at least 23 hours before its record can go. The clocks of Core and
  MongoDB must therefore not differ by that much. Core's clock is qualified by Chrony.
- A forged window, or one of another account, is refused before any durable work. One window serves all regions of a Core, and a
  name that one region decided is never executed in another one.
- An ID without a window, or of another protocol version, only finds an outcome. So protocol 21 never executes a name from before
  it, and the outcomes of older names stay readable for their time.
- Changing the key ends pending retries, as before.

Names that Core gives itself (a crash, an expiry, a disconnection, a gathered item) come from revisions and identities that never
return. The canonical record that they changed refuses them again.

**Cleanup.** MongoDB removes receipts and markers by their time. After each published checkpoint the region owner removes, in
fenced transactions of their own, at most 500 of the oldest recovery events and looks at 256 checkpoint contents:

- Events go up to the least watermark of the twelve retained manifests, and only while there are twelve and each one passes its
  checksum. So every candidate of recovery still finds each event after its own watermark.
- Contents go when no manifest names them. The transaction holds the owner row, so no manifest can appear meanwhile. An unpublished
  manifest goes once a newer generation is published.
- An interruption leaves whole records, and the next checkpoint goes on. A failure is logged as `core.history_maintenance_failed` and
  does not fail the checkpoint.

A test with 5 operations in each of 54 checkpoints left at most 55 events, 12 manifests and 15 contents. Records of operations
are bounded by the [account limits](backend-architecture.md#internal-gameplay-websocket): 60 a minute for 7 days are at most about 600,000 for one account that never stops.

**Moving from protocol 20.** Core adds the index for marker removal at its start. `migrate:characters` adds the one for the character's receipts. Neither touches a
record from before. The first checkpoints then remove events and contents that have piled up, in the steps above. This is final, so
take a backup first. Removing the old markers is safe for replay once protocol 20 is gone, but stays an owner decision.

### Internal counted-crafting commit boundary (#1138)

[ShipCommandBoundary](../../../core/src/ship/command-boundary.ts) is an internal Core component for the region owner's fixed-step caller. It queues start/claim intent after checking the requested revision and the server-resolved session's actor and ship against canonical crafting grants and same-ship container registrations. It rechecks authorization and binding at execution. Composition supplies the authoritative session resolver, transaction-aware live tick check, and a pure machine transition. The resolver must fence any mutable session or presence facts it uses. The internal [simulation scheduler](backend-architecture.md#internal-core-scheduler) supplies the production timing and owner foundation. Binding counted crafting to its verified entity and transport owners is a downstream integration.

The owner serially consumes the admitted queue. A write locks the verified region fence and conditionally updates ship custody and revision, advances a committed regional sequence, copies that watermark to the ship record, and inserts its receipt in one majority-journaled transaction. The receipt is keyed by region, ship and operation ID and binds the actor and exact command intent. A matching retry under a current authorized owner returns the receipt with a read-only transaction. A changed or stale owner cannot admit or publish. The ephemeral queue is discarded on process loss. A sender can resolve an ambiguous result by retrying the original intent and operation ID.

This slice requires server provisioning of the canonical ship, grants and regional sequence. For #1102, compose the trusted start handler with the existing counted ingredient reservation, use the existing power and fuel settlement behind verified live ticks, and use explicit tray claim transitions at this boundary. Wiring the authoritative session and tick providers, full machine custody and recovery, and production receipt retention remain separate. The disposable tests use the #1084 clock harness through the same internal tick checks. The crafting outage rule below does not change flight or epoch recovery.

The optional [character custody repository](../../../core/src/ship/character-custody.ts) uses the existing living character record and a versioned carried inventory with explicit actor, region and ship binding. The boundary captures the inventory revision at admission, revalidates it at execution, and conditionally writes that character's inventory in the same transaction as the ship, regional sequence and receipt. The receipt also binds the character for retries. The caller supplies the existing inventory domain validator and the trusted interaction authorization for the verified tick. Character provisioning, session-to-character selection, live reach, and mutable session/presence fencing remain with their respective owners. This component has no live composition or public route. [Authoritative command pipeline](backend-architecture.md#3-authoritative-tick-and-command-pipeline) · [R1 source order](../../specifications/inventory/unified-item-inventory.md#fabricator-and-gear-crafting-bench)

The internal [item custody](../../../core/src/ship/item-custody.ts) moves whole items inside a caller's fenced transaction. Gathering debits one item's exact mass from the [outcrop depletion record](../../../core/src/world/outcrop-depletion.ts) and credits the character, conditional on the outcrop balance and carried revision the caller observed. A transfer between a character and a ship container is conditional on the carried and ship revisions, and requires a crafting grant for that container. A depleted outcrop keeps its record. The caller supplies the actor, live session, reach and operation receipt.

Item custody also exchanges the offers of two characters for a [direct trade](../../specifications/multiplayer/multiplayer-and-npc-interaction.md#direct-trading-approved-2026-12-27). It
[computes both loads](../../../core/src/crafting/exchange.ts) and checks only the final ones against R1, then writes both character records in the caller's
transaction with the revisions that both players agreed to. Its caller checks consent, reach and sessions, and owns the receipt.

The internal [counted Fabricator boundary](../../../core/src/ship/fabricator-boundary.ts) packages the same [crafting domain](../../../core/src/crafting/scoutFabricator.ts) used by the browser. The shared rules reserve counted inputs from the acting character first, then from authorized same-ship stock. A grant for a construction project cannot make its contributions available as ingredients. The boundary checks mass across the acting inventory, ship stores, job and tray. Explicit claim moves the tray item into the acting character's inventory with the existing receipt transaction.

[Internal Fabricator settlement](../../../core/src/ship/fabricator-settlement.ts) uses the shared power ledger to fund whole work ticks from committed charge, as an ordinary load. This Fabricator-only boundary rejects other consumers’ requests before settlement or receipt replay. Multi-consumer settlement needs a separate contract that commits and replays per-consumer grants. It commits power, fabricator custody and the latest tick receipt with the same ship revision and regional watermark as commands. The caller must supply transaction-aware live and recovery guards. A recovered anchor changes clock binding alone and requires a newer fence. The next consecutive live tick can settle without a player session. A matching retry of the latest tick returns its committed receipt. Earlier ticks and gaps are rejected. On ships provisioned for settlement, start and claim execute at the current settled tick after that tick's power allocation. For ships provisioned with the versioned counted Core fuel queue, the same tick commits accepted generation, exact slot progress and retired item mass after Fabricator draw. The recovered anchor preserves that queue without granting downtime conversion. The disposable process-kill qualification uses no fuel generation; the counted fuel test separately verifies rollback, retry and recovery on the replica-set fixture. Live provider composition and Gear Bench equipment identity remain separate.

### Whole-ship destruction, pod loss and offline death

A terminal collision/destruction is an irreversible critical domain outcome; it cannot be shown as final until durable. Record ship ID, causal frame/tick, owner fence, revision and affected **Stasis Pod module identities**. Under the later [Stasis Pod contract](../../specifications/characters/stasis-pod-and-transfer.md), destruction/dismantling of a character's **active assigned pod** while they are offline causes terminal **run death**, whether or not their last physical departure position was inside that ship. Do **not** infer death solely from a disconnected passenger's last ship-local position if their active pod lives elsewhere.

Commit pod terminal status, active binding invalidation, and associated offline death with unique event/receipt, atomically when bounded; otherwise derive outstanding terminal death idempotently **before admitting that account**. An online character whose pod is lost is not immediately dead but needs another binding before their next login. There is **no rescue-only session or grace deadline for already-dead runs**. A delayed checkpoint cannot restore destroyed pods, surviving-character bindings or resurrect death. Dismantling of pods/ship parts follows per-component structural rules; whole-vessel damage remains the current combat scope. Pod power/disablement and logout/disconnect timing follow [D1](../../specifications/characters/character-lifecycle-d1.md).

## 5. Reconciling newer committed state with an older physical checkpoint

**Do not overwrite current durable documents with stale copies embedded in a checkpoint.** On crash, critical records may be newer than the last verified physical snapshot.

Example:

| Server time | Committed state |
| --- | --- |
| 12:00:00 | Physical checkpoint at tick T, source 3,000 g |
| 12:00:02 | Mining commit: source -2,000 g, inventory +2,000 g (durable) |
| 12:00:03 | Player advances 5 m (continuous, not yet checkpointed) |
| 12:00:04 | Server crashes |
| Recovery | Restore tick T physical pose if necessary, but **source must remain 1,000 g and player keeps +2,000 g** |

The recovery coordinator starts with the checkpointed continuous physical state but overlays/reconciles the **latest canonical critical documents**, using immutable committed operation ordering, entity revisions and durable watermarks. Any terminal event that invalidates an old checkpoint's entity takes precedence; remove or replace the stale physical object as required. For nonterminal critical interactions whose physical preconditions depend on uncheckpointed movement, the durable event must contain a validated causal frame/tick or effect anchor so recovery can safely preserve the outcome without spoofing reach or duplicating an action.

Reconstruct masses from authoritative inventories and attached objects once, never double-count payload aboard a ship. Stage reconciliation privately and validate all cross-entity invariants before publishing anything. If a checkpoint/event combination is insufficient to reconstruct safely, **fail closed** rather than create a plausible position or undo a committed outcome.

### Machine progress

Core fuel conversion and paid machine work are continuous progress. The scheduler chunk holds
each ship's charge, fuel, systems draw and jobs together with the tick of the ship's last durable machine
commit. A crash can lose up to the newest five seconds of that progress, but charge, fuel and
work always go back together. A request commits the progress it builds on, so nothing that a
receipt confirmed is ever undone: its recovery record replaces the ship's machines during
replay. Recovery refuses to start when a checkpointed machine set does not continue the last
commit in its ship record. Downtime earns no conversion and no work, by the
[owner decision](../../specifications/inventory/unified-item-inventory.md#authoritative-offline-qualification-remaining)
on outages. A checkpoint from before live machines starts them from the ship record.

## 6. Crash recovery state machine

```text
STARTING
  -> ACQUIRE_OWNER_FENCE
  -> LOAD_VERIFIED_CHECKPOINT
  -> VALIDATE_CATALOG_AND_SCHEMA
  -> RECONCILE_DURABLE_OPERATIONS
  -> CLEAR_EPHEMERAL_CONTROLS_AND_LOCKS
  -> VALIDATED_OFFLINE_CATCH_UP
  -> VERIFY_AND_PUBLISH_NEW_CHECKPOINT
  -> READY_FOR_GAMEPLAY
Any invalid/unavailable stage -> RECOVERY_BLOCKED (no gameplay admission)
```

- **Owner fencing:** acquire the one-writer ownership generation with durable compare-and-set. All writes and head publication must reject an old generation even if a past owner returns from an unknown/slow operation.
- **Checkpoint:** pick latest *verified* head. Corrupt/incomplete/unknown schema or mismatched canonical digest must not become live. Try a previous verified generation only with sufficient durable history for safe reconciliation; otherwise block.
- **Critical reconciliation:** canonical records + events newer than checkpoint watermark, exactly once. Verify rev chains, resource conservation, terminal tombstones, region ownership and lossless position codecs.
- **Transient reset:** no lingering avatar for absent players, no held thrust/steering, mining or cockpit authority. Locks/chairs from dead sockets are cleared while independent queued production remains.
- **Universe catch-up:** advance passive ship motion, approved independent machines and physical environmental time according to verified authoritative source versions. Do not retrospectively grant offline active player input. If a potentially intersected collision/event cannot be resolved, block affected recovery instead of assuming empty space.
- **Publication:** privately reconstruct to a consistent current epoch, durably publish a new verified checkpoint and only then enable game commands. Observe whether a ship was destroyed while offline **before** admitting its passenger.
- **Failure (owner-approved 2026-12-21):** if no retained checkpoint and durable history can reconstruct a safe authoritative state, keep gameplay globally suspended (`RECOVERY_BLOCKED`), surface actionable redacted diagnostics/health status and notify the operator. Preserve durable records and previous checkpoints; do not silently reset the universe, respawn characters, recreate sources, or invent missing physical states. Recover from independently maintained database backups only through an operator-controlled restore and verification/reconciliation path that protects confirmed progress. If sufficient history or evidence remains unavailable, do not resume without an explicitly approved recovery decision. Data integrity takes priority over availability.

**Counted crafting prototype ([owner decision, December 16](https://github.com/mr-exception/salimon/issues/1102#issuecomment-7783507385)).** Pause machine work during an authority outage. Resume from the last committed counted snapshot and reconcile durable claim receipts. Bind the recovered owner and clock anchor before consuming new live ticks. Elapsed server downtime grants no machine work or fuel conversion. Player disconnect alone does not affect eligible jobs while authority is healthy. This provisional exception applies to counted machines only. The future verified epoch catch-up contract above still governs flight and environmental simulation and remains the target for any later elapsed-time machine catch-up. See [R1 qualification](../../specifications/inventory/unified-item-inventory.md#authoritative-offline-qualification-remaining).

Recovery after an **orderly deployment** first stops new command admission, drains/settles pending critical commits, cancels active inputs, writes disconnect anchors as appropriate, publishes a final verified checkpoint, then terminates. Abrupt process loss has no such final-snapshot guarantee.

## 7. Strict checkpoint freshness and storage failures

The selected policy is **strict**, not best-effort.

- Attempt checkpoints at the initial five-second cadence; record last *verified* persisted checkpoint age by region.
- At **30 seconds** since the last verified checkpoint, suspend the entire gameplay simulation and new gameplay command admission for the initial single-owner deployment. Do not permit movement or other gameplay actions, even if some critical writes still work. Do not merely report a warning while continuing indefinitely.
- If a critical transaction is unavailable/ambiguous, withhold confirmation and keep conflicting entities in a safe pending/paused state. It is forbidden to say "resource credited" or "ship destroyed" and later revoke that confirmed result.
- If checkpoint publishing cannot make progress but critical writes still work, strict staleness still suspends affected gameplay when the freshness bound is crossed. Do not bypass this by disabling persistence.
- Resume only after a safe verified snapshot/freshness state is established and pending operations are reconciled. Clients receive explicit temporary-unavailable/synchronizing status rather than silently diverging.
- Global gameplay suspension is the required initial policy, not merely a fallback. Account/authentication capabilities may continue only while their own dependencies are healthy. Preserve the shared universe clock; after storage recovers, reconcile committed operations, validate the restored physical state and account safely for elapsed time before resuming. Use only supported causal advancement, never free energy, immunity or duplicated items. More targeted regional suspension is a future design requiring independent qualification; it must not allow affected dependencies to race ahead.
- A checkpoint interval of five seconds does not itself guarantee five-second rollback. Bound the interval between verified heads, define the stale threshold, and record this in metrics/acceptance.

Operational metrics: verified checkpoint age, write latency, failed attempts, blocked admissions, pending critical commits, reconciliation duration, universe catch-up backlog, owner fence, invariant failures, active region count and per-region tick lag.

## 8. Stasis Pod bindings, departure location and session exit

The future [Stasis Pod contract](../../specifications/characters/stasis-pod-and-transfer.md) replaces reconnect-at-last-physical-anchor with reconnect-at-**one assigned functional pod**. A durable `spawn_bindings` identity (one per character/run, unique active target pod) is separate from physical `presence_records`/frame: authoritative planet-fixed and ship-local positions remain necessary for walking, boarding, checkpointing, exact loot placement and crash reconciliation, but do not become default login spawn positions.

- **Safe exit** requires a committed interaction with the character's assigned functional pod; preserve ordinary carried belongings, suit and gear, then remove avatar and cancel interactions.
- **Unsafe exit** must debit all carried inventory/equipped instances and credit **one recoverable physical loot record** at a validated departure frame in an idempotent transaction. Unique, legendary and mission-critical items follow identical custody and loot rules; D1.7 supersedes the earlier protected exception.
- **Transfer:** one-hour, single-use code belongs to living character/run; host submits at an accessible functional pod; the online invitee approves and the host confirms any offline occupant's permanent death. The server verifies the destination and atomically drops loot and equipment, switches the binding, settles any confirmed death, updates the frame, consumes the code and writes a receipt. Publish the new 2D spawn after durable success.
- **Pod loss:** destroyed/dismantled assigned pod while offline causes irreversible death, not a rescue state. While online it invalidates binding but current play remains; absent reassignment by next login, restart the run. Friend must create an available pod and request a **new living character's** transfer after restart.
- Recovery uses the journaled outcome for uncertain logout or transfer. [D2](../../specifications/characters/loot-wreck-recovery-d2.md) governs public recovery, retention and reconciliation of ship-local loot during terminal wreck conversion. Pod arrival and departure-anchor policy is approved in D1/D2; qualify precise physical geometry and distributed region handoff.

All operations must be idempotent with owner fencing. A checkpoint older than confirmed pod/binding/death/loot changes **must not overwrite them**. Verified checkpoints target **5 seconds** and gameplay suspends at **30 seconds** verified staleness.

## 9. Data model examples (illustrative, not final Mongoose schemas)

```json
{
  "regionId": "planet:vesper:site:001",
  "generation": "42",
  "ownerFence": "7",
  "schemaVersion": 1,
  "simulationTick": "180000",
  "universeEpoch": "2026-11-05T12:00:00Z",
  "catalogId": "example-universe",
  "catalogVersion": "1",
  "catalogDigest": "sha256:...",
  "durableWatermark": "420",
  "state": { "players": [], "ships": [], "objects": [] },
  "stateDigest": "sha256:..."
}
```

The example names/IDs and sample timestamps are placeholders, not published game canon. Large values are strings to avoid precision loss. Use validated, versioned codecs rather than direct JSON serialization of runtime `bigint` values.

```json
{
  "operationId": "uuid-from-client-retry-scope",
  "kind": "resource.transfer",
  "actorId": "character:sample",
  "sourceId": "source:landing:mineral:01",
  "destinationId": "inventory:sample",
  "resourceId": "mineral:sample",
  "count": 1,
  "serverTick": "180020",
  "committedSequence": "421",
  "outcome": "committed"
}
```

The domain validation owns the actual transfer amount, not the caller-supplied request. Stable ledger revision, catalog identity and transaction receipt fields are mandatory in the eventual typed schema.

## 10. Acceptance and fault-injection matrix

| Scenario | Mandatory result |
| --- | --- |
| Two miners contend for last whole item | Debit=credit once; no negative source, overfill or duplication |
| Commit succeeds but network ACK is lost | Same operation ID returns committed result; no replayed debit/credit |
| DB fails before durable critical commit | No canonical success or client-confirmed irreversible effect |
| Node process dies while candidate checkpoint writes | Previous verified head remains usable |
| Crash after 2 kg mining but before next checkpoint | Canonical inventory/source still reflect transaction; continuous location may revert |
| Crash immediately after whole-ship terminal commit | Ship stays destroyed; offline characters with destroyed **assigned pods** die once; others are not killed from ship-local location alone |
| Checkpoint hash/catalog mismatch | No gameplay admission using invalid source/geometry |
| Post-checkpoint critical event invalidates old physical object | Reconciler cannot resurrect object/ship or double-count mass |
| Replica/DB temporarily unavailable | Safe pending/fail-closed behavior; critical ACK not fabricated |
| Verified checkpoint staleness exceeds configured bound | Affected gameplay stops until safe durable recovery |
| Two server owners attempt to publish | Stale owner fence rejects writes/head swaps |
| Safe pod logout while mining/cockpit interaction active | Must first validate pod interaction; committed effects persist, other interactions cancel, ordinary equipment retained |
| Reconnect after bound pod's ship moves | Spawn at same **assigned pod's new physical ship-relative location**, no phantom offline avatar |
| Offline character's **assigned pod** destroyed or dismantled | One durable terminal death then fresh run, even if last physical logout was on another planet |
| Ship destroyed but player's assigned pod is elsewhere | No **pod-loss** death solely from ship destruction; independent in-world lethal outcomes still apply |
| Repeated kill/restart during startup reconciliation | No partial published state, no duplicate events or items |

Test with a real MongoDB replica-set fixture, transaction fault injection, actual process termination/restart and two simultaneous browser clients. Unit-only mocks do not prove MongoDB transaction or crash behavior. Include schema migration rejection/rollback tests and production-build browser E2E evidence. Explicitly record checks not run and limitations.

## 11. Implementation decisions still open

- Verified checkpoint **5-second target and 30-second maximum age** are approved. Initial global gameplay suspension is approved; future regional suspension and measurement/retry budgets remain TBD.
- Chunked immutable checkpoint manifests and reuse of unchanged validated chunks are approved. Benchmark chunk size limits, compression and performance parameters; specify checksum canonicalization and safe incomplete-candidate cleanup. Verified checkpoint retention is approved: twelve newest verified generations, pruned only after safe publication; preserve required durable history independently.
- MongoDB topology, majority semantics under failover, transaction retry budget and backup/restore/RPO/RTO operational targets. The [backup scripts](backup-and-restore.md) exist, but the owner has set no targets.
- Domain-specific physical codecs, recovery anchors and safe offline advancement for the live gameplay owners.
- Deployment qualification of Chrony’s upstream sources, clock-health limits and ephemeris coverage for server-wide offline catch-up.
- Qualify exact safe Stasis Pod geometry and departure-loot placement under the approved D1/D2 fail-closed custody policy; session grace follows D1.
- Detailed multi-region ownership/lease handoff; phase one deliberately does not run >1 active owner.

## Internal Core checkpoint composition

The [checkpointed simulation entry point](../../../core/src/simulation/runtime.ts)
takes explicit region owners and enables gameplay admission after each region has
published verified recovered state. Region adapters encode physical data as
versioned, deterministic bytes and validate frames, identities, canonical revisions
and custody. Every manifest binds ordered references for ship, character, planetary
and scheduler chunks to the pinned catalog, TT tick, fence and sequence watermark.
The [storage codec](../../../core/src/simulation/checkpoints.ts) hashes the fixed,
versioned JSON tuple of each chunk's metadata and base64 bytes and the ordered
manifest tuple with SHA-256. A fenced transaction stages immutable records. A
second fenced transaction verifies the staged records and replaces the head only
if the previous head still matches. It retains twelve verified manifests and
reuses identical chunks. Unreferenced chunks and orphan candidates are
[cleaned up](#operation-windows-and-history-cleanup-1468) after later checkpoints.

The [critical operations journal](../../../core/src/simulation/critical-operations.ts)
stores recovery records, markers and receipts, each with
[its own retention](#operation-windows-and-history-cleanup-1468). The checkpoint entry point applies additive indexes and recognizes
version 1 records. Unknown schemas, invalid state and incomplete sequence
history fail closed unless another retained candidate can be verified and
reconciled. Existing domain-specific custody and receipt collections remain
authoritative for their source facts. Initial state requires explicit provisioning
and cannot replace a region with an established operation sequence.

The runtime records verified checkpoint age, write latency, failed attempts,
blocked admissions, reconciliation duration and the restored tick with existing
scheduler metrics. Core logs them once a minute in its [health summary](../../../core/README.md#health-summary).
It targets 300 active ticks between writes, suspends all
gameplay admission and stepping at 30 seconds from the last verified capture,
and verifies a final checkpoint after draining a healthy owner. The checkpointed
entry point advances privately to each committed outcome's causal tick before
overlaying the outcome in sequence. It then advances the remaining interval.
The advancement adapter receives the verified checkpoint digest, catalog and
watermark so the domain can bind its evidence to the recovered snapshot. The
adapter reads evidence under the recovery fence. After the last committed
outcome, a clock-qualified owner uses the region's ordinary fixed step through
the activation tick. The region verifies coverage before each step and Core
supplies no player commands. Core settles each effect at its causal tick in the
same transaction that verifies and publishes the recovered checkpoint. A write
failure rolls back the derived outcomes, their receipts and the new head
together. The local replica-set test exercises this boundary using the Core pod
power and character terminal-settlement rules.

The [clocked entry point](../../../core/src/simulation/runtime.ts) derives a
conservative activation tick on the TT timeline already pinned by the owner
fence and preserves the fractional tick for live monotonic scheduling. The
[Chrony adapter](../../../core/src/simulation/chrony-clock.ts) supplies UTC
evidence from read-only monitoring on IPv4 loopback and derives the TAI offset
from an unexpired IERS-format leap-second table. A stale reference, local-only
synchronization, reported leap event, expired table or excessive uncertainty
blocks activation. Clock disagreement or unavailable evidence closes admission.
The configured tick-debt limit bounds each recovery attempt. See the [clock
setup](../../../core/README.md#gameplay-clock) for deployment inputs. The
production gameplay owners supply the coverage for their regions as part of
the [ship composition](https://github.com/mr-exception/salimon/issues/1214)
and the [online starter region](backend-architecture.md#live-character-admission).
The default HTTP/authentication entry point has no live gameplay region unless
gameplay is explicitly activated.

## Internal character lifecycle records

The B2.1 Core repository uses versioned documents in `characters`, `stasis_pods`,
`spawn_bindings`, `character_ship_ownership`, `character_terminal_outcomes`
and `character_operation_receipts`. Apply its additive indexes with
`cd core && npm run build && npm run migrate:characters` before composing an
internal lifecycle service. Existing custody-only character records keep
their existing schema and remain readable by CharacterCustody. The account
schema and authentication entry points do not create or migrate those records.

An active-binding change revisions the run and the pod but does not move the
avatar, carried custody, ownership or control rights. Terminal commits
invalidate the active binding and close carried custody through the existing
living-record guard. Recovery reads the authoritative lifecycle records and
overlays them onto physical checkpoints. The repository has no checkpoint
write path that can restore a dead run. Trusted region/session and frame
providers must fence authority in the same journaled transaction. Retry
receipts are scoped to account and operation ID and verify actor, region and
intent before returning acknowledged results. Those that a region owner writes have [its retention](#operation-windows-and-history-cleanup-1468).

Starter provisioning records the B3 site reservation and proof reference,
the landed Scout and its counted cargo, the character's exterior frame and
carried inventory, the pod module and active binding, and the original receipt
in one transaction. Retry returns the committed identities before asking for
another site. Fixture ratings exercise the contract until starter balancing
and canonical placement providers are ready.

Pod-loss confirmations are scoped to the current account, actor, region and
observed revisions. Binding transitions lock mutable presence through the
owner port, update the affected run and pod revisions, and consume the
confirmation in the same journaled transaction. A previous binding or loot
anchor in another region requires the related owner to fence that region
before the transition can proceed.

Under D1.7, terminal loss moves every carried item into recoverable custody.
Counted stock and equipment move into a unique durable
`character_loot_outcomes` record with exact mass and a validated recoverable
frame and proof reference. If recoverable possessions exist and the
owner cannot validate their anchor, the transaction aborts. D2 owns the
physical loot object and recovery behavior.

Core's internal `openSafeLogout` service stores living session admission in
`presence_records`, independently of the physical frame, binding, and pilot
rights. Compose the pod-loss service with its `lockPresence` port so both
services serialize changes to the same admitted run. An unadmitted run starts
at its validated provisioning position. A later admission uses only the
currently assigned operational pod and the region owner's verified ship-local
spawn. A terminal receipt identifies a run eligible for fresh provisioning.

The preparation uses the current pod, owners' power ledger, other occupants and
scheduled loads to calculate the D1 endurance forecast. Only confirmation of
that observed interaction and its revisions changes presence to offline.
The B1 session and owner fence are checked inside the journaled transaction.
Cancellation leaves the binding and custody in place. Apply the acknowledged
avatar removal and control release by run and presence revision. Recovery must
read canonical run and presence before applying any receipt or older checkpoint.
Socket transport, reach, destination geometry, and runtime projection are
injected or deferred to their B6/world owners.

Intentional unsafe logout requires a live session and an authoritative
departure proof at the command tick. Its shared settlement commits carried
debit and the recoverable `character_loot_outcomes` record with presence and
the account-scoped receipt. Under D1.7, all carried physical items enter recoverable loot, regardless of mission relevance or rarity. The run stays alive with a functional assigned pod and otherwise becomes terminal. The cache keeps counted stock and the original
equipment graph, departure support, authorizing operation and tick. Invalid
support, missing related authority or failed writes leave custody in place.
D2 owns materialization and access to the recovered cache.

The internal disconnect service records exactly one grace window on living
online presence for a verified network-loss callback. It retains the vulnerable
avatar and clears transient controls. Shared authoritative ticks determine the
default 60-second duration. The clock port fences the current owner, continuity
and verified checkpoint head. Checkpoints target five seconds, and at 30 seconds
of verified checkpoint age the service rejects further grace transitions until
recovery. Maintenance and crashes supply no network-loss proof or elapsed grace
credit. After such an outage the owner resumes the living presence at its
recovered frame and voids any earlier window. Reconnect strictly before expiry
revalidates the live avatar's current frame and replaces the session. At expiry
the owner reuses the unsafe-exit transaction after checking current binding, pose
and terminal state. [Live character admission](backend-architecture.md#live-character-admission)
supplies the socket, avatar and checkpoint integration.

Core's internal Stasis Transfer invitation gate issues a run-bound one-hour
code with a keyed verifier. Supply a deployment-owned secret of at least 32
bytes when composing the service. Only the original issuance response returns
plaintext. An acknowledged retry without that response can regenerate a new
code. The default guess limit is five failures per host account per 60 seconds,
configurable from one to 100 failures and a one-second to one-hour window.
Choose the deployment limits before enabling a public endpoint.

The invitee sees a host and ship display name, the loss warning and a deadline
capped by code expiry. A separate affirmative host confirmation is bound to
any offline occupant's permanent death. Confirmations recheck canonical
presence, physical access, pod and inventory revisions and recent damage.
Proposals reserve no pod. Expiry, rejection and changed facts invalidate the
proposal while the code remains usable until revoked, expired or consumed.
The gate exposes transaction-scoped revalidation and consumption. Issuance
and approval alone do not modify character custody or location.

The internal Stasis Transfer service composes this gate with the D1 custody and
presence transaction. It validates the latest departure proof and a clear,
habitable ship-local destination within current related-region authority. The
same commit releases any previous binding, credits departure loot, settles any
explicitly approved offline death, assigns the destination, relocates the
suitless run and consumes the code. Ship title and ship cargo stay under their
existing owners. The arrival outcome provides a revisioned control cleanup and
unsafe-exit warning. The current pod interior can recheck that warning without
blocking a voluntary exit.

If the traveler and the pod are on two planets, one transaction writes two recovery
records: the departure into the sequence of the traveler's region and the arrival
into that of the pod's region, each at the tick of its own region. The receipt
belongs to the region that was asked. Each region applies only its own record, live
and after a restart. Their checkpoints can be of different age, because a record
that a checkpoint covers is never applied again. If the transaction fails or the
owner is lost, neither record exists. The [tests](../../../core/test/online/region-transfers.test.cjs)
take the owner away before and after the commit
([#1534](https://github.com/mr-exception/salimon/issues/1534)).

Personal inventory remains available, and the internal nearby-equipment
operation validates a consented, reachable offer against both sessions and both
carried revisions. It moves the packed gear instance and installed modules
through the existing capacity and ownership validation, preserving condition
and instance identity. B3–B8 still own the public journey, physical rules and
hazards, combat and reach providers, world projection, socket events and UI.
The internal validation includes two regions under one verified authority.

### Internal public loot recovery

The [D2.1 service](../../../core/src/loot/physical-recovery.ts) projects
`character_loot_outcomes` directly. An original outcome without a recovery
revision begins at revision zero. Recovery keeps the original custody as
provenance and uses the committed remainder for future interactions. An empty
remainder is durable and hides the container. A checkpoint cannot materialize
a second copy under the same ID. Open-space departure includes the verified
inertial frame, pose, velocity, angular velocity and gravity-model identity.
The region owner supplies current support transforms, motion and access
evidence for the active tick.

### Internal terminal ship and wreck records

The [terminal conversion owner boundary](../../../core/src/wrecks/terminal-conversion.ts)
records the terminal event, ship-operation sequence, source revision,
verified trajectory and historical ship ID in one committed transition.
Checkpoint reconciliation can read the durable outcome by ship ID before
publishing older physical state. The live ship custody row is removed, so
subsequent machine commands cannot mutate it. The canonical D1 pod loss
transition runs in the same transaction. The wreck references revisioned
physical storage and former ship-local loot. Expiry of loose public loot
cannot erase wreck-contained custody or the wreck itself.
