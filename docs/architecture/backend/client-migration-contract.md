---
title: "Client migration contract"
domain: "architecture/backend"
status: implementation-record
---

# Client migration contract

What the live server offers to the online client, as tested in [#1216](https://github.com/mr-exception/salimon/issues/1216)
on 2026-12-24, and what must hold before the shipping client uses it. The client work is
[#1217](https://github.com/mr-exception/salimon/issues/1217), [#1218](https://github.com/mr-exception/salimon/issues/1218)
and [#1219](https://github.com/mr-exception/salimon/issues/1219). Rules of each feature stay in
[backend architecture](backend-architecture.md) and the specifications it links.

Public online play stays off. Nothing here is evidence from a hosted server.

## Who owns what

| Owned by Core | Owned by the client |
| --- | --- |
| Account, session, one connection per account | Sign-in forms and keeping the CSRF token |
| Position, collision, doors, seats and flight | Input, prediction of its own walk, interpolation, camera |
| Items, gear, energy, machines, health, death | Showing them. A change counts once its receipt says `accepted` |
| What a player may see | Drawing it. Nothing else may be inferred or loaded from local saves |

### Sign-in screens (#1402)

The game and the account preview share the screens of the [approved sign-in](backend-authentication.md#browser-sign-in-and-google-continuation-owner-approved-target-2026-12-28).
Core stays the only authority for identity, registration, sessions and admission.
The [Deep Space menu design](../../specifications/experience/player-experience.md#deep-space-online-menu-owner-approved-target-2026-12-28)
is the approved presentation. The screens without a session, the lobby and the account area follow it.
A request that ends the session, or finds it ended, leads to the sign-in and says why. The flow and security requirements below remain authoritative.

- The first screen has the username or email, the password, **Sign in**, **Forgot password?**, **Create account** and
  one **Continue with Google**. **Other account help** has the other requests by mail, one below the other.
- Each of these screens starts empty. A password is cleared as soon as its form is sent.
- **Continue with Google** opens Google in the same tab. If Core refuses the first request, the page shows the
  Turnstile check and goes on by itself once it passes.
- On return the client removes the hint from the address and asks Core, first for the session and then for an open
  registration. A known player sees the account. A new one chooses a username, accepts the policies and is signed in.
  A reload keeps that form until the registration expires. The hint only chooses the words of a message.
- Nobody enters the world without **Enter the world**. Nothing about the account is stored in the browser.
- Linking Google is under **Manage account** and still opens its own tab.
- The policies open in their own tab at `/terms` and `/privacy`. These [static pages](private-launch-hosting.md#policies) run no script and ask Core
  for nothing, so anybody can read them.

## Messages

The [shared codec](../../../core/src/gameplay-network/protocol.ts) is the contract. It names every field, so this page
does not repeat them. The client imports the same file. The connection is a WebSocket on `/api/v1/gameplay` with the
subprotocol `salimon.gameplay.v21`, the session cookie and the exact client origin.

1. Core sends `connected`, a `window` and then snapshots. A new `window` follows every ten minutes. Without a character a snapshot has no `self`.
2. The client sends commands numbered 1, 2, 3 without gaps, and Core answers each with one receipt.
3. `provision` creates a character once, and `enter` puts it into the world. If no start is ready, the receipt says `unavailable` with the result `no-start` and `retryAfterS`. Nothing was created, and the client repeats the same operation ID later.
   A `world` message comes before the first snapshot of a planet that the client does not contain. It has what the client draws and predicts with. Only whoever is on that planet gets it. A new connection always enters again.
4. `move`, `walk-to`, `approach`, `enter`, `read-notebook`, `read-chart` and `follow-marker` belong to the connection. Every other request except `sync` carries an operation ID: the latest window, a colon and a new name. Asking
   again with the same ID and content, also from a new connection, returns the first outcome. Receipts are kept for seven
   days, and definitive refusals for 24 hours. Doors, standing up and the gathering tool also carry an ID, but only name the wanted state
   and keep no receipt. A window takes new operations for an hour. Later its IDs only find the outcome that they already have, and are
   `rejected` without one. The forecasts `forecast-flight` and `forecast-free` keep no receipt either. Core computes them again.
5. Requests that change contents name the revisions the player saw. A `rejected` answer to an old revision needs the
   newer snapshot and a new operation ID.

6. `self.notebook` holds one revision for marks, visits and the character's own markers. When one changes, `read-notebook`
   returns that section in pages of 32. Pages of different revisions do not belong together. Snapshots of others never
   contain any of it.

| The client sees | It means |
| --- | --- |
| Receipt `rejected` | Refused and nothing changed |
| Receipt `limited` | Not taken, because the account asked for [too much in a short time](backend-architecture.md#internal-gameplay-websocket). A new request did not happen. A repeated one can have happened before, so ask again later |
| Receipt `unavailable` | Not taken. For a move, send the next one |
| Message `unavailable`, close 1013 | Core lost its database, its clock or its pace. The last request may have settled, so ask again with the same operation ID |
| Close 1001 | Core is restarting |
| Close 1008 `Unsupported version` | Core serves another protocol version. The page must be reloaded |
| Close 1008, any other reason | The session ended or was replaced, or the input was invalid or too fast |
| Close 1009 | The message was too large |
| Connection refused | A browser cannot see the reason. Ask `/api/v1/auth/me` and `/api/v1/health/ready` |

## Versions

Both sides refuse a message with an unknown field, entity kind or request. A new optional field therefore already breaks
an older client. Only the contents of a receipt's `result` are open.

- The client and Core are built from the same revision. Core serves one version.
- Any change to the messages raises `gameplayVersion` and the subprotocol name together. Core is deployed first and the
  client right after it. Core tells a signed-in page of another version so, and that page asks the player to reload. It
  never takes the character from a current page. Until the matching client is deployed, a reload shows the same notice.
- `catalogRevision` names the published world. A client without this publication must stop, not guess. The client
  carries every published planet and takes the one that each snapshot names. It changes during a connection when a Stasis Transfer leads to another planet.

## Feature parity

*Journey* is the [two-player check](../../../core/test/online/readiness.test.cjs) through the public protocol of the
compiled Core. *Limits* is its [second part](../../../core/test/online/readiness-limits.test.cjs). *Ships* takes
two players through [meeting, docking, a visit and a wreck](../../../core/test/online/readiness-ships.test.cjs) with kills of Core.
*Station* covers [stabilizers and the station](../../../core/test/online/readiness-station.test.cjs) in the same way, and
*Wreck* a [visit to the wreck in orbit](../../../core/test/online/readiness-wreck.test.cjs). Other names are tests in
[`core/test/online`](../../../core/test/online).

The last column names the browser checks of the online game. `world` and `journey` play the built page against the
compiled Core ([source](../../../client/tests/online-world.spec.ts), [source](../../../client/tests/online-journey.spec.ts)), and so does
[`pod-claim`](../../../client/tests/online-pod-claim.spec.ts) and [`online-trade`](../../../client/tests/online-trade.spec.ts).
`panels` uses a [sample server](../../../client/tests/online-panels.spec.ts) with Core's rules.

| Former browser game | Live server | Evidence | Online page |
| --- | --- | --- | --- |
| Accounts, sign-in, sign-out | Yes | Journey, Limits | `world` |
| New journey | Yes, a fresh character per account and run. 16 sites in all | Journey | `world` |
| Walking, collision, aft door, click to walk | Yes, on the flat ground within 80 m of the zone centre | Journey, `walking`, `gameplay` | `world` |
| Seeing other players | New online, within 100 m | Journey, Limits | `world` |
| Mining and biomass | Yes, from shared outcrops | Journey, `gathering`, `cargo-crash` | `journey` |
| Ship storage | Yes | Journey, `cargo` | `journey`, `panels` |
| Energy Core and fuel | Yes | `ship-machines`, `machine-crash` | `journey`, `panels` |
| Fabricator | Yes | Journey, `ship-machines` | `journey`, `panels` |
| Gear Bench, suits, tool upgrade | Yes | `gear` | Tool upgrade and suit change in `journey`, the rest in `panels` |
| Hunger, rations, tiredness, health | Yes. A full stomach lasts three hours, in the browser 30 minutes | `vitals`, `gameplay` | Eating in `journey`, exhaustion in unit tests |
| Module wear, repair and upgrades | Yes, for the Core, thrusters, storage and pod | `ship-machines`, `machine-crash`, `pods` | `panels` |
| Takeoff, orbit, landing | Yes, also on other sites and with walking there | Journey, `flying`, `landing` | `journey`, `panels` |
| Meeting another ship in orbit | New online | `flights`, `meeting` | `journey`, `panels` |
| Crash | Yes, kills everyone aboard and leaves a wreck | `flying`, `wrecks` | `journey` |
| Reconnect, 60 s grace, sleep in the pod | New online | Journey, `gameplay`, `pods` | `world`, `journey` |
| Pod transfer by code | New online | `gameplay` | `journey`, `panels` |
| Claiming another pod by entering it | New online | `pod-claims` | `pod-claim`, `panels` |
| Ending the assignment of a pod | New online | `pod-claims` | `pod-claim`, `panels` |
| Direct trading with someone in reach | New online | `trades`, `trading` | `online-trade`, `panels` |
| Dropped loot, also dropped on purpose | New online | Journey, `loot`, `wrecks` | `journey`, `panels` |
| Free flight with a queue | New online. Turns, burns, coasts, velocities and the return to orbit are programs, not steering by hand | `free-flight`, `autopilot`, `readiness-free-flight` | `journey`, `panels`, unit tests |
| Manual flight and speed-gated landing | **No.** Replaced by flight programs and free flight. Nobody steers by hand | None | Not offered |
| Hazards and module wear | Yes, outside the starting zone | `exposure`, `hazards`, `landing` | `journey`, `panels`, warnings in unit tests |
| Scanner and contacts | Yes, for the owner in the pilot seat | `scanner`, `landing` | `panels`, unit tests |
| Navigation chart and saved routes | New online. The cockpit switches between the live scanner and the chart ([contract](backend-architecture.md#navigation-chart)) | `chart`, `scanner`, `journal-custody` | `panels`, `journey`, unit tests |
| Wrecks | Yes. Everyone can walk in and take what lies there | `flying`, `scanner`, `wrecks` | `journey`, unit tests and `world-view` |
| Wreck in orbit | New online. Anyone may meet it, stop its turn, dock with it and take what lies there | Wreck, `orbital-wreck`, `scanner` | `journey`, `panels`, unit tests |
| Lifetimes of loot and wrecks | Yes, by grade. Grade and time left show with the contents in reach, and inside a wreck | `scout-policy`, `loot`, `wrecks` | `panels`, `journey`, unit tests |
| Docking and walking across | New online, between two Scouts and with the other owner's consent | Ships, `flights`, `walking`, `docking` | `journey`, `panels` |
| Docking with a station and walking through it | New online | Station, `flights`, `station`, `walking` | `panels`, `journey`, unit tests |
| Stabilizers | New online, on another Scout in orbit with its owner's consent, and on the wreck there | Station, Wreck, `stabilizing`, `stabilizers` | `panels` |
| Field markers in the ground | Yes | `notebook`, `marker-custody` | `journey`, `panels` |
| Building the utility locker | Yes | `ship-machines`, `machine-crash`, `walking`, `flying` | `journey`, `panels` |
| Marks, notes and visit history | Yes | `notebook`, `fieldwork`, `journal-custody` | `journey`, `panels` |
| Jump Drive | **No.** [Left out of the first release](../../specifications/navigation/jump-drive-and-interstellar-travel.md#not-in-the-first-online-release-approved-2026-12-26) | None | Not offered |
| Sound and music | Client only | [Online sound](../../specifications/experience/audio-and-atmosphere.md#online-sound) | `journey`, unit tests |
| 3D cockpit view | Client only | [Online cockpit view](../../implementation/current-client-status.md#online-cockpit-view) | `journey`, `panels`, unit tests |
| First-use tips and help | Client only | [Online guidance](../../specifications/experience/player-experience.md#online-guidance) | `journey`, unit tests |

The online page hides what the server does not offer. It never runs a local version of it.

## Measured limits

One run on 2026-12-24 with 16 moving players, the most that the zone holds. Core, MongoDB and all 16 clients shared one cloud
machine with 4 cores. This is no production capacity.

| Measure | Result |
| --- | --- |
| Simulation | 60 of 60 ticks per second |
| Snapshots | 28 per second for each player |
| Time to acknowledge a move | 31 ms median, 50 ms for 95% |
| Oldest checkpoint | 5.0 s. Play stops at 30 s |
| Lost database | Players were disconnected within 3 s, without a false confirmation |
| Restart with one ship landing after 86 minutes | Resumes the flight. About 0.2 s of work for each flying ship |

Not run: hosted network and TLS, a real identity provider or CAPTCHA, a database failover, and several days of play.

Another run on 2027-01-01 with the [proposed settings](private-launch-hosting.md#proposed-limits), the compiled Core on a cloud machine with 4 cores that also ran MongoDB and the clients ([#1536](https://github.com/mr-exception/salimon/issues/1536)). Everybody changed direction ten times a second for 20 s.

| Measure | One planet, 16 players | Four planets, 32 players | Bound |
| --- | --- | --- | --- |
| Ticks per second | 60 | 60 | 60 |
| Backlog | 0 ticks | 0 ticks | Stop at `simulation.tickDebt` |
| One processor core | 51% | 78% | 100%. The game runs in one thread |
| Event loop | 42% | 69% | 100% |
| Memory of the process | 183 MB | 260 MB | None agreed |
| Move acknowledged, median and 95% | 10 ms, 11 ms | 10 ms, 21 ms | None agreed |
| Longest checkpoint write | 25 ms | 106 ms | Play stops 30 s after the last checkpoint |
| Saved data in MongoDB | 0.5 MB | 1.0 MB | None agreed |
| Ready after 2.9 days offline, all ships landed | 2.5 s | 2.7 s | 20 s, `simulation.clockGapMs` |

Four planets share one processor core. 32 connections are the most that the proposed settings admit, and more were not measured.
This is a laboratory result and does not qualify a production server. Not measured: that server, its network, and the growth of the database over weeks.

## Cutover

The shipped client opens the online game at every address since [#1219](https://github.com/mr-exception/salimon/issues/1219). Phones and tablets get a [welcome page](../../specifications/experience/player-experience.md#phones-and-tablets-owner-approved-2026-12-29) instead.
Playing needs a sign-in and Core's admission. The build fails if the local game gets into it, and the Docker build fails
without Core's origin. The local game remains a [development and test build](backend-b1-configuration.md#client-build-for-online-play).
Of the features that only the local game had ([#1308](https://github.com/mr-exception/salimon/issues/1308)), all are playable online except the
Jump Drive, which the owner [left out of the first release](../../specifications/navigation/jump-drive-and-interstellar-travel.md#not-in-the-first-online-release-approved-2026-12-26) (2026-12-26).

Before that client is deployed for players:

1. The owner's hosted checks in [#1202](https://github.com/mr-exception/salimon/issues/1202) pass, including a restore from a backup.
2. The client passes its journeys against this contract ([#1218](https://github.com/mr-exception/salimon/issues/1218)), and each **No** above
   is accepted for the first online release or delivered.
3. The deployment sets every value of [`GAMEPLAY_SETTINGS`](../../../core/README.md#live-gameplay) from measurements on its own server.
4. Something restarts Core when `/api/v1/health/ready` keeps reporting `simulation: unavailable`. Core never resumes a stopped
   world by itself. The Core image [does this](private-launch-hosting.md#automatic-restart) under a restart policy.

The [hosting guide](private-launch-hosting.md) gives the owner's steps. Order of the first activation, on a **new test database (proposed)**:

1. Take a [backup and check it](backup-and-restore.md), then run `migrate:accounts` and `migrate:characters`, or let Core [do it at its start](private-launch-hosting.md#database-indexes). Both only add indexes and can run again.
2. Start one Core with `GAMEPLAY_ENABLED=true`. The first start fixes the universe's `epoch` in the database.
3. Check readiness and play one journey with two accounts.
4. Deploy the client from the same revision.

A database with an older world publication also needs [`migrate:starter-world`](../../../core/README.md#live-gameplay). Only a backup undoes that.

## Rollback

| Step | Effect |
| --- | --- |
| Deploy the previous client | Players have the independent browser game again. The online client never reads or changes the browser's local saves, so they continue where they were |
| Set `GAMEPLAY_ENABLED=false` | Online play stops. Accounts, characters and the world stay in the database |
| Deploy the previous Core | Safe only with the same world publication and record formats. Otherwise restore the backup from before the upgrade |

The universe clock keeps running while gameplay is off. To start again after a long pause, raise `simulation.tickDebt` to cover
it at 60 ticks per second. Ships in flight are flown through that time.

## Decisions

Approved: [fresh start without importing local saves, and valid accounts stay](backend-authentication.md#roadmap-and-isolation) (2026-12-21),
[global stop at 30 s without a checkpoint](backend-persistence-recovery.md#1-explicit-decisions-and-invariants) (2026-12-21),
100 m of sight, the [starter Scout balance](../../specifications/navigation/flight-physics-and-power.md#approved-starter-scout-balance-2026-12-23) and
[live rations](../../specifications/spaceships/spaceship-building-and-survival.md#live-rations-approved-2026-12-23) (2026-12-23), and
wreck boarding and docking later in [#1282](https://github.com/mr-exception/salimon/issues/1282) (2026-12-23), and stations and
stabilizers after that in [#1332](https://github.com/mr-exception/salimon/issues/1332) (2026-12-25), and the
wreck in orbit in [#1340](https://github.com/mr-exception/salimon/issues/1340) (2026-12-26).

Open for the owner before the deployment: the new test database proposed above and the production limits, with a [proposal](private-launch-hosting.md#proposed-limits).
