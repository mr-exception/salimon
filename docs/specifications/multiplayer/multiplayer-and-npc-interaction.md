---
title: "Multiplayer & NPC Interaction"
domain: "specifications/multiplayer"
status: mixed-contract
---

# Multiplayer & NPC Interaction

> **D1 owner-approved (2026-12-14):** [Character lifecycle D1](../characters/character-lifecycle-d1.md) governs power/wear death, dynamic pod claims/unassignment (including offline PvP), confirmed logout, 60-second network grace, transfer codes, suitless arrival and primary items. Conflicting predecessor wording or TBDs below are superseded; unrelated open questions remain.


> Use [backend architecture](../../architecture/backend/backend-architecture.md), [Stasis Pod](../characters/stasis-pod-and-transfer.md) and [navigation redesign](../navigation/navigation-design.md) as the current shared-time and reconnect/flight authority. Older conflicting reconnection and prototype assumptions are superseded.

## Current implementation and 2D presence boundary

**The online game is a shared world with Core as its authority.** Players see each other, move, trade, dock and board in one world, and Core decides every
result. [Delivery status](../../STATUS.md) and the [feature parity table](../../architecture/backend/client-migration-contract.md#feature-parity) name what works today. Public hosting is
not established. There are no NPCs, no combat, no economy and no factions yet. Those parts of this document are design for later. In the local development build, the
cockpit owner/chair reservation and Web Lock are **not** online admission, player presence or anti-cheat.

The world stays overhead 2D: a pilot in the cockpit stays seated and visible to others. After 60 seconds without a connection the avatar leaves the world and releases its
interactions. **A character that left comes back at its assigned [Stasis Pod](../characters/stasis-pod-and-transfer.md), not at its last position.** Losing the pod while offline means death and a new
run; the last place of the ship alone does not decide that. Combat damage stays ship-wide; deliberate modular dismantling is separate future construction.


> Historical native evidence is available in the [archive](../../decisions/2d-migration-register.md); current delivery is tracked in [browser status](../../implementation/current-client-status.md).


> **Updated player presence (2026-11-04):** The approved [cockpit, disconnect and reconnect contract](../navigation/cockpit-navigation-and-reconnect.md) supersedes any implication below that an **offline avatar stays visible** or a disconnected player retains an occupied ship chair. Individual room/module damage is deferred; ship-wide damage/destruction governs the new 2D gameplay scope.


## Multiplayer direction
Salimon uses a **persistent shared world**. Multiplayer is not a separate session mode; players physically inhabit the same evolving universe and encounter one another by traveling to the same places.
## Player presence
- Players meet naturally in the world rather than through lobby matchmaking.
- A player can physically enter another player's ship; multiple players can travel together aboard one ship.
- **On disconnect the avatar is removed entirely** from the world, and active interactions (including cockpit seating) are aborted and released. The user does not leave behind a simulated offline body.
- **On future reconnect, spawn at the character's assigned functioning Stasis Pod**, even after exploring somewhere else; do not resume earlier interactions. Keep precise planet-fixed and ship-local positions for loot/collision/transaction causality rather than as login targets. The current local client has no multiplayer pod system.
- An offline character **dies if their assigned pod is destroyed/dismantled** (including destruction of the host ship). Next login starts a fresh run; no rescue-only session or posthumous replacement. Destroying an unrelated ship containing their last departure position does not itself cause pod-loss death.
- Leaving one's own ship does not change its ownership or provide a free travel shortcut. A Stasis Transfer is a separate deliberate, **approved**, equipment-dropping relocation with one-hour code; the original ship stays where physics places it.
- Detailed rules: [Stasis Pod/logout/transfer](../characters/stasis-pod-and-transfer.md) supersedes older [cockpit/reconnect](../navigation/cockpit-navigation-and-reconnect.md) exact-location spawn rules.

## Shared ship rules
- Ship ownership is **immutable per character/run**, one owned ship per run, not one inherited ship per account. A deceased owner's intact ship persists for salvage, but nobody receives its pilot authority. Each fresh run gets its own new Scout.
- Only the owner may operate navigation/cockpit controls. The powered cockpit desk opens the 3D radar from default 2D play; the owner's avatar stays **seated** in the cockpit and visible to other connected players.
- One active pilot-chair occupant at a time; normal exit returns to standing 2D, power loss returns to seated 2D, and power restoration does not reopen radar.
- Visiting players may walk inside and interact with other modules, including weapons, repair, cargo and machinery unless a later system-specific rule restricts an interaction.
- There is no general invitation/role system required for basic access; physical access to the ship is the main gate.
- When the owner disconnects, remove their avatar and release cockpit authority. Passengers remain aboard and cannot pilot the owner's ship. Ship motion and machinery continue. A friend may build an unassigned pod, redeem a living player's one-hour code and obtain **explicit online approval** for transfer; transfer drops that player's ordinary gear/suit as recoverable loot and switches only pod binding, not ship ownership.
## Direct trading (approved 2026-12-27)

The owner approved direct trading between players on 2026-12-27, recorded in [#1351](https://github.com/mr-exception/salimon/issues/1351):

- Two players meet in the world and offer each other items or equipment that their characters carry.
- Both confirm the same terms. Changing an offer takes back both confirmations.
- The server settles the whole exchange at once, or nothing of it.
- One side may offer nothing, which makes the trade a gift.

This milestone has no marketplace, no fee, no currency and no trade over a distance. Ships, pods, permissions, tool upgrades, discoveries and other
progress are not items and cannot be traded. The physical currencies of the [economy model](#confirmed-economy-model) and trades with NPCs stay future work.

[D1.7](../characters/character-lifecycle-d1.md#d17--primary-items) decides what is tradable: every physical item, without exceptions for unique
or mission-critical ones. [R1](../inventory/unified-item-inventory.md) decides how items are counted and what fits. Neither is repeated here.

### Rules of a trade

The approval sets no numbers. These rules follow from existing contracts and add no distance, time limit or item class.

| Topic | Rule | Follows from |
| --- | --- | --- |
| Who | Two different living characters of connected players. Both are in the world, stand, and are awake enough to work. | Taking [public loot](../characters/loot-wreck-recovery-d2.md#d21--public-physical-loot) |
| Where | Both are on the same ground, or aboard the same ship, wreck or station, as close to each other as loot has to be to take it. A door or hull between two frames separates them. | The same reach as for loot |
| How many | A character has at most one trade, which starts with the invitation. | The same rule as for a [Stasis Transfer](../characters/character-lifecycle-d1.md#d14--transfer) |
| Start | One player invites the other. The other accepts or rejects. Nobody can offer anything before that. | |
| Offer | Whole items and loose gear of the character's own load. A suit brings its installed modules. Worn gear and modules in a worn suit have to be taken off first. A player changes only the own offer. | R1, and the rules for dropping things |
| Confirm | Each player confirms exactly the terms that the page shows. Any change to an offer needs two new confirmations. An exchange of nothing for nothing cannot be confirmed. | Owner approval |
| Capacity | Only the two loads after the exchange have to fit, so two full characters can swap. If one would not fit, nothing changes and both offers stay open. | R1 |
| End | Either player can cancel at any time before the exchange. The trade also ends when one of them moves out of reach, sits down, enters a pod, is too exhausted to work, loses the connection, leaves the world or dies. | |

### Nothing is held back

An offer reserves nothing. The items stay with their owner, who can still eat, drop, store or use them. This needs no new kind of custody, so no end
of a trade has to give anything back, and nothing can be lost or doubled in between. The price is that an offer can become outdated:

- If an owner no longer carries something that was offered, it leaves the offer.
- Any change to what either character carries takes back both confirmations, even if the offers stay the same. Wear of gear does not count.
- At the exchange the server checks both characters, both connections, their places, both loads and the terms once more in the same transaction.

### Failures and repeats

- The exchange changes both loads in one durable transaction. Counts, identities, condition and exact mass are the same before and after.
- Repeating a request gives its first answer and never trades twice. If an answer is lost, asking again tells what happened.
- An open trade lives only in the running server. A restart ends it, and nothing has moved. A finished exchange survives.
- When requests compete, the server settles one after the other. A cancellation that comes after the exchange finds no trade any more.

### What others see

Only the two players see their trade. Each sees both offers, whether each one is confirmed, and what the other offers with its condition. Nobody
sees what else the other one carries. If the exchange would not fit, both only learn whose load is too full. Everyone nearby sees the characters as before, and
nothing shows that they trade.

### Limits of this milestone

A trade has no time limit, because distance and connection already end it. Nothing stops a player from inviting the same person again and again. The
invited one can reject or walk away. Limits against that, a trade history and secure trade over a distance would need new decisions, and nothing depends on them yet.

Delivery is tracked in [#1352](https://github.com/mr-exception/salimon/issues/1352) to [#1355](https://github.com/mr-exception/salimon/issues/1355). See [delivery status](../../STATUS.md) for what works today.

## PvP and conflict
PvP is a natural part of the world.
- Players may damage one another.
- Players may damage other players' ships.
- Players may fight or rob NPCs.
- Ship and on-foot combat coexist with survival, travel, faction, and economy systems.
The backend must validate combat outcomes and other anti-cheat-sensitive changes.
## NPC direction
NPCs are autonomous actors rather than static quest menus. Each NPC is backed by AI-driven decision-making and exists as one canonical entity in the shared world.
## NPC capabilities
NPCs may:
- travel through the same simulated universe as players;
- remain at locations;
- trade;
- give or complete quests;
- form alliances or hostility;
- form groups/unions/factions;
- fight, rob, cooperate, negotiate, or flee;
- develop relationships and reputation with players and other NPCs;
- influence territories, stations, resources, and markets.
NPCs are not intended to become permanent crew aboard the player's ship.
## Dialogue and memory
Dialogue is free-form rather than traditional fixed multiple-choice RPG dialogue.
- The player writes what they want to say.
- The NPC responds through an AI model using the NPC's personality, state, knowledge, memories, and world context.
- Important dialogue and relationship memories are globally shared across all players.
- A quest belongs to the shared world: if another player resolves an NPC's unique quest, it should not still appear as unresolved for everyone else.
## Factions and economy
NPC factions may control or influence:
- territories;
- stations;
- resource access;
- local supply chains;
- local prices and markets.
Markets should support location-dependent supply and demand rather than one universal price table.
## World synchronization
The backend broadcasts changes relevant to each player's local area and receives player actions that may affect the world. Some state is strictly backend-authoritative, including protected astronomical motion, canonical NPC state, economy-critical changes, and other global simulation rules.

**Planet consistency:** the installed offline pack and future authoritative backend resolve each celestial body to the **same versioned canonical multi-seed definition** (or verified hash/ID), so two players cannot receive different base canyons, resources or fixed sites at the same coordinates. Mutable depletion/world events are synchronized as server-authoritative deltas. For approved migrations of previously published fictional planets, the server coordinates a **single active canonical revision**, gates affected interactions while migrating persistent state and requires validated preservation/remapping of character/ship/object positions, terrain support, resources and discoveries; players must not simultaneously collide with different versions of the same planetary surface. Published real observed solid bodies retain their original physical surface from first authoritative real-scale publication; the current compressed six-body fixtures are exempt. The server rejects incompatible generator/catalog versions rather than quietly sending a different world. See [canonical planetary generation](../universe/canonical-planet-generation.md). This is a future architecture contract; no multiplayer backend exists in the current client.
## Combat scope
Combat includes both:
- **Ship combat:** railguns, lasers, cannons, beams, and other installed ship weapon modules.
- **On-foot combat:** melee weapons, ranged weapons, throwable weapons, grenades, grenade launchers, and future equipment.
Threats may include pirates, hostile factions, creatures, environmental hazards, collisions, debris, mechanical failures, and other dynamic events.
## Confirmed NPC autonomy
- NPCs make high-level decisions periodically and also react when relevant events or direct interactions occur.
- NPCs can die permanently, including important characters; the story and faction state may change as a result.
- Some immortal NPCs or persistent world clues may be authored where required to keep critical narrative paths recoverable.
- NPCs can dynamically create quests from their own goals, problems, relationships, and world state rather than relying only on authored quest templates.
- NPCs have player-like freedom to found factions, start wars, capture stations, change markets, cooperate, betray, attack, or destroy other actors.
## Confirmed economy model
- The universe can have multiple currencies. A currency is represented by a physical trade item, such as coins, rather than an abstract global account balance.
- Players can craft and sell almost everything, but some unique world items are non-craftable and remain scarce.
- Supply chains are physical: goods must actually be transported between locations, and distant markets can run out of resources.
## PvP, crime and combat consequences
- The **Solar System is the primary restricted/safe-law region**. Outside it, PvP is generally unrestricted.
- Murder, piracy, theft, and attacks on neutral actors can produce reputation loss, bounties, faction hostility, NPC security/police response, and player-driven bounty consequences.
- **Current new 2D scope:** ship damage/destruction applies to the **ship as a whole**; individual room/module damage and detachment are postponed. Historical detailed localized-damage concepts remain a future design topic, not an active rule. See [cockpit/reconnect scope](../navigation/cockpit-navigation-and-reconnect.md).
## Global population model
- Salimon targets one global MMORPG-style universe rather than separate gameplay shards.
- Players sharing the same location should, in principle, be able to see one another. Scalability solutions should preserve shared canonical presence instead of creating independent copies of the world.

## Future multiplayer travel and shared-clock Jump Drive

The [approved future travel contract](../navigation/jump-drive-and-interstellar-travel.md) specifies exactly **one authoritative global real-time clock** for every player, ship and offline journey; velocity does **not** cause relativistic proper-time divergence, alternate player timelines, or a world-time skip. Real-distance coasting and new Core-joule-to-impulse thrusters coexist with a **fictional Spatial Jump Drive** that changes the ship's position but retains its pre-jump inertial velocity and orientation. This module is not the unverified lore wormhole. Ordinary continuous propulsion above c remains a separate unresolved decision.

The owner-operated future Jump Drive must reject activation when **engines are switched on** (including zero throttle), validate Core charge and destination safety, and atomically move the **whole occupied ship and onboard cargo** into a shared quantum-themed loading stage before committing exactly once to a canonical target. All passengers share the same transaction and current universe time; disconnected players cannot trigger automatic jumps or end up in duplicate/alternate versions of the ship. Server authority must serialize jump command identity, energy debit/refund, destination+epoch, participant state and reconnection recovery; clients may predict visuals but never authorize their own persistent relocation. The panel uses six light-distance inputs and initial N=20% virtual speed-gap conversion. Preserve player-known-chart secrecy for unknown celestial targets. None of this implies that a multiplayer backend has already shipped.
