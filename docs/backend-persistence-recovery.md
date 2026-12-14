# Moved: Backend persistence, strict checkpoint window and recovery

Compatibility link only; not a specification. Read [the current document](architecture/backend/backend-persistence-recovery.md). [Original revision](https://github.com/mr-exception/salimon/blob/9e6f08296045f0e3040cee7f42ec3179145faf05/docs/backend-persistence-recovery.md).

## 1. Explicit decisions and invariants

[Moved section](architecture/backend/backend-persistence-recovery.md#1-explicit-decisions-and-invariants)

## 2. State classes and persistency boundaries

[Moved section](architecture/backend/backend-persistence-recovery.md#2-state-classes-and-persistency-boundaries)

### Initial suggested MongoDB collections (proposal)

[Moved section](architecture/backend/backend-persistence-recovery.md#initial-suggested-mongodb-collections-proposal)

## 3. Periodic checkpoint publication

[Moved section](architecture/backend/backend-persistence-recovery.md#3-periodic-checkpoint-publication)

## 4. Critical operations: commit and idempotency

[Moved section](architecture/backend/backend-persistence-recovery.md#4-critical-operations-commit-and-idempotency)

### Whole-ship destruction, pod loss and offline death

[Moved section](architecture/backend/backend-persistence-recovery.md#whole-ship-destruction-pod-loss-and-offline-death)

## 5. Reconciling newer committed state with an older physical checkpoint

[Moved section](architecture/backend/backend-persistence-recovery.md#5-reconciling-newer-committed-state-with-an-older-physical-checkpoint)

## 6. Crash recovery state machine

[Moved section](architecture/backend/backend-persistence-recovery.md#6-crash-recovery-state-machine)

## 7. Strict checkpoint freshness and storage failures

[Moved section](architecture/backend/backend-persistence-recovery.md#7-strict-checkpoint-freshness-and-storage-failures)

## 8. Stasis Pod bindings, departure location and session exit

[Moved section](architecture/backend/backend-persistence-recovery.md#8-stasis-pod-bindings-departure-location-and-session-exit)

## 9. Data model examples (illustrative, not final Mongoose schemas)

[Moved section](architecture/backend/backend-persistence-recovery.md#9-data-model-examples-illustrative-not-final-mongoose-schemas)

## 10. Acceptance and fault-injection matrix

[Moved section](architecture/backend/backend-persistence-recovery.md#10-acceptance-and-fault-injection-matrix)

## 11. Implementation decisions still open

[Moved section](architecture/backend/backend-persistence-recovery.md#11-implementation-decisions-still-open)
