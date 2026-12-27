---
title: "Phase D1 — Stasis Pod and character lifecycle"
domain: "specifications/characters"
status: approved-future
---

# Phase D1 — Stasis Pod and character lifecycle

Owner-approved 2026-12-14 (D1.1–D1.7). Future design, not shipped. This contract supersedes conflicting older rules in the pod, presence, persistence, progression and multiplayer documents. Preserve per-run ship ownership, shared real-time simulation, no resurrection, exact item identity and durable transaction requirements.

## D1.1 — Power, durability and offline survival
- A pod draws continuous Core power and incurs operational durability wear while occupied (including offline stasis); unoccupied pods draw no power. No internal battery. Critical load eligible for protected emergency reserve. Independent efficiency and maximum-durability upgrades; each occupied pod draws independently.
- Operational requires power and positive durability. Online assigned characters survive power interruption or zero durability, retain binding and must restore power or repair before safe logout. Power restoration resumes operation automatically; durability requires repair.
- An offline assigned character permanently dies on loss of required pod power or zero durability, even if subsequently restored. No grace, automatic rescue or retroactive resurrection. Distinguish genuine simulated depletion from infrastructure failure.
- Fully charged starter Core, with no other consumers or generation, must sustain one occupied starter pod for at least 10 real-world days; starter durability must also last at least 10 days. Example only: 2 MJ / 2 W = 11.57 days. Final rates must be qualified against actual approved Core capacity and competing loads, not hardcoded from this example.
- Show estimated survival time and low-reserve warning before safe logout, accounting for active and scheduled operations, other pods and durability.

## D1.2 — Assignment and safe logout
- Accessible functional pod can be claimed by entering it, even when previously assigned to an offline character; an online physically occupied pod cannot be claimed. Each living run has at most one binding and each pod at most one assigned character. If claiming the target would kill an offline occupant, warn the claimant of the permanent death and require explicit confirmation before committing the claim. After confirmation, revalidate both bindings and the occupant's presence. If the confirmed outcome has changed, require a fresh decision. Commit the claimant's previous binding release, the target reassignment and the offline occupant's death together in one durable transaction. Cancelling the claim leaves the bindings and occupant unchanged. Leaving after a committed claim or cancelling Safe Logout keeps the new binding.
- After the claim commits, entering displays a separate Safe Logout confirmation. Only that confirmation followed by a durable server commit constitutes safe logout. Preserve inventory and equipment; remove avatar and release controls. No countdown; allowed while landed, orbiting or travelling including scheduled jumps. Reconnect inside assigned functional pod.
- Physical interaction permits Enter, Assign player (invitation workflow), Unassign, Repair and Dismantle. Reassignment, unassignment, dismantling or destruction of an offline character's assigned pod causes permanent death. For online characters these invalidate binding without immediate death. An online character without a functional binding cannot safely log out; ending session without one causes permanent death. Explicit warning/confirmation for deliberate actions that cause permanent death. No offline raid protection or remote code-only raid; physical access and applicable permissions required.
- Pod reassignment does not transfer ship ownership or cockpit rights. Destruction/dismantling and support constraints remain governed by construction contract; detailed salvage is D3.

## D1.3 — Disconnects
- Safe logout commits immediately; intentional unsafe logout immediately drops all carried gear/items, including unique and mission-critical items, at the validated departure anchor, and returns to a functional assigned pod on next login; without one, permanent death.
- Unexpected network loss: 60-second configurable grace. While the avatar remains in the world during grace, apply online pod-loss rules. Pod destruction or reassignment invalidates the binding, and power or durability failure makes the pod nonfunctional. The avatar remains visible, collidable and vulnerable to hazards and PvP. Release stale controls. Reconnecting within grace restores the same living character at its actual location. At expiry, resolve unsafe logout once using the committed avatar and binding state. If the character is still alive and has no functional assigned pod, commit permanent death. If the character already died during grace, retain that outcome. Serialize expiry with reconnect, pod-loss and death events so retries cannot duplicate death or loot. Server crashes/maintenance alone do not cause loot loss or death; recover authoritative state, distinguish infrastructure failure and genuine simulated hazards. Preserve checkpoint and fencing policy.

## D1.4 — Transfer
- Both living players online; host physically accesses operational destination pod; invitee explicitly accepts. Unlimited distance, instant domain relocation after validation (loading as needed), no extra energy cost or cooldown. Allowed while landed, orbiting or travelling.
- Reject active combat or damage within last 60 seconds, dead/logout state, or another pending transfer. Revalidate at commit. Drop all carried items, tools, suit and installed modules at departure, including unique and mission-critical items; preserve non-item health, hazard buildup, progression and discoveries. Release previous binding, assign destination and relocate atomically. Ship ownership/cargo unaffected. No transport of physical possessions through Stasis Transfer.

## D1.5 — Invitation authorization
- Invitee generates cryptographically random 8-character alphanumeric code, valid one hour, one active code per run, single use on successful transfer. Regeneration revokes old code; cancellation allowed before commit. Store verifier/hash, never log plaintext; **Owner-approved (2026-12-22):** limit failed invitation-code guesses to five per minute per requesting account, using server-side authoritative rate limiting; failed guesses never consume or invalidate another player's invitation. Preserve the existing one-hour validity, single active code, revocation on regeneration and commit-only single use.
- Host enters code in pod's Assign player interaction. Invitee receives confirmation identifying host and ship, inventory loss, no exact destination coordinates. Approval expires after 60 seconds or code expiry, whichever comes first. Rejection/expiry does not consume code. Pod not reserved during pending approval; cancel on assignment change, destruction, power loss or invalid state. If target belongs to offline character, host explicitly confirms resulting death. No changes until durable transfer commit; validate both sessions and all revisions. Interrupted or failed approval must not partially transfer or kill.

## D1.6 — Suitless arrival
- Arrive inside functional destination pod; pod provides independent habitable environment. No carried inventory/suit, starter equipment, healing or temporary invulnerability; retain health and hazard buildup. Player can remain inside, access personal inventory and interact with nearby players to receive equipment. Warn before exiting into unsafe environment but allow voluntary exit; normal hazards apply outside. Validate physical spawn and region readiness before transfer.
- **Owner-approved arrival and departure rules (2026-12-22):** normal pod reconnect and Stasis Transfer place the avatar inside the verified assigned functional pod. An obstructed exit keeps the avatar inside until physical clearance is restored; never relocate the avatar to another room or outside to bypass obstruction. Preserve the existing D1 outcome when a pod is genuinely nonfunctional or binding is invalid. Recoverable possessions from death, unsafe logout and transfer use the character's last validated physical departure anchor and frame; ship-local loot moves with the ship and free-space loot inherits authoritative pose and velocity. If no valid anchor can be established, preserve custody durably and block the affected placement/outcome until safe resolution; do not delete, duplicate or teleport the possessions. See [D2](loot-wreck-recovery-d2.md).

## D1.7 — Primary items
- **Owner decision (2026-12-22):** remove the protected character-bound primary-item exception. All physical inventory items, including rare, legendary, globally unique and main-mission objects, are voluntarily droppable, tradable and lootable by other players; they use R1 custody, stack/slot/mass rules and stable identity where unique. On death, unsafe logout or Stasis Transfer, recoverable carried possessions enter the same D2 physical loot boundary, with no exception based on rarity or mission relevance. Safe logout preserves all carried items while the living binding remains valid. Character death does not itself destroy a recoverable unique item. A different player may take the actual item from the deceased character's loot. Non-item achievements, discoveries and historical records are separate from physical custody. How players trade directly is specified in [direct trading](../multiplayer/multiplayer-and-npc-interaction.md#direct-trading-approved-2026-12-27).
- Do not automatically mint replacement or duplicate items per player. Where a catalog item is genuinely unique, preserve its one identity across transfer, storage, death and recovery. **Owner-approved mission-critical policy (2026-12-22):** the current legitimate holder can use a mission-required item for its designated mission purpose regardless of the original discoverer, subject to independently approved mission prerequisites. Mission-critical items do not automatically expire; [D2](loot-wreck-recovery-d2.md#d22--valuation-and-retention) governs retention. Exact acquisition/distribution and detailed mission prerequisites remain separate decisions.
- **Owner-approved destruction and rediscovery (2026-12-22):** unique items may be genuinely physically destroyed under the authoritative item/ship destruction rules. Durably record the terminal identity and causal outcome; no checkpoint or retry may revive it. Only verified irreversible destruction of a mission-critical unique item makes a replacement discovery eligible after a configurable delay. Publish a new discoverable physical opportunity elsewhere in the canonical universe; it is not an automatic grant, transfer or resurrection of the destroyed instance. Atomically enforce at most one active instance of the globally unique definition across all locations and players, including pending discovery and loot. Loss of track, hiding, abandonment, existing loot/wreck custody, offline ownership or an uncertain transaction cannot trigger replacement. The delay, eligible sites and discovery mechanics are content/balancing decisions. The predecessor protected-item implementation (#1165) has been removed from Core.

## Implementation and acceptance
- Use R1 integer item counts and stable instances, trusted unit mass, exact conservation; historical raw-gram balances only through explicit migration. Atomic/idempotent binding, transfer, loot, power/durability terminal outcomes, code consumption and death receipts. Race tests: concurrent claims, offline reassignment/unassignment, power restoration after death, multiple pods, grace reconnection/expiry, pod loss during grace with and without prior avatar death, server failure, combat/expired/changed target transfers, host confirmation, suitless arrival, unique/mission-item transfer and recovery without protection exceptions, stable identity, and stale checkpoints. Never resurrect from checkpoint or duplicate loot; verify 10-day energy and durability forecasts.
- [D2](loot-wreck-recovery-d2.md) records approved loot, retention, wreck recovery, docking and relative navigation rules and their open tuning and geometry decisions. D3 component salvage, D4 partition/recovery budgets, physical pod geometry and integrated transfer-code abuse/replay qualification remain; arrival, departure and invitation-code limits are approved.

### Internal pod power implementation

Core uses the shared 60 Hz ledger to settle distinct occupied-pod life-support
requests with access to protected reserve. Flight reservations stay isolated.
Only fully funded operation incurs wear. The transaction candidate includes
the exact grant and first simulated offline failure intent. The owning tick
must persist the intent with the committed outcome before acknowledging
success. A paused or missing simulation tick produces no progress or failure.
The module can use different efficiency and maximum-durability ratings.
Repair restores explicit durability, while an upgrade does not fill it.

The forecast uses known load phases, competing pods and stored power. It
reports remaining funded ticks, the modeled low point of protected reserve
and uncertainty after the supplied horizon. Its stored-charge projection
assumes no future generation.

With the approved browser resource-slice Core at 2 MJ, no generation and no
competing loads, each candidate integer request of 1 or 2 W has enough stored
energy for ten days at 60 Hz. At one durability unit of wear per funded tick,
the qualification uses 51,840,001 initial units so the pod remains operational
after 51,840,000 ticks. These bounds qualify candidate profiles. The [approved
starter pod](../spaceships/module-progression-and-expeditions.md#approved-scout-module-balance-2026-12-23)
draws 2 W and lasts 60 occupied days, which is 311,040,001 initial units. The
reserve-warning threshold remains an owner decision.
The [starter Core](../navigation/flight-physics-and-power.md#approved-starter-scout-balance-2026-12-23)
is approved.

### Internal pod assignment and loss implementation

The Core owner boundary resolves reach, occupancy, current presence and the
pod revision inside the lifecycle transaction. A deliberate action that
would kill an offline occupant requires an explicit confirmation bound to
the actor, previous binding, target pod and occupant revisions. Cancellation,
reconnection and changed assignments cannot reuse that confirmation. A claim
only changes assignment. Safe logout remains a separate future operation.

Confirmed claims and pod loss can commit terminal custody, loot and the
affected bindings in one durable operation. Online destruction, dismantling
or unassignment removes the binding. Online power or wear interruption
keeps it. The verified simulation owner supplies the same tick's power
outcome. Infrastructure pauses provide no such outcome. An unoccupied pod
can report readiness from remaining eligible charge without drawing energy
or incurring wear.
