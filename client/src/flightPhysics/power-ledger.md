# Isolated ship power ledger

This fixture exercises the [N4 power contract](../../../docs/flight-physics-and-power.md#n4-approved-integration-2026-12-10)
and [J3 protected reserve](../../../docs/module-progression-and-expeditions.md#expedition-planning-and-protected-reserve).
It is independent of the browser Core, resource inventory, save schema and flight entry points.

- A quantum is 1/60 J. A 60 Hz tick requests one quantum per requested watt.
  All amounts and revisions are safe nonnegative integers. Stored charge is
  free charge plus protected safety plus the sum of flight balances.
- Critical and life-support requests run first. Within each tier, smaller
  priority numbers come first, then stable ASCII consumer IDs. A consumer
  can request once per tick. A degrading consumer can use a partial grant.
  A pausing consumer requires its entire draw and otherwise spends zero.
- Critical consumers may draw free charge. Only critical life support and
  authorized emergency requests may use protected charge after free charge.
  A flight request can use only its named reservation, and other requests
  cannot spend that reservation. A reservation admission requires the
  configured safety target to be funded and moves only free charge. On
  completion or cancellation, only the unspent balance returns to free
  charge. These conflict and pool-order choices are fixture policy.
- After draws, generation accepts the minimum of the caller's available
  energy, generation rate and remaining capacity. Generated charge fills
  the protected target first and becomes usable on the next tick. The
  generation receipt is the amount the caller must settle with its fuel
  authority. The fixture does not convert fuel or define item mass.
- A stale revision and malformed state reject. A denied reservation returns
  the original snapshot. Replay from the same JSON snapshot and same inputs
  gives the same receipts. An integrating authority would commit state and
  receipts together and must bind eligibility, budgets and command revisions.
  The owner command adapter may raise or lower the safety target on that
  revision. The change only redistributes free and protected charge. The ledger
  itself does not implement persistence, clocks, or canonical Scout thresholds.

Run `node --experimental-strip-types --test src/shipPowerLedger.test.ts`
from `client/`.
