# Synthetic checkpoint qualification

This isolated fixture exercises the
[checkpoint publication contract](../../../docs/backend-persistence-recovery.md#3-periodic-checkpoint-publication)
and the [N4 clock rules](../../../docs/navigation-design.md#approved-n4--energy-and-simulation).
It is imported by tests only. It uses two independent region instances and
Mongo clients, a shared injected integer-millisecond clock, and a straight
synthetic track with exactly 1 mm per tick. Tick and offset are decimal
strings. The envelope pins a fixture catalog and hashes its ordered fields.

- Atomic ownership acquisition increments the region fence. A pulse tests
  owner, fence, lease and verified head before advancing. The qualification
  lease is 2 s, and a backward reading or a gap over 1 s blocks simulation
  until recovery. These bounds and the fake common clock are fixture choices.
- The clock runs at 60 ticks per elapsed second while active. A checkpoint
  is attempted at 300 active ticks. The candidate is majority-journaled,
  read back under majority concern, and validated. A transaction applies
  a publication marker to the exact candidate fields and compare-and-sets
  the fenced head to its ID and digest. The marker is a write, so snapshot
  isolation cannot silently ignore a concurrent mutation of the candidate.
  The pointer retains two previous verified IDs. An interrupted candidate
  remains unreferenced unless the transaction committed.
- At 30 s since the verified checkpoint's capture, an affected pulse
  suspends before advancing. A candidate failure does not refresh age.
  Losing access to the authority guard also suspends. An ambiguous head
  operation blocks local admission until recovery can verify durable state.
  The driver retries supported transient errors and uncertain commits.
  The harness does not retry the publication outside that transaction or
  advance local freshness after an unresolved commit. It verifies the
  head's recorded digest and the publication marker during recovery.
- A new owner reloads exactly the last verified tick and offset, then
  republishes a verified head before admitting any progress. Missing or
  malformed state blocks recovery; this harness does not select an older
  head or reconstruct missing authoritative history. It never backfills
  ticks across a clock gap or downtime. Five seconds is a checkpoint target
  and grants no rollback guarantee.

From `core/`, run `npm run build` then
`node --test test/checkpoint-qualification.test.cjs` with the existing
loopback replica-set test URI (`CORE_TEST_MONGODB_URI`, default `rs0` on
port 27017). The test uses and drops only a unique synthetic database.
The existing `npm run test:api` entry point also runs this suite.

The harness does not qualify cross-machine clock synchronization, replica
elections, production write throughput, critical-operation replay,
real-world catalog reconciliation, or gameplay/offline catch-up.
