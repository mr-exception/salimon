---
title: "Backoffice: staff administration contract"
domain: "architecture/backend"
status: mixed-contract
---

# Backoffice: staff administration contract

This page owns the internal administration site of Salimon and the part of Core that serves it. Each section says what it is:

- **Approved:** decided by the owner in the Backoffice roadmap of 2026-12-30 ([#1501](https://github.com/mr-exception/salimon/issues/1501) to [#1513](https://github.com/mr-exception/salimon/issues/1513)).
- **Technical contract:** how Core and the site meet the approved scope. Defined under #1501.

The [staff policies](#staff-policies-approved) are approved, too. A change to one of them needs the owner again.

[Delivery status](../../STATUS.md#backend) says what is delivered. Everything else on this page is still to be built.

Companions: [B1 accounts](backend-authentication.md), [architecture](backend-architecture.md), [persistence](backend-persistence-recovery.md), [hosting](private-launch-hosting.md) and [hosting of the Backoffice](backoffice-hosting.md).

## Scope (approved)

- A separate application in `backoffice/`, with its own package and lockfile. It uses React 19, TypeScript, Vite, Feature-Sliced Design, Material UI, React Router, TanStack Query and Table,
  React Hook Form with Zod, Recharts, Vitest and Playwright. It shares no code with the game client.
- Core serves it under `/api/v1/admin`, from its one process and its one MongoDB. There is no new backend, no second database and no browser access to the database.
- The intended address is `https://backoffice.salimon.net`. Creating it is work for the owner.
- The roles are **Viewer**, **Operator** and **Super Admin**. MFA is mandatory for each. Nobody can register as staff in public.

| Phase | Contains | Issues |
| --- | --- | --- |
| 1, read-only | Staff sign-in, accounts, sessions, characters, ships, inventories, pods, the world catalog, system health, mail and the dashboard | [#1502](https://github.com/mr-exception/salimon/issues/1502) to [#1511](https://github.com/mr-exception/salimon/issues/1511), [#1513](https://github.com/mr-exception/salimon/issues/1513) |
| 2, explicit commands | The audit log screen, then suspension, reactivation, session revocation and staff roles, each behind its own approval | [#1512](https://github.com/mr-exception/salimon/issues/1512) |

Never part of either phase: editing raw documents, a generic query or write route, item grants, teleporting, changes to pods or inventories, and deleting game records.

## Isolation from players (technical contract)

Staff are not players. No staff record refers to an account, and no field of an account makes anybody staff.

| | Player | Staff |
| --- | --- | --- |
| Identity | `accounts`, `auth_identities` | `admin_staff` |
| Session | `sessions`, a signed access token and a refresh token | `admin_sessions`, one random opaque token, stored only as a hash |
| Cookies | `__Host-salimon-access`, `__Host-salimon-refresh` | `__Host-salimon-admin` |
| Origin | `CORS_ALLOWED_ORIGINS` | Exactly the one configured Backoffice origin |
| Serves | `/api/v1/auth`, the gameplay WebSocket | `/api/v1/admin` |

- An admin route ignores the player cookies, and every other route ignores the admin cookie. Both cookies are host-only, so a browser with both sessions sends both to Core.
- The Backoffice origin must not be in `CORS_ALLOWED_ORIGINS`, and Core refuses to start when it is. That list also admits gameplay connections. The player origins get no CORS answer from an admin route.
- Admin cookies are `HttpOnly`, `Secure` and `SameSite=Strict`, with `Path=/`. The Backoffice and Core must therefore be on one site, as `salimon.net` is.
- The browser keeps no token: not in storage, in an address or in the built files.

### Off by default

`ADMIN_ENABLED` is `false` without a value. Then Core has no admin routes, and they answer 404. With `true` Core needs `AUTH_ENABLED=true`, the exact HTTPS origin, separate admin keys and the admin indexes. It refuses to
start when one is missing or when a key repeats another one. The [settings](../../../core/README.md#administration) are in Core's guide. Enabling administration never enables commands: phase 2 has a second switch, `ADMIN_COMMANDS_ENABLED`, also `false` by default.

## Requests (technical contract)

These rules hold for every route below `/api/v1/admin`:

1. HTTPS through the trusted proxy, as for [player sign-in](backend-authentication.md#credentials-and-sessions).
2. A present `Origin` must be the Backoffice origin. Every request that is not a `GET` needs it.
3. A live staff session that has completed MFA. Only the sign-in and MFA steps work without one.
4. Every request that is not a `GET` carries the CSRF token of its session in `X-CSRF-Token`. Only `auth/login` and `auth/enroll` have none, because they begin a session. Each answers with the token of the next step.
5. The route names its permission. **A route without one is refused**, and a test walks through all routes to prove it.
6. Core reads the staff record at each request. A disabled member, a changed role or a revoked session therefore counts at the next request.
7. Input is an explicit DTO. Unknown fields and parameters are refused.
8. Output is an explicit list of fields. A stored document is never returned, so a new field in the database stays invisible until somebody adds it here.
9. Every answer has `Cache-Control: no-store` and its request ID in `X-Request-Id`.
10. A `GET` that the page sends by itself, such as a repeated refresh, carries `X-Background: 1`. It does not make the session last longer. The site checks the session in this way each minute.

| Status | Meaning |
| --- | --- |
| 400 | Invalid parameter, filter, sort or cursor |
| 401 | No live staff session. The site shows the sign-in |
| 403 | Signed in, but not allowed. Also a wrong origin or CSRF token. The site keeps the session |
| 404 | No such record, or administration is off |
| 429 | Too many requests, with `Retry-After` |
| 503 | A source that the request needs does not answer, with `Retry-After` |

An error body has the status and a fixed message. It never has a database message, a query or a value from a record.

### Lists

- `limit` is 25 by default and 100 at most. `cursor` is an opaque value from the previous answer. It belongs to its filters and sort, and any other use gets 400.
- The answer is `{ items, nextCursor }`. The sort always ends with the record's ID, so equal values keep a stable order. There is no page number and no exact total for a large collection.
- Each list has a fixed set of filters and sorts, and an index supports each combination that it offers. Search is an exact or a prefix match on a normalized field, never a free expression.
- Each query has a time limit of two seconds on the database. Related records of a page come in one query for each kind, not one for each row.
- Requests are limited for each staff session, and the number of admin queries that run at once is limited for the whole of Core. The game's own work comes first.

### Freshness

A value that can be old says where it comes from and when it was read.

| `source` | Meaning |
| --- | --- |
| `live` | The memory of the region owner now. Only while the simulation is ready |
| `durable` | The current committed record |
| `checkpoint` | The last stored physical state. Always shown with its time |
| `catalog` | The verified publication that Core loaded |

Such a value is one of `{ state: 'known', value, source, observedAt }`, `{ state: 'unknown' }`, when Core has no evidence of it, and `{ state: 'unavailable' }`, when its source does not answer now.

What is missing is `unknown` or `unavailable`, never zero, empty or an old value without its time. Admin code reads a copy that the region owner offers. It never holds the tick, takes the owner's lease or decodes a checkpoint itself.

### When something is down

| Situation | Core | Site |
| --- | --- | --- |
| MongoDB | No session can be checked, so every admin route answers 503 | Says that Core cannot answer and offers another attempt. It shows no earlier data as current |
| Simulation or game off | Accounts, durable records, the catalog, mail and health still work. Live values are `unavailable` | Shows the rest and marks these values |
| Mail worker elsewhere or unknown | The queue is still readable. The worker is `unknown` | Shows `unknown`, not healthy |
| Core itself | No answer | Its own message, without a sign-out |

The Backoffice never takes the game down: readiness of Core does not depend on it.

## Read routes (technical contract)

All are `GET` below `/api/v1/admin`, except the search by a mail address. Today's owners are real collections and modules in Core. This table grants no access to any other collection.

| Route | Permission | Owner today | Never returned |
| --- | --- | --- | --- |
| `accounts`, `accounts/:id` | `accounts.read` | `accounts`, provider type from `auth_identities` | Password hash, deletion proof, raw provider subject. The address only as described in [P5](#staff-policies-approved) |
| `accounts/:id/address`, `POST accounts/find-by-address` | `accounts.read-address` | `accounts` | Anything but the one address or ID |
| `accounts/:id/characters` | `characters.read` | `characters`, cause from `character_terminal_outcomes` | Operation receipts |
| `accounts/:id/sessions` | `sessions.read` | `sessions`: created, last refresh, expiry, revoked | Refresh hash, family ID |
| `characters`, `characters/:id` | `characters.read` | `characters`, `character_terminal_outcomes`, `spawn_bindings`, whether `presence_records` says `online`, live world | Raw state |
| `ships`, `ships/:id` | `ships.read` | `character_ship_ownership`, `ship_custody`, `ship_terminal_outcomes`, `wreck_custody`, pod IDs from `stasis_pods`, live world | Checkpoint contents, crafting grants |
| `inventories`, `inventories/:id` | `inventories.read` | Carried items in `characters`, storage in `ship_custody` by [R1](../../specifications/inventory/unified-item-inventory.md) | Raw containers |
| `stasis-pods`, `stasis-pods/:id` | `pods.read` | `stasis_pods`, `spawn_bindings` by [D1](../../specifications/characters/character-lifecycle-d1.md) | `transfer_invitations`, `transfer_guess_limits`, any code or verifier |
| `world-publications`, `celestial-bodies`, `celestial-bodies/:id` | `world.read` | The [verified catalog](../../../core/src/world/catalog.ts) in Core's image. There is no collection of it | Bodies that are not published |
| `system/health` | `system.read` | Readiness, simulation metrics and [embedded mail states](../../../core/src/mail/embedded.ts) | Hosts, connection strings, configuration |
| `mail`, `mail/summary` | `mail.read` | `mail_outbox`: kind, status, attempts, times and Core's own outcome words | Payload, recipient or its digest, provider message ID, `mail_suppression` |
| `dashboard` | `dashboard.read`, and the permission of each figure | Bounded counts of the owners above | Personal data |
| `audit-logs` (phase 2) | `audit.read` | `admin_audit` | Secrets, request bodies |

**Collections of the administration**: `admin_staff`, `admin_sessions`, which also holds the short-lived steps of a sign-in and an enrollment, `admin_audit` and the short-lived `admin_limits`. Their indexes are added like those of [accounts](private-launch-hosting.md#database-indexes): additive,
repeatable, and never by dropping or changing one. An older Core ignores them, so going back needs no migration. Lists of existing collections need further indexes there. Each arrives with the route that uses it and with a query plan as evidence, and `migrate:admin` adds them all.

**Not available now:** a galaxy beyond the published starter system, a history of retention, deaths or resource use, and a count of players across several Cores. Do not show a number for them.

### Accounts and their sessions

- `accounts` takes `status` (`active`, `suspended`, `deleted`, or `unverified` for every address that was never verified) and `search`, the start of a username with 3 to 24 letters. A search is sorted by `username` and by nothing else. Otherwise the sort is
  `-createdAt` or `createdAt`.
- `find-by-address` is a `POST`, because an address of a page or a request ends up in histories and logs. It takes `address` and answers with the `id` or `null`.
- An unverified account past its deadline and a deleted one past its own are still listed until Core removes them. After that there is no record: 404. A name that stays reserved is not an account.
- A run stores no time of its birth or death, so the characters of an account have none. The living one comes first.
- The routes only read. The [reader](../../../core/src/admin/read.ts) asks the database for named fields, and its [indexes](../../../core/src/admin/indexes.ts) come with `migrate:admin`, so a Core without administration does not need them.

### Characters and ships

- Both lists take `id`, the start of an ID with at least 3 characters, and are sorted by `id`. `characters` takes `status` as `alive` or `dead`. `ships` takes `active` or `lost`, by the collection that proves it. Without it the list has every ship that a character ever got, also
  one that is `missing`: it has an owner on record, but neither a present state nor an end.
- The region owner offers its last published state through [`observe`](../../../core/src/online/observation.ts), which only answers questions about one character or ship. It is `null` while the simulation is off or not ready.
- Presence, and the motion and door of a ship, only exist in the live world. A stored `presence_records` entry says `online` after a crash too, so it is never shown as presence. `disconnected` is somebody who lost the connection and is still in the world.
- The place and condition of a character are `live` while it is in the world. The record has those of its last exit, so they are `durable` only if nobody can be in the world: the live world says so, or the record does not say `online`. Otherwise they are `unavailable`.
- A dead character keeps its last place. Its condition is `unknown`, because the record does not say what it was at the end.
- Without a live world, the place, motion and door of a ship are `unavailable`, although a checkpoint has them. Its systems are `live`, or `durable` from the last commit. A stored record that Core itself would refuse is `unknown`.
- A place is in meters from the origin of its frame, the centre of a planet or the origin of a craft, with the same digits that Core has. The site does not round it.

### Inventories and Stasis Pods

- An inventory has the ID of its holder behind the kind of holder: `character:<run ID>` or `ship:<ship ID>`. A character carries one container. A ship has its cargo, and its utility locker if there is one. `inventories` takes `owner` (`character`, the default, or `ship`) and `id`, the start of the ID of the holder.
- The list has only living characters. The dead keep only what was not lost with them, and their inventory opens from the character. A lost ship has no custody and so no inventory. Its loot and wreck parts are not inventories here.
- Items without an identity have a count. Each piece of gear has its own ID, condition (1000 is new) and place. Mass is in whole grams and comes from the same rules as in the game. What is worn or installed in worn gear takes no capacity.
- Core moves items only in transactions on these records, so they are `durable` and current also while the game runs. A container that Core itself would refuse is `unknown` as a whole.
- `stasis-pods` takes `status` (`functional`, `disabled`, `destroyed`) and `id`. The status is the one of the pod module. Whether it has power and is ready is in its condition.
- Assigned to a pod is the character that would wake up there, by the active `spawn_bindings` record. Inside is somebody who sleeps there offline or stands in it now, which only the live world knows. Without it, this is `unavailable`.
- The condition of a pod is `live` while its ship is, because the owner of a live ship runs the pod. Otherwise it is `durable`. A destroyed pod has neither condition nor occupant.
- An invitation to transfer a pod is never read, also not whether there is one.

### Celestial bodies and publications

- `celestial-bodies` takes `type` (`star`, `planet`, `station`), `parent`, the whole ID of the body that it moves around, and `id`, the start of an ID. `world-publications` takes `status` (`current`, `superseded`). Both are sorted by `id`.
- The values come from the [documents in Core's image](../../../core/src/world/catalog.ts), each checked against its pinned digest when somebody first asks. If that fails the answer is 503, and the next request tries again. Superseded documents are listed by their digest only.
- Each value has its unit in its name and all digits of the document. `null` means that the document has no such value. The period and distance of the station follow from its published height and the mass of the planet, by the rule that moves it in the game.
- An orbit starts at `phaseRadians` from the first axis towards the second at the reference epoch, around the centre of the parent, in the axes of the publication.
- A list asks for one parent, type or start of an ID, comes in pages and gives no total, so a larger catalog can keep these routes. It will have to filter by its own index, not in memory like today's three bodies.

### System health and mail

- `system/health` gives each part one of `healthy`, `degraded`, `unavailable`, `unknown` or `off`. `off` is a part that this Core does not have, and `unknown` is one that it cannot see. The answer comes from the sources of the [health summary](../../../core/README.md#health-summary), read at that moment.
- A region is `degraded` when it is more than 60 ticks behind or its last save is older than 15 seconds. Core normally saves every 5 seconds. These two limits only color the page. The game keeps its own.
- Core only knows the mail roles inside its own process. One that runs elsewhere is `unknown`, and the queue then shows best whether mail goes out.
- `mail` takes `status` (`pending`, `sent`, `failed`) and is sorted by `-createdAt` or `createdAt`. An outcome is one of Core's own words. Anything else is `other`, so no text of a provider gets out.
- `mail/summary` counts each status, but never more than 10,000. `more` names those that have more. A pending mail whose link expires is deleted and so in no list.
- The pages read again by themselves every 30 seconds and every minute, only while they are visible. Such a read has `X-Background: 1` and does not make the session last longer.

### Dashboard

- `dashboard` takes `days` (7, 30 or 90, by default 30) for the new accounts of each day. The days are whole days in UTC, and the last one is today so far. Accounts that Core has removed are not in it, because nothing of them is left, so an old day can lose some.
- Each figure needs its own permission and fails on its own. A figure without the permission is `null`. One whose source fails is `unavailable`, and the others stay.
- Players in the game are the connected characters of the live world. Sessions are not players, so without a world the figure is `unavailable` and never 0.
- `unverified` counts every address that was never verified, whatever the status, like the list behind it. So the four numbers of the accounts do not add up to a total.
- A count stops at 100,000 and then has `more`. If there were more new accounts than that, the days are `unavailable`, because a part of them would look like a drop. All members share one answer of the database for ten seconds, with its own time.
- There is no history of players, deaths or resources, so there is no chart of them.

### The staff session

| Route | Takes | Answers |
| --- | --- | --- |
| `POST auth/login` | `name`, `password` | `csrf`. The cookie is good only for the second step, for five minutes |
| `POST auth/mfa` | `code` or `recoveryCode` | `csrf` and a new cookie for the full session |
| `POST auth/enroll` | The enrollment `code` and a new `password` | `csrf`, `name`, and the TOTP `secret` and `uri`. The member stays as it is until the next step |
| `POST auth/enroll/confirm` | The first `code` of the app | `csrf`, a new cookie for the full session and the ten `recoveryCodes`, shown only here |
| `GET auth/me` | | `name`, `role`, `permissions`, `recoveryCodesLeft`, `endsAt` and `csrf` |
| `POST auth/logout` | | 204 |

A wrong proof gets 401 without saying which part was wrong. Only an unacceptable new password gets 400 with its reason. The site uses the permissions only to choose what to show. Core decides. The code is in [`core/src/admin`](../../../core/src/admin/access.ts).

## Audit (technical contract)

An audit event has an ID, a time, the staff member, the action, the kind and ID of the target, the outcome (`succeeded`, `denied` or `failed`) and the request ID. Phase 2 adds the reason that was entered. It never has a password, code, token, address, search text or
the content of what was read.

- Recorded: each end of a sign-in attempt, MFA, enrollment, recovery, sign-out and revocation, every refusal for a missing permission, and each [sensitive read](#staff-policies-approved).
- A sensitive read is recorded **before** its answer. Without the record there is no answer.
- A command of phase 2 and its event are one transaction.
- Nothing in the Backoffice changes or deletes an event. Only their retention removes them.

## Commands (approved boundary, phase 2)

Commands stay off until they are built and the owner turns them on. Their rules are in [P8](#staff-policies-approved). Each is one route with one meaning that calls the owning B1 operation, such as [`suspendAccount`](../../../core/src/sessions/service.ts), and so announces the change to
[live access](backend-authentication.md#live-access-of-connected-players-1470) before it writes. Each needs its own permission, a confirmation, a reason and an operation ID that makes a repeated request return the first outcome. Core has no reactivation today.

## Staff policies (approved)

The owner approved all of these on 2026-12-30. P1 to P7 and the roles are built in Core ([#1503](https://github.com/mr-exception/salimon/issues/1503), [#1506](https://github.com/mr-exception/salimon/issues/1506)). P8 belongs to phase 2 ([#1512](https://github.com/mr-exception/salimon/issues/1512)).

| | Question | Rule |
| --- | --- | --- |
| P1 | How does the first Super Admin come into being, and how do others? | Only by a command in the Core container: `node dist/admin/staff.js add <name> <role>`. It prints a one-time enrollment code that is valid for 30 minutes. The person then chooses a password and sets up MFA. No route creates staff in phase 1. The same command has `role`, `disable`, `enable` and `list` |
| P2 | Which second factor? | An authenticator app (TOTP, six digits, 30 seconds), each code usable once, and ten single-use recovery codes. The secret is encrypted with its own key. Passkeys can follow later |
| P3 | What if somebody loses the password or the factor? | A recovery code replaces the factor for one sign-in. For everything else a person with access to the container runs `staff.js reset <name>`, which ends all sessions and prints a new enrollment code. No recovery by mail |
| P4 | How long does a session last? | It ends after 30 minutes without a request and after 8 hours in any case. There is no refresh token and no "remember me". Disabling a member, a new role, a reset and a new password end all of the member's sessions |
| P5 | Who sees mail addresses? | Lists show a masked address, such as `a***@example.com`, to everybody. Operators and Super Admins can reveal one full address at a time, and each time is audited. A search needs the whole address and is also only for them |
| P6 | Which reads are sensitive, and how long are audit events kept? | Opening an account, its sessions, or a full address, and a search by address. Events stay for 365 days. Client addresses are not stored, only a keyed digest for the limits, for at most a day |
| P7 | Passwords and limits for staff | The [player rules](backend-authentication.md#credentials-and-sessions) for passwords. Five wrong passwords or codes in 15 minutes for one member, then a growing delay of up to a minute, and 20 attempts in 15 minutes for one client address. Each attempt counts, and a completed sign-in clears the count of the member. Never a permanent lock |
| P8 | The rules of commands | Operators may suspend, reactivate and revoke sessions. Only Super Admins manage staff. Each command needs a second-factor code that is at most 10 minutes old. Nobody can change their own role, and the last active Super Admin cannot be disabled or demoted |

Permissions of the roles, part of the same approval. A permission of phase 2 exists in Core only once its command does:

| Permission | Viewer | Operator | Super Admin |
| --- | --- | --- | --- |
| `accounts.read`, `sessions.read`, `characters.read`, `ships.read`, `inventories.read`, `pods.read`, `world.read`, `system.read`, `mail.read`, `dashboard.read` | yes | yes | yes |
| `accounts.read-address` | no | yes | yes |
| `audit.read` | no | no | yes |
| `accounts.suspend`, `accounts.reactivate`, `sessions.revoke` (phase 2) | no | yes | yes |
| `staff.manage` (phase 2) | no | no | yes |

## Deployment boundary (technical contract)

- The site is static files in its own image and its own Coolify application. Its only build setting is the public address of Core. It holds no secret.
- Order: Core with its indexes first, then the admin settings, then the first Super Admin, then the site. To go back, set `ADMIN_ENABLED=false`. This removes every admin route and leaves the game untouched.
- An extra gate in front of the site, such as Cloudflare Access, is optional and the owner's choice. It never replaces Core's own checks.
- DNS, TLS, Coolify, the secrets and the first Super Admin on the live server are the owner's steps. No issue of the roadmap performs them. The [hosting guide](backoffice-hosting.md) has the steps.
