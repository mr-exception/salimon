# Shared flight-physics kernel

This is the N4 kernel shared by the browser and Core. The kernel has no
dependency on the renderer, current flight controls, inventory or saves.
[Live flight](../../../docs/architecture/backend/backend-architecture.md#live-flight) runs it in Core
through the programs in `scout-flight.ts`. The normal browser route does not run it yet. See
[flight physics and power](../../../docs/flight-physics-and-power.md) and
[canonical planetary generation](../../../docs/canonical-planet-generation.md).

## Contract

- Every call uses a single declared local inertial frame. Positions are
  metres, velocities m/s, current canonical ship mass kg and epoch/step
  seconds. Translate split galactic coordinates to a local frame before
  calling. The kernel neither flattens galactic coordinates nor obtains
  ship mass from inventory or raw material grams.
- Load the expected source ID, schema/revision, frame and complete body IDs
  separately from the data. Version 1 copies validated body records with
  explicit validity intervals and constant-velocity ephemerides. An empty
  declared body list is vacuum. Missing records or invalid data throw.
  Canonical digest resolution and curved ephemerides belong to a future
  adapter. Fixture IDs carry no production catalog identity.
- Newtonian point gravity selects the strongest four sources by default
  with stable ID tie-breaking. Selection is configurable. The v1 kernel
  uses no hysteresis or blending. A kick-drift-kick step is at most one
  second. Long propagation requires explicit caller steps. The validated
  source must cover the full requested epoch interval.
- The caller supplies paid joules and power. The kernel applies impulse at
  the approved 1 N·s/J, splits powered and coasting time, and returns used
  and unapplied joules. It does not own a battery, authorize reservations,
  mint thrust or bill kinetic energy. A contact reports only propulsion
  through the hit. Receipts use floating-point SI, so a future exact ledger
  adapter must define rounding and settlement before runtime integration.
- The standalone sweep follows a line. A step instead sweeps the
  quadratic position used by its velocity-Verlet drift, with the starting
  gravity and funded acceleration held constant over each powered or
  coast segment. Contact position, elapsed time, and spent energy use the
  same root. Sweeps check all translating spheres and optional terrain
  solids with sloped triangular roofs, including bodies outside the gravity
  subset. Contact stops the step without resolution or extra thrust.
- Derivative roots partition the sweep into intervals for signed sphere
  clearance and terrain half-space distances. Candidate times are checked
  against the evaluated geometry, and initial overlap uses the actual
  point. Sign changes are bisected until no midpoint is representable
  or 128 iterations are reached. At a nearly tangent candidate, the
  floating-point envelope is proportional to the sphere radius or
  the terrain terms evaluated at that time. Classification inside
  the envelope can be conservative. Extreme cancellation and nearly
  multiple roots have no scale-independent error guarantee. The sweep
  follows the integrator's path. Changing gravity between samples, rotating
  terrain, and ship hull extent require separate qualification.
- Steps that would use a drift or endpoint velocity at or above light
  speed reject the entire step without a new state or energy receipt. No
  velocity clamp, free brake or relativistic conversion runs. This is a
  conservative admission rule, not the approved numerical enforcement
  policy for production near-light-speed flight.

## Reference budgets

Run `node --experimental-strip-types --test src/flightPhysics.test.ts`
from `client/`. The values below are fixture measurements, not balance
targets or global error bounds.

| Reference | Steps | Measured error | Fixture limit |
| --- | --- | --- | --- |
| 200 s circular orbit, analytic position | 1, 0.5, 0.25 s | 0.193, 0.0481, 0.0120 m | 0.014 m at 0.25 s |
| 200 s eccentric orbit, independent RK4 at 1/64 s | 1, 0.5, 0.25 s | 0.250, 0.0625, 0.0156 m | 0.020 m at 0.25 s |
| Fine terminal relative specific energy drift | 0.25 s | 1.58e-11 circular, 3.64e-5 eccentric | 1e-4 |
| Translating sphere and sloped roof, analytic line intersection | 1 s | 0 s at fixture precision | 1e-14 s |
| Radial fall, analytic arrival at body radius | 1/8, 1/16, 1/32, 1/64 s | 1.96e-3, 5.97e-4, 1.65e-4, 4.46e-5 s | 5e-5 s at 1/64 s |

Position convergence improves by at least 3.8× per halving in both orbit
fixtures. These tests do not validate canonical Vesper/Scout ascent,
capture, approach/landing limits, atmospheric drag, power endurance,
cross-platform bitwise replay or renderer integration.
