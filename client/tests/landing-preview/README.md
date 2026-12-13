# Survey Basin landing qualification

This isolated built preview exercises [N3 planetary operations](../../../docs/navigation-design.md#approved-n3--planetary-operations).
Run `npx playwright test -c playwright.landing-preview.config.ts` from
`client/`. The config serves a built fixture and an in-memory authority
on loopback. The normal application build and its save schema are separate.

- One versioned airless globe publishes a survey pad with the shared
  surface grid's site ID and body-fixed radial. The globe uses the
  world-view projection. The server validates the entire selected identity
  and resolves the fixed tangent frame independently of the renderer.
- Eligibility checks surveyed slope, obstacle, liquid, footprint and a
  bound approach. The preview runs the same transition function as the
  approved flight. The approved schedule waits one second on the shared
  60 Hz fixture clock, then uses paid Reverse to deorbit and paid Ahead to
  brake along the fixture's fixed inertial heading. No warp or step
  skipping occurs. These numbers are fixture-only, with one qualified
  initial orbit and approach opportunity.
- Every step uses the shared swept sphere contact and integer ship energy
  ledger. Touchdown requires unpowered contact on the published globe,
  footprint clearance at the site, inward relative motion, and a relative
  speed within the fixture limit, after subtracting surface rotation. A
  powered impact would require a settlement policy outside this route.
  Cancellation releases only unspent charge. Blackout and unsafe contact
  create no surface admission; their last physical states stay observable.
- The authority creates a single handoff and spawn identity on successful
  contact. The overhead rendering uses its committed tangent offset.
  Reload or reconnect reads the same in-memory fixture record and never
  creates a second spawn. It is scoped to one preview server lifetime,
  with no durable server restart, production multiplayer, or local-save
  migration claim.
