# Ordinary flight command qualification

This test-only server authority exercises the
[approved N2 programs](../../../docs/navigation-design.md#approved-n2--flight-programming)
using the [flight kernel](../../../client/src/flightPhysics/README.md) and
[integer ship power ledger](../../../client/src/flightPhysics/power-ledger.md).
Run `npm run test:flight-program` from `core/` in the repository checkout.
The Core test entry point includes it. No code here is compiled into Core or
imported by the browser.

- Owner/revision admission and unique request IDs serialize mutations to
  one FIFO. A future start waits for its tick and never overtakes an earlier
  entry. One controller may act per tick. The adapter consumes consecutive
  active samples of the #1084 clock contract. It refuses suspended, repeated,
  or gapped samples and has no independent clock or catch-up loop.
- Ahead and Reverse are exclusive with different fixture ratings. Timed
  burns count executed ticks, continuous burns wait for cancellation or
  shortage, and waits coast. Velocity programs compare inertial velocity to
  the desired relative vector plus the server-owned reference velocity.
  Brake targets zero in the fixture frame. A longitudinal correction chooses
  Ahead or Reverse without turning. A lateral correction first turns the
  ship itself, then applies thrust on the resulting axis.
- A paid 3D turn uses a bounded, symmetric angular acceleration/braking
  profile around a full inertial axis, with rates from the synthetic fixture.
  If a prior program left angular motion, a new program pays to settle
  that motion before turning or burning. Cancel and shortage leave linear
  and angular momentum intact. Coast integrates that inertia.
- The ledger holds each program's charge reservation and funds a complete
  actuator tick or pauses at zero spend. Only unspent charge is released.
  Interrupted work remains at the queue head until an owner explicitly
  restarts it with a new budget or cancels. The fixture uses flight escrow
  even for emergency braking. Production emergency eligibility and safety
  authorization are outside this adapter.
- Preview and execution use the same pure transition. The fixture settles
  linear impulse using integer sixtieths of a joule, limits the final
  correction to whole quanta, and checks residual error within one quantum
  of impulse per kg plus floating-point roundoff. If the kernel cannot
  return a full step, the adapter publishes neither motion nor a debit.

The tests use vacuum and fixed reference velocities. They do not qualify
authoritative persistence of queues or receipts, offline or scheduled
recovery, multi-region authority, collision settlement, canonical Scout
torque and energy balance, or production command admission. The #1084
clock sample is exercised synthetically, without starting MongoDB.

## Ordinary offline and reconnect qualification (#1087)

The local replica-set suite composes the real #1084 qualification clock,
the command adapter above, and the shared power ledger. Run the Core build,
then `node --experimental-strip-types --test test/flight-program/offline.test.mts`
from `core/` using the existing loopback test replica set. The Core API
test entry point also includes these cases.

- The clock supplies consecutive 60 Hz samples. Presence cannot change
  time. An offline-authorized queue remains active across disconnect.
  Without offline authorization, motion is unpowered coast. This fixture
  records the lost authorization and withholds further propulsion after
  reconnect. Interactive reauthorization is outside the offline harness.
- One transaction writes the verified clock owner/head guard and replaces
  the synthetic ship state, energy totals and outcome IDs together.
  Reconnect reads majority-committed state. On process restart, a clock
  recovered behind the durable ship tick cannot replay that tick. A
  forward gap, stale clock, changed canonical publication or unsafe
  geometry blocks further advances. An unresolved commit is unacknowledged.
- Core uses a maximum of five whole synthetic fuel units, ranks waiting
  units by total yield, and keeps the active unit until its energy is used.
  The shared ledger caps generation by headroom and rate after draw. A
  pre-admitted job pauses without a full power grant and produces one tray
  result. The fixture omits ingredient admission and keeps flight mass fixed
  to isolate clock/energy equivalence. It does not settle R1 active-item mass.
- The configured lethal sphere qualifies terminal contact during a coast.
  Contact and its event are stored together. It does not qualify powered
  contact settlement, refunds, death or pod admission. Terminal ship state
  and outstanding balances are frozen for inspection.

A local process exit after commit qualifies recovery with a lost reply.
These small fixtures persist every acknowledged tick. They give no
production rollback bound, distributed clock or election qualification,
gameplay reconnect, unseen offline catch-up, or throughput claim.
