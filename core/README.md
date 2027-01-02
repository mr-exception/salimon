# Salimon Core

Core is the game server of the browser client. It contains deployable authentication and account operations, MongoDB persistence, internal gameplay domains, canonical world readers, an internal authoritative scheduler and fenced physical checkpoint recovery. The compiled entry point uses `createRuntimeApp`; `AUTH_ENABLED=false` (default when absent) keeps auth disabled. Private staging activation requires validated credentials and the [B1 runbook](B1-validation.md). The [opt-in gameplay WebSocket](../docs/architecture/backend/backend-architecture.md#internal-gameplay-websocket) requires explicit B1 and simulation composition. [Live gameplay](#live-gameplay) is off by default. The shipped client needs it; see [delivery status](../docs/STATUS.md#backend). The local `createApp` examples below describe synthetic fixtures, not the production activation path.

## Development

Use Node.js 22 or newer, npm, and Docker Compose v2.

```sh
cd core
docker compose up -d --wait mongo
cp .env.example .env
npm ci
npm run build
npm run start:local
```

- `GET http://127.0.0.1:3000/api/v1/health/live` returns 200 when Core serves HTTP.
- `GET http://127.0.0.1:3000/api/v1/health/ready` returns 200 when a writable
  MongoDB replica-set primary is reachable, or 503 otherwise. Core can start
  while MongoDB is unavailable and recover on a later readiness request.
- Set `OPENAPI_ENABLED=true` locally to expose `/api/v1/docs` and
  `/api/v1/docs-json`. This is restricted to loopback-bound development and
  test processes. Production refuses an attempt to enable it.

For a packaged local run, use `docker compose up -d --build --wait`. Compose
creates a single-node local replica set and publishes both ports on loopback.
Use `CORE_HTTP_PORT` and `CORE_MONGO_PORT` to avoid collisions. For an alternate
MongoDB port, update `MONGODB_URI` in `.env`. The host URI uses a direct connection
because the replica member advertises its Compose DNS name. The packaged Core
container connects through that DNS name. Run `docker compose down` to stop
the stack, or `docker compose down -v` to erase the disposable local database.

## Runtime configuration

The container image defaults to production mode. An independent production
process binds to `0.0.0.0` by default. Supply the public HTTPS API and client
origins, the exact comma-separated CORS origin allowlist, the logical MongoDB
database name, and an authenticated MongoDB URI with TLS verification. Inject
deployment credentials as environment variables. The service exits before
listening on invalid configuration and reports only the invalid variable name
in a JSON event. Startup failures omit runtime error payloads and HTTP request
contents. Avoid embedding credentials in command arguments or version control.

### Gameplay clock

When composing a gameplay region, use `openChronyCheckpointedSimulation` with
its fixed TT origin and owner-configured clock limits. Core's image includes
`chronyc`, and its [entry point](src/hosting.ts) runs a daemon that only measures, from the
servers in `GAMEPLAY_TIME_SERVERS`. Without that entry point, run the time daemon in the deployment and expose its read-only
monitor on `127.0.0.1` in the same network namespace as Core. Supply the
monitoring port, the absolute path to `chronyc`, and the path to a maintained
read-only IERS-format `leap-seconds.list`. Configure the daemon to use the
deployment's trusted upstream time sources.

Set the poll interval, command timeout and maximum Chrony reference age
explicitly. Set the restart policy's maximum sample age, uncertainty and
disagreement in nanoseconds. Allow the sample-age budget to cover a healthy
poll and query. Verify the configured limits with the deployed sources before
admitting gameplay. The owner can inspect tracking with
`chronyc -n -c -h 127.0.0.1 -p 323 tracking`, substituting the configured port.
Verify both activation with a synchronized reference and suspension when
tracking or leap-second evidence becomes unavailable. On recovery use a new
owner activation so the durable timeline and checkpoint are verified again.

### Live gameplay

`GAMEPLAY_ENABLED=true` makes the entry point own the starter region and accept
gameplay connections. It requires `AUTH_ENABLED=true`, a synchronized Chrony
daemon and both migrations (`migrate:accounts` and `migrate:characters`, or `AUTO_MIGRATE_INDEXES=true`). The
default is `false`. Supply:

- `GAMEPLAY_TRANSFER_KEY`: a base64 32-byte secret for Stasis Transfer codes.
  Changing it invalidates outstanding codes and pending operation retries.
- `GAMEPLAY_SETTINGS`: one JSON object with exactly the sections `epoch`,
  `simulation`, `transport`, `visibility`, `chrony` and `clock`, and optionally `startingRegions` and `starterPool`. The accepted fields are listed
  in the [parser](src/online/runtime-config.ts). Every field needs a value, except the
  [admission limits](src/gameplay-network/gateway.ts) `pendingHandshakes` (8), `handshakesPerClient` (2), `attemptsPerClientPerMinute` (20),
  `heartbeatMs` (30000), `heartbeatTimeoutMs` (10000), `operationsPerMinute` (60), `operationBurst` (12) and `forecastsPerMinute` (6) of `transport`, which have these defaults. Settings from before them stay
  valid. An earlier Core refuses settings that name them, so remove them before going back to one. The
  [entry point test](test/online/main.test.cjs) contains a complete fixture, which
  is not a production recommendation. The [proposed private settings](gameplay-settings.example.json) belong to the
  [hosting guide](../docs/architecture/backend/private-launch-hosting.md).

`startingRegions` lists the regions in which new runs can begin, such as `["starter-s000007", "starter-s000006-p01"]`.
Without it only the first planet of the database is open. Core does not start if it names a region that the database does
not have. Leave it out until you [open the other planets](../docs/architecture/backend/private-launch-hosting.md#open-more-planets). An earlier Core refuses settings that name it.

`starterPool` sets how many starts Core keeps ready, with the defaults `{"open": 10, "prepared": 0, "concurrent": 1}`. `open` ones
are in regions that run. `prepared` ones are on new planets that nobody opened yet, and `concurrent` of those planets are prepared
at the same time. Preparing runs in a thread of its own and needs an active universe release with a recipe. `npm run measure:pool`
shows what a running world feels of it. The [pool contract](../docs/specifications/universe/universe-catalog-and-starter-pool.md#pool-of-ready-starts) has the details.
An earlier Core refuses settings that name it.

`epoch` is the universe's TT origin. The first activation pins it to the database.
`simulation.tickDebt` also bounds how much downtime a restart can recover, at 60
ticks per second. A longer outage blocks gameplay until the bound is raised, and
the startup failure is logged as `downtime_exceeds_recovery_bound`.
A restart flies every ship through that downtime in one transaction, which MongoDB ends
after 60 seconds by default. A takeoff or landing took about 0.2 s per ship on a cloud
machine with 4 cores, so a full zone of 16 ships takes several seconds.
`simulation.ioTimeoutMs` bounds each lease write and commit, and the retries of each
simulation transaction. Shutting down after an outage can wait that long.
The whole zone shares one command queue. `simulation.queuedCommands` needs room for a
command from every player at once, or Core answers some of them with `unavailable`.
When the database is lost, Core stops the game at once and stays closed, also after the
database returns. `/api/v1/health/ready` then reports `simulation: unavailable` until
Core is restarted. The image's [entry point](src/hosting.ts) ends the container when only a restart helps, so that its restart
policy brings the world back. `npm start` runs Core without that.
`visibility.distanceM` is how far a player sees other characters and Scouts. The
approved value is 100.

The first planet has 16 landing sites. A Scout keeps its site after its owner
dies, so a database with only this planet supports 16 runs in total.

Three more planets with 16 sites each are approved, and Core can run all four in one process, which gives 64 runs. A
database has only the first one until the next command sets it up for all four, and new runs still begin only on the first one
until `startingRegions` names others. `remove` undoes the command while nobody has begun on a new planet. The hosting guide has
[all steps](../docs/architecture/backend/private-launch-hosting.md#open-more-planets), with the backup that comes first.

```sh
npm run build
npm run migrate:planets -- add
```

`prepared`, `open <region>` and `close <region>` are for planets that Core [prepared itself](../docs/architecture/backend/private-launch-hosting.md#open-a-prepared-planet). `npm run release:universe` gives the catalog the recipe that this needs.

It changes only the name of the universe in the owner's record. Characters, ships, sites, checkpoints and receipts stay as they
are. It makes no change if it fails, if Core still runs or if it has already been done. A database of an older publication
needs `migrate:starter-world` first. Core then runs the planets that its database names, and `simulation.regions` has to
be at least 4.

A database first activated with an earlier publication of the zone needs one move to
the current one. Core refuses to activate gameplay on it until then. Stop Core, make a
[backup and check it](../docs/architecture/backend/backup-and-restore.md), then run:

```sh
npm run build
npm run migrate:starter-world
```

The command keeps every character, Scout and reserved site. It gives Scouts from
before the approved balance the current starter Core at its starting charge, adds unworn
modules and lengthens the life of every pod to the approved 60 days. It makes
no change if it fails, if the database is new or if it has already been moved. An
older Core cannot open a moved database. To go back, restore the backup.

## Checks

```sh
npm run build
npm test
npm run test:api
bash scripts/test-compose.sh
cd ../client && npm run test:browser:gameplay
npm run test:browser:online
```

`test:browser:gameplay` drives two real browsers against the compiled entry point through a
loopback [ingress](test/online/browser-ingress.cjs) that delays and reorders messages, stops Core and moves its clock.
It needs the isolated replica set, OpenSSL, Playwright's Chromium and dependencies
installed in both packages. The page it opens is a test harness, not the game client.
`test:browser:online` needs the same and drives two copies of the built game client at
its [start screen](../docs/architecture/backend/backend-b1-configuration.md#client-build-for-online-play). Its players sign in with a
password. The [test](../client/tests/online-world.spec.ts) compares what each page draws with the snapshots it received,
over a slow line, an outage, a replaced session, a stale catalog and a sign-out.

The API suite requires the isolated replica set. Use `CORE_TEST_MONGODB_URI`
to select a different local port. It exercises the compiled entry point,
including production fail-closed behavior, unavailable and ready database states,
CORS, and restricted OpenAPI. The packaged lifecycle check runs nightly and
can be dispatched for diagnosis. It verifies that liveness survives a database
outage and readiness recovers after the replica set returns.

The [readiness check](test/online/readiness.test.cjs) plays two signed-in players through
the compiled entry point: walking, mining, crafting, a flight to orbit and back, a killed
Core, a reconnect, sleep in the pod and dropped loot. It uses only the public HTTP and
gameplay protocol. It moves Core's clock forward, and Core still simulates every tick
while it runs. The [ships check](test/online/readiness-ships.test.cjs)
takes two players through a meeting in orbit, docking, a visit and a wreck, with Core killed
at each stage and a week of downtime at the end. The
[station check](test/online/readiness-station.test.cjs) makes a stabilizer, turns and stops another Scout with it and
visits the station, also through kills. The [wreck check](test/online/readiness-wreck.test.cjs) stops, boards and empties the
wreck in orbit, with a kill and a repeated request at every step. The [last part](test/online/readiness-limits.test.cjs) covers forged and
revoked access, abusive input, a lost database and a full zone of 16 moving players, and
prints the pace that it measured. `test:api` runs it alone after the other files, so that they do
not slow it down.

The GitHub Actions `build` gate reports the context required by main. For
Core-only changes the Core build, unit and API job runs independently. Client
changes still trigger the existing build, tests and browser smoke. Shared CI
changes validate both. The scheduled Navigation client full suite remains
independent of Core.

## Administration

The routes for the [Backoffice](../docs/architecture/backend/backoffice.md) are off by default. Its contract owns their rules. To try them locally, add the indexes with
`npm run migrate:admin` and set these variables next to the [auth settings](B1-validation.md):

| Variable | Value |
| --- | --- |
| `ADMIN_ENABLED` | `true`. Needs `AUTH_ENABLED=true` |
| `ADMIN_ORIGIN` | The one HTTPS origin of the Backoffice, without a path. It must not be in `CORS_ALLOWED_ORIGINS` |
| `ADMIN_ABUSE_KEY`, `ADMIN_CSRF_KEY`, `ADMIN_MFA_KEY` | Each its own 32 random bytes in base64, such as from `openssl rand -base64 32`. None may repeat another key of Core |
| `ADMIN_COMMANDS_ENABLED` | `true` turns on the [commands](../docs/architecture/backend/backoffice.md#commands-phase-2), which change accounts and staff. Off by default |

Keep `ADMIN_MFA_KEY` together with the backups of the database. With another key no authenticator app and no recovery code works any more, and every member needs a reset.

Staff are managed only in the container. Without a command it prints its usage:

```sh
node dist/admin/staff.js add ada super-admin
```

It prints an enrollment code once, for 30 minutes. The [hosting guide of the Backoffice](../docs/architecture/backend/backoffice-hosting.md) has the steps for a server.

## Account persistence

After starting the local replica set and building Core, apply the initial
account indexes explicitly:

```sh
node --env-file=.env dist/accounts/migrate.js
```

With configuration already supplied in the environment, use
`npm run migrate:accounts`. Run this before using the account repository.
The additive migration can be rerun and never drops indexes. `npm start` performs no
schema changes. The image's [entry point](src/hosting.ts) runs this migration and those of characters, staff and the universe catalog before
anything else if `AUTO_MIGRATE_INDEXES=true`, and [tries again](src/index-preflight.ts) when the database does not answer.
The [hosting guide](../docs/architecture/backend/private-launch-hosting.md#database-indexes) has its rights, limits and the manual way.

Core uses the MongoDB driver 7.10 and Mongoose 9, which brings its own driver 7.9. Both need
Node.js 20.19 or newer and are tested here against MongoDB 8.0 and 9.0. Keep both drivers at
patched versions: `npm ls mongodb mongoose --all` shows them. Mongoose accepts an update
pipeline only with `updatePipeline: true`, which the rate counters set.

`openAccountRepository` exposes the Mongoose models and an explicit replica-set
transaction boundary. Pass the transaction session to each write in a
multi-document operation. Keep callbacks free of external side effects because
MongoDB can retry them. Account insertion writes the permanent username
reservation and account together, and frees what expired unverified accounts still hold of both. Provider identity creation can join that
transaction. The reservation only stores the normalized username and survives
the removal of an account that was verified.

The UTC clock is injectable. Session and token lookups check expiry explicitly.
The lifecycle helper ends account access and gameplay admission of an
unverified account at the verification deadline. The repository foundations are not themselves HTTP handlers and do not create gameplay entities.

## Durable mail

Run the account index migration before starting a worker. It adds the v2
outbox indexes and suppression collection. For local development, use
`MAIL_PROVIDER=mock` (the default outside production) or `MAIL_PROVIDER=mailpit`
with SMTP on loopback port 1025 (`MAILPIT_PORT` overrides the port). Supply two
distinct base64-encoded 32-byte secrets through the process environment:
`MAIL_PAYLOAD_KEY` for AES-GCM and `MAIL_SUPPRESSION_KEY` for recipient
digests. Share these keys among workers of the same deployment. Drain
outstanding jobs before replacing the payload key. Keep the suppression key
stable across payload key changes to preserve suppressions.

Run `npm run mail:worker` as a separate process. Producers may enqueue using
their MongoDB transaction session. They must enqueue the matching action URL
and hashed token for the intended account, purpose and normalized address,
and consume or invalidate older tokens when superseding them. The worker
checks that binding, expiry and suppression immediately before sending.
A send already in flight can complete if the token is then invalidated or a
bounce arrives. The action endpoint must still enforce token validity.

Workers atomically claim leases and retry with backoff up to five claims.
If SES accepted a message before timing out, or the worker stopped before
saving the acknowledgement, the same job may be delivered again. SES messages
carry the outbox ID as a correlation tag. An acknowledgement indicates
provider acceptance. Terminal jobs discard sensitive payloads and recipient
digests. MongoDB TTL is a fallback for expired payloads when workers are
offline.

Production mail commands require `MAIL_PROVIDER=ses`,
`SES_CONFIGURATION_SET`, and an exact `SES_SNS_TOPIC_ARN` matching the
selected `AWS_REGION`. Supported regions are `eu-central-1` (default when
unset) and `us-east-1` (selected by the owner for the next deployment); an
explicit empty or unsupported value is invalid. The SES SDK uses the
configured AWS credential chain and the fixed Salimon sender. Configure
the same region on Core, the worker and the SNS command. An authenticated relay or operator can pipe a single
original SNS JSON envelope to `npm run mail:sns`. The consumer checks that
topic, verifies SNS signature version 2 using the certificate from the
regional AWS HTTPS endpoint, and suppresses permanent bounces and complaints.
Replay is safe because suppression is idempotent. Configure SNS signature
version 2 and confirm the subscription separately during staging. This
command does not start a public HTTP listener or follow confirmation URLs.

For continuous intake, run `npm run mail:sqs` as a separate process. It
long-polls the Standard queue in `SES_SQS_QUEUE_URL`, passes each original
envelope to the same consumer, and deletes a message only after that succeeds.
See [setup, retry and shutdown behavior](B1-validation.md#automatic-bounce-and-complaint-intake-1237).

## Authentication foundations

Apply the existing account index migration before composing these helpers.
The v3 sparse token-slot index allows existing records without a slot. New
issues atomically replace the token for their account and purpose, or their
pre-account flow session. Consumers must supply the intended binding,
including the canonical email where applicable. Pass a MongoDB session to
combine token issue or consumption with a related state change.

New passwords are screened with a padded hash-prefix query and stored as
salted Argon2id hashes (19 MiB, two iterations, parallelism one). A screening
outage rejects new password creation. Provider adapters accept injected
transports for offline tests. Access JWTs use RS256 and a six-hour lifetime.
Supply the current private key and a public verification keyring. Keep retired
verification keys through the lifetime of their last tokens. Future protected
handlers must check account and session revocation after verifying a JWT.

Rate-limit callers supply canonical identifiers or trusted client IPs and may
layer action, account and IP limits. Use the account-scoped login counter for failed attempts. After its threshold,
it reserves the next attempt atomically and returns the remaining delay on
blocked calls. Blocked calls do not extend the delay. Backoff starts at one
second, doubles for each subsequent counted attempt, and ends at the earlier
of 60 seconds or the current window boundary. Other login scopes and actions
use hard caps. Keep decisions internal and use generic public responses. Audit accepts fixed event names and
optional account IDs, with the existing 90-day TTL. CAPTCHA validation
requires Siteverify success, the expected hostname and action, a fresh
timestamp, and an atomic claim. Keep the rate-limit digest key stable across
instances.

These are internal primitives. The deployable runtime composes registration and login only when explicitly enabled and valid. For actual runtime configuration and private staging use [B1 validation](B1-validation.md).

## Manual registration preview

Manual registration is available through the local Core app composition. The synthetic local composition requires
loopback and a non-production mode, with explicit password screening, CAPTCHA,
rate-limit key, outbox, and current policy versions. Run the synthetic HTTP
flow against the local replica set after building Core:

```sh
npm run build
node --test test/registration.test.cjs
```

The local API accepts registration, verification resend, and correction of an
unverified address after password proof. Registration requires the current
terms and privacy versions and queues an initial verification message in the
account transaction. Duplicate submissions, resend and correction use generic
acknowledgements. Verification links use the configured API origin and carry
the token in the fragment. The confirmation page submits it only after the
user activates the button, and only with a live session of the same account. An
unverified account ends on day seven. See [provisional accounts](../docs/architecture/backend/backend-authentication.md#provisional-accounts-owner-approved-1467-2026-12-29).

The v7 index finds expired accounts. Apply the account index migration before
starting this version, because Core refuses to start without the index. Nothing
else is migrated. The first sweeps end every account that is older than seven
days and was never verified, 20 a minute. Count them before the rollout, and
take a backup, because this is final:

```js
db.accounts.countDocuments({ emailVerifiedAt: null, status: { $in: ['active', 'deleted'] }, verificationDeadline: { $lte: new Date() } })
```

Accounts with a verified address are never part of that count. An older Core
runs with the index, but gives expired accounts that are not swept yet account
access again.

Apply the account index migration before using the composition. The v4
reminder index is additive. The mail worker queues reminders on day three and
six for eligible accounts and skips expired reminder windows. Reminder
claiming and mail queueing occur in one transaction. Resend and correction
replace outstanding verification tokens without moving the grace deadline.

## Local account sessions

The optional session composition is loopback-only and rejects production mode.
Run the local API fixture with `npm run build` and
`node --test test/sessions.test.cjs` against the isolated replica set.
The fixture is distinct from the explicitly enabled runtime. Apply the additive v5
index migration before using the session composition.

Login accepts a username or email and a password. The account counter uses
progressive delays and requires a login CAPTCHA on eligible attempts after the
threshold. Successful login clears that account's failure counter. The
identifier and IP windows continue to bound requests. Account and gameplay
eligibility are separate in `GET /api/v1/auth/me`. Session activity and account
status are checked in addition to JWT validity. Suspension is an internal
administrative operation and has no HTTP route.

Successful login and refresh issue host-only, Secure, HttpOnly, SameSite=Strict
cookies. Access JWTs expire after six hours. Refresh expiry advances seven days
on each rotation. Credential-bearing responses use no-store. Every mutation
requires an exact allowed Origin. Login establishes the session and returns a
session-bound CSRF value. Subsequent mutations require it in `X-CSRF-Token`.
`GET /api/v1/auth/csrf` can restore that value using the current refresh cookie
after a reload. Use credentialed requests from the configured origin. TLS and
browser cookie behavior in a deployed environment are staging checks.

Use single-flight refresh, including across tabs sharing a cookie. Supply one
random UUID in `X-Refresh-Request` per flight, reused only for a duplicate of
that flight. The transaction writes the new refresh hash and the old-hash
receipt together. One call sets cookies. A duplicate with the same UUID within
five seconds gets 409 and no cookies. Await the winning response. If the
winning response is lost, sign in again. Reuse of a spent, unexpired
credential outside that duplicate rule revokes its family. Receipts expire
with their original credential. Expired credentials are rejected independently
of TTL cleanup. No plaintext refresh credential is stored.

## Local Google OIDC composition

The local OIDC routes require the loopback session composition and its account
repository. Configure a
callback equal to the configured API public origin plus
`/api/v1/auth/google/callback`. The local preview uses POST for authorization
initiation and returns the provider authorization URL. The provider redirects
to the GET callback. The preview returns a generic outcome without forwarding
the code or provider credentials.

Apply the additive v6 migration before composing OIDC. A hashed, single-use
state binds the authorization code to a short-lived browser cookie. State and
completion tickets also bind to the exact issuer, client ID and callback.
Configurations sharing storage have independent replacement slots. Present a
fresh authorization flow if the configuration changes. Earlier rows lacking
the binding remain unusable and expire under the existing TTL. A
deployment-specific secret derives the nonce and S256 PKCE verifier. Only
short-lived completion data and provider subject bindings are persisted.
Registration requires an explicit username and current policy versions.
Trusted verified claims can mark the email verified. Other claims require
Salimon verification mail. Existing identities resolve by issuer and
subject. A matching email never links accounts or changes a saved address.

Link initiation and completion require the exact Origin, session CSRF and an
authentication less than ten minutes old. A refresh does not renew that
timestamp. Unlink preserves a password or another identity accepted by the enabled
issuer and revokes sessions
issued by the removed identity. To run the synthetic local flow, build Core
and run `node --test test/oidc.test.cjs` against the isolated replica set.
Google configuration and real browser redirects remain staging work.

## Local password lifecycle

Pass the outbox and password screening adapter as the fifth argument to
`createApp` alongside the local session configuration to enable these routes.
For deployable activation, follow the [B1 runbook](B1-validation.md).

Setting a first password requires a live linked-provider session authenticated
less than ten minutes ago. Refreshing the session does not renew that proof.
Password change requires the current password and revokes other sessions.
Both operations require the exact client Origin and a session CSRF token.

Forgot-password applies anonymous IP and identifier limits before returning
the same acceptance response for admitted, limited and overflow requests.
Production queues encrypted, account-independent ingress in MongoDB before
responding. The mail worker resolves the account separately. Eligibility,
account rate limiting, token issuance and encrypted outbox creation settle
with the removal of the request in one transaction. Explicit storage
failures yield generic 503 responses. Only active accounts with a verified
email and an existing password can reset it. Provider-only accounts set their first
password after signing in with the provider. The existing reset mail contains
a 30-minute link whose token is in the URL fragment. A successful reset consumes
the token and revokes every session in the same transaction. It requires signing
in again. Set, change and reset queue a link-free notice for the verified
address in the same database transaction. Provider downtime is handled by the
durable outbox. Queue write failure rolls back the associated mutation.

## Local verified email changes

Pass `{ outbox }` as the sixth `createApp` argument alongside local account
sessions to compose the email-change routes in the local fixture.

Send `{ email }` to `POST /api/v1/auth/request-email-change` from the exact
client origin with session CSRF and authentication less than ten minutes old.
Refresh does not renew that timestamp. The generic response does not report
whether an address belongs to another account. The original address remains
authoritative, including for login and recovery. If delivery fails, submit a
corrected address from a recently authenticated session. The same per-account
limit applies and a new request supersedes the previous link when it commits.

The confirmation link holds an opaque one-hour token in its fragment. Confirm
through its page or send `{ token }` to `POST /api/v1/auth/confirm-email-change`
from the exact API or client origin with the initiating session and its CSRF
token. The unique email index arbitrates concurrent confirmations. A successful
transaction consumes the token, changes and verifies the email, invalidates
old verification and reset tokens, revokes other sessions, and queues a
link-free security notice to the previous address. The original verification
deadline is preserved. No new migration is required. Older email-change token
rows lacking a session binding cannot be used and expire under the existing TTL.

## Local deletion, reactivation and terminal cleanup

The seventh optional `createApp` argument composes account lifecycle with
local sessions, an outbox and a password screening adapter. Actual account maintenance and recovery operations use the [deployable runbook](B1-validation.md#operations-and-staging-handoff-1064).

- `POST /api/v1/auth/delete-account` requires exact client Origin, session CSRF,
  authentication less than ten minutes old, and `{ "confirm": true }`. The
  transaction sets a 28-day UTC deadline, revokes every session and queues a
  deletion notice. Credentials and addresses stay reserved during that window.
- `POST /api/v1/auth/request-reactivation` takes an identifier and returns
  generic acceptance. Password login, valid registration and forgotten-password
  requests can also offer recovery without exposing account state in their
  response. Valid mock OIDC attempts for reserved identities or addresses can
  offer recovery. The predecessor local fixture uses bounded in-memory intake; production uses durable encrypted recovery ingress and the mail worker. Delivery uses the existing encrypted outbox.
- Confirm via `POST /api/v1/auth/reactivate-account` with the one-hour token
  from the email fragment. Recovery keeps the original account ID and grace
  deadline, queues a notice, and requires signing in again. At the deletion
  deadline recovery closes even if purge has not run yet.
- If the address was unverified at deletion, save the recovery proof returned
  once to the deleting session. Recovery then requires both the mail token and
  this proof, plus a new screened password. The previous password and provider
  links are retired on success. All of this ends at the verification deadline of
  that account, which can be earlier than 28 days. Losing the proof leaves no automated recovery
  route for that unverified account.
- Local composition sweeps up to 20 due accounts per minute using the existing
  status/deadline index. Purge removes account-scoped records atomically,
  releases the email and provider identifiers, and retains only the permanent
  username reservation of a verified account. The same timer ends up to 20
  unverified accounts that are past their deadline. Independent short-lived abuse keys and provider
  suppression records follow their existing policies. No new index migration
  is required.

Future gameplay integrations must consume authoritative account transitions.
Deletion will take the character offline, and final purge will remove the
character and release ship ownership under the gameplay contracts. Recovery
must never resurrect a destroyed ship or character run. Core does not perform
any of these gameplay mutations in B1.

## Runtime diagnostics

`core.listening` means Core can serve HTTP. After listening, Core starts one
asynchronous MongoDB probe using the same driver timeouts and diagnostics as
`/api/v1/health/ready`. An overlapping readiness request shares the probe.
Core logs a failure category even when a deployment only calls the liveness
endpoint. An unavailable database leaves liveness at HTTP 200 and readiness
at HTTP 503. Identical readiness failures log at most once per minute until
the category changes or a successful probe logs recovery.

Every record is one line of JSON, written by [`log.ts`](src/log.ts). `info` goes to
stdout, `warn` and `error` go to stderr. A record has `time`, `level` and
`event`, and an `error` whenever another failure caused it. The end of a process
or command also has its `component` (`core`, `hosting` or `mail`), the `phase` in
which it failed and, for commands, the `command`.

Example records:

```json
{"time":"2026-12-28T10:00:00.000Z","level":"error","event":"core.startup_failed","component":"core","phase":"listen","category":"bind_address_in_use","error":{"name":"Error","code":"EADDRINUSE"}}
{"time":"2026-12-28T10:00:00.000Z","level":"error","event":"core.mail_command_failed","component":"mail","command":"worker","phase":"configuration","category":"configuration_invalid","variable":"SES_SNS_TOPIC_ARN","error":{"name":"ConfigError","message":"Invalid Core configuration","at":["src/mail/config.ts:44"]}}
{"time":"2026-12-28T10:00:00.000Z","level":"warn","event":"core.database_readiness_failed","category":"tls_ca_file_missing","error":{"name":"Error","code":"ENOENT"}}
{"time":"2026-12-28T10:00:00.000Z","level":"error","event":"core.request_failed","status":503,"method":"POST","route":"/api/v1/auth/register","requestId":"33b6aa89-c9ff-4484-9092-827d4dc4adb3","category":"dns_lookup_failed","error":{"name":"Error","message":"Password screening unavailable","at":["src/auth/password.ts:51"],"cause":{"name":"TypeError","cause":{"name":"Error","code":"ENOTFOUND"}}}}
```

Read `error` from the outside in: the innermost `cause` is what went wrong
first. `at` lists positions in the TypeScript source, innermost first, and the
library files between them. `category` sums up the whole chain in one word.

For CA file categories, check the mount, file permissions and certificate
contents inside the Core container. For certificate trust or hostname errors,
check the issuer chain and the DNS names in MongoDB's certificate. For DNS,
connection and timeout errors, check connectivity within the deployment
network. Authentication and permission categories indicate MongoDB explicitly
rejected the credentials or operation. `database_not_replica_set` and
`no_writable_primary` indicate evidence about MongoDB topology.
`server_selection_failed` means the driver could not select a usable server
and did not expose a more specific cause. `multiple_failure_signals` means
the driver reported more than one distinct failure category.

Unexpected HTTP server failures include an internally generated log ID and
the registered route template when available. The answer carries the same ID in
`X-Request-Id`. A refusal with a hidden cause, such as a Google sign-in that
fails at Google, is logged as `core.request_refused`. Expected client failures
and readiness responses do not create duplicate request error logs.

Request payloads, credentials, mail addresses, account IDs and connection
details stay out of logs. So does the text of errors that a library or the
system wrote, because it can hold any of these. Only their class, code and
position are logged. Core's own error messages are logged, so write them from
fixed words and item names. Log through `log()` and pass the caught error.
Use `occasionalLog()` for what a client can repeat at will. It counts what it
leaves out in `repeated`.

### Health summary

A running Core logs one `core.health` record each minute, written by [`health-log.ts`](src/health-log.ts). `HEALTH_LOG_SECONDS` changes the interval, from `5` to
`3600` seconds. `0` turns the summary off. The first record comes one interval after `core.listening`. The summary only reads values that Core keeps in memory, and asks MongoDB one
`hello` for each record. It changes neither the readiness answer nor the game, and it has no address of its own.

`level` is `info` while all is well. It is `warn` when `degraded` names a part: `database`, `simulation`, `checkpoint` or `mail`.

| Field | Meaning |
| --- | --- |
| `seconds` | The time that this record covers. All rates are averages over it |
| `uptimeSeconds` | Since the start of the process. A small number that comes back means restarts |
| `degraded`, `missing` | Parts with a fault, and parts that could not be read. Absent when there are none |
| `database` | `ready` or `unavailable`, the same check as the readiness answer |
| `simulation.ready`, `regionCount` | Whether the world runs, and how many regions this Core has. `regions` lists at most the first eight |
| `ready`, `reason` | For one region: whether it runs, and otherwise why not. The words are those of [the table below](#find-the-cause-of-a-failure) |
| `ticksPerSecond` | Measured. The world is meant to run at 60. It is more while Core catches up |
| `lagTicks` | How far the world is behind its clock now. 60 ticks are one second |
| `queuedCommands`, `pendingEffects` | Requests that wait for a tick, and results that wait for the database |
| `checkpointAgeMs`, `checkpointWriteMs` | The age of the last checkpoint, and how long it took to write. The target is a new one every 5 seconds. At 30 seconds the world stops |
| `checkpointFailures`, `newCheckpointFailures` | Failed checkpoints since the start, and since the last record. Only new ones count as `degraded` |
| `blockedAdmissions` | Requests since the start that the world could not take |
| `recoveryMs` | How long Core took to open the region from its last checkpoint. 0 for a new world |
| `mail` | The state of each [mail role inside Core](B1-validation.md#mail-inside-core-1384). Absent when Core runs none |
| `process.rssBytes`, `heapUsedBytes`, `heapTotalBytes`, `externalBytes` | Memory of the Core process alone. `rssBytes` is all that it holds, `heap…` the part for JavaScript, `external…` buffers |
| `process.cpuPercent` | Of one processor core. More than 100 is possible |
| `process.eventLoopPercent` | How busy the one thread is that runs the world and answers requests. Near 100 the world falls behind |
| `container.memoryBytes`, `memoryLimitBytes` | Everything in the container: Core, its clock daemon and cached files. Without a limit the second one is absent, and without a control group both are |

A value that Core cannot measure is absent, never 0. None of these numbers is an approved production limit.

In a test on 2026-12-28 with three characters, Core wrote 49 records each second, about 3,000 times the default. CPU time stayed at 0.52 to 0.56 s per second, against 0.55 to 0.61 s without the
summary, and the world kept 60 ticks per second. So the cost at the default interval is too small to measure. This says nothing about how many players a server can hold.

### Phases and categories

Core starts in the phases `configuration`, `gameplay_setup`, `application_setup` and `listen`. A mail command goes through `command`,
`configuration`, `database_connection` and `database_schema`. Then `sqs` is in `queue`, `sns` in `input` and `notification`, and the worker in
`provider_setup` and its repeated work: `reminders`, `purge`, `password_resets`, `account_recovery` and `delivery`.

| Category | Meaning | Look at |
| --- | --- | --- |
| `configuration_invalid` | `variable` is missing or malformed. Its value is never logged | The environment variables of this application in Coolify |
| `dns_lookup_failed`, `connection_refused`, `connection_reset`, `timeout`, `network_unreachable`, `server_selection_failed` | Nothing usable answered | Host names, networks and firewalls. The phase or event tells whether it was MongoDB or a provider |
| `database_authentication_failed`, `database_permission_denied` | MongoDB rejected the login, or its role lacks a right | User, password, `authSource` and roles of this application's `MONGODB_URI` |
| `tls_…` | The certificate or the CA file | The mounted CA file and the names in the certificate |
| `database_not_replica_set`, `no_writable_primary` | MongoDB answered, but cannot take transactions | The replica set |
| `database_schema_outdated` | The indexes of this version are missing | Set `AUTO_MIGRATE_INDEXES=true` or run the [migrations](../docs/architecture/backend/private-launch-hosting.md#database-indexes) with the operator's account |
| `database_index_conflict`, `duplicate_key` | MongoDB refused an index, because another one is in its place or because two records share a value that must be unique | `collection` and `index` of the same record, and [what to do](../docs/architecture/backend/private-launch-hosting.md#when-it-does-not-start) |
| `aws_credentials_missing`, `aws_credentials_rejected`, `aws_credentials_expired` | No, wrong or old AWS credentials | `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` and `AWS_SESSION_TOKEN` |
| `aws_access_denied` | The identity is known but may not do this | Its IAM policy: SES sending or the SQS queue |
| `aws_resource_missing` | The queue or configuration set does not exist in this region | `SES_SQS_QUEUE_URL`, `SES_CONFIGURATION_SET`, `AWS_REGION` |
| `aws_throttled`, `aws_service_unavailable` | AWS asks to slow down or has a fault | Nothing. Core tries again |
| `mail_sender_unverified`, `mail_sending_disabled`, `mail_rejected` | SES refuses the sender, the account or this mail | The SES console: identity, sandbox and account status |
| `aws_request_refused`, `unexpected_error`, `multiple_failure_signals` | No safe summary | `error.name`, `error.code` and `error.at` of the same record |

In Coolify, open **Logs** of the application and look for the last record with `"level":"error"`. An application that keeps restarting ends with
`core.mail_command_failed`, `core.invalid_configuration`, `core.startup_failed` or `core.crashed` each time.

### Find the cause of a failure

| Symptom | Records | What they tell |
| --- | --- | --- |
| The world stopped | `core.region_failed`, `core.simulation_suspended` | `reason`: `domain` is a fault in a game rule, `storage` a failed write, `debt` ticks that came too late, `clock`, `ownership` or `checkpoint` the named safeguard. `gapMs` is how long the process stood still |
| The game feels slow | `core.health` | `ticksPerSecond` below 60, `lagTicks`, and whether the thread, the database or memory is the cause |
| `simulation: unavailable` | `core.simulation_not_ready` | The state of every region, with its delay and its checkpoints |
| World does not open | `core.checkpoint_rejected`, `core.clock_failed` | Why each retained checkpoint or the clock was refused |
| Progress at risk | `core.checkpoint_failed` | How old the last checkpoint is. The world stops at `staleAfterMs` |
| Old history stays | `core.history_maintenance_failed` | Why the [cleanup](../docs/architecture/backend/backend-persistence-recovery.md#operation-windows-and-history-cleanup-1468) after a checkpoint failed. The next one tries again, and the world goes on |
| A player lost the connection | `core.player_disconnected` | `reason` and, for a fault of Core, what it was doing. The browser console shows the same `connectionId` |
| Everyone loses the connection, or nobody can join | `core.access_check_failed`, `core.access_feed_lost` | Why Core could not [check the access](../docs/architecture/backend/backend-authentication.md#live-access-of-connected-players-1470) of players. `Unauthorized` means that the database user may not open change streams |
| An action does nothing | `core.request_denied`, `core.request_unavailable` | The rule that refused it, or the state of the world that could not take it |
| Sign-in answers 429 or 503 | `core.auth_refused`, `core.auth_overloaded` | `cause`, such as `client_rate` or `requests`. See the [overload limits](B1-validation.md#overload-limits-1465) |
| Nobody can join | `core.gameplay_refused` | `cause`, such as `full`, `origin`, an untrusted proxy, or `client_rate` when one address tries too often |
| Sign-in or registration fails | `core.request_failed`, `core.request_refused`, `core.captcha_refused`, `core.captcha_check_failed` | The failed dependency. `codes` are the error codes of Turnstile |
| The mail application restarts | `core.mail_command_failed` | The `phase` that failed, the `category` and, for the configuration, the `variable` |
| Mail does not arrive | `core.mail_delivery_failed`, `core.mail_dropped`, `core.mail_unreadable` | The outcome for one `mailId`, which is also the `outbox_id` tag in SES |
| The container restarts | `core.index_migration_failed`, `core.crashed`, `core.process_ended`, `core.simulation_restart` | The index that could not be added, the fatal error, the signal that ended Core, or why it was restarted |

## B1 integrated validation

See the [authentication contract, evidence matrix and staging handoff](B1-validation.md).
