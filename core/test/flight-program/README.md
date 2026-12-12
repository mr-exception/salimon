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
