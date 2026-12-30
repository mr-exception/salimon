# B1 authentication contract and validation

The compiled Core entry point exposes liveness and readiness by default.
With explicit B1 runtime configuration it can also mount the existing auth
routes. Runtime auth disables Swagger, and the HTTP process does not perform
account cleanup or apply account indexes. The client continues to build, serve and play independently of Core.
See the [approved B1 design](../docs/architecture/backend/backend-authentication.md) and the
[provider handover](../docs/architecture/backend/backend-b1-configuration.md) for rollout requirements.

## HTTP contract

All paths below are under `/api/v1/auth`. Authenticated mutations require a
live session, the exact trusted Origin and session CSRF. Enable neither
credentialed wildcard CORS nor a permissive proxy trust rule. Health is under
`/api/v1/health`. Cookie-free link confirmation uses a hashed, single-use token
with an explicit UTC deadline. Raw link tokens stay in URL fragments. Core's
standalone link pages remove those fragments and use no third-party assets.

| Flow | Entry points and effects |
| --- | --- |
| Manual registration | POST `register`, `resend-verification`, `correct-unverified-email`, and GET/POST `verify-email`. Registration requires Turnstile. The original seven-day deadline stays fixed. Verification links last 24 hours and need a live session of the same account with CSRF token. An unverified account ends at the deadline, and its name and address are free again. |
| Address held by an unverified account | GET/POST `reclaim-email`. A registration with such an address mails it a one-hour link. The explicit confirmation (`{ token, confirm: true }`) ends the unverified account and frees the address. It gives no access to that account. See the [contract](../docs/architecture/backend/backend-authentication.md#provisional-accounts-owner-approved-1467-2026-12-29). |
| Password and sessions | POST `login`, `refresh`, `logout`, `logout-all`, GET `csrf`, `me`, `sessions`, DELETE `sessions/:id`. Access JWTs last six hours and refresh secrets roll for seven days. Cookies are Secure, HttpOnly, SameSite=Strict and host-only. Refresh uses CSRF and `X-Refresh-Request`. A duplicate request ID during the grace period returns a conflict without issuing divergent cookies. A distinct replay revokes the affected family. |
| Federated access | POST `google`, GET `google/callback`, GET `google/pending`, POST `complete-registration`, POST `google/link`, POST `google/link/complete`, DELETE `google/link`. Signed OIDC claims, state, nonce and PKCE are checked. Explicit linking requires a verified account and recent authentication, and unlink preserves a usable login method. Matching email alone never links accounts. |
| Password lifecycle | POST `set-password`, `change-password`, `forgot-password`, GET/POST `reset-password`. Set-first requires recent linked-provider authentication. Change preserves the current session and revokes others. Reset requires the current verified address and an existing password, consumes a 30-minute link and revokes all sessions. Anonymous requests give generic acceptance. |
| Email change | POST `request-email-change`, GET/POST `confirm-email-change`. Request requires recent authentication. Confirmation requires the initiating session and a one-hour link. The original address stays authoritative until the unique-address transaction commits. Other sessions are revoked and a notice goes to the prior address. |
| Deletion and recovery | POST `delete-account`, POST `request-reactivation`, GET/POST `reactivate-account`. Explicit deletion with recent authentication revokes all sessions. Recovery requires a one-hour token and must complete before the exact 28-day deadline. For an unverified address, the separate deletion-time proof and a new screened password are required, and the deadline is the one for verification. Recovery issues no session. Purge releases email/provider identifiers and preserves the username reservation of verified accounts. |

Treat generic rejection and acceptance responses as status only. An acceptance
does not establish identity, delivery, or account state. Recent authentication
uses login time and does not renew on refresh. For gameplay, use the
`accountAccess` and `gameplayAccess` decisions separately and reevaluate after
verification expiry, revocation, suspension or deletion. Socket disconnect,
character/ship ownership transitions and recovery semantics belong to later
gameplay modules. Account registration creates no gameplay entities.

### Same-tab Google return (#1400)

POST `google` accepts an optional `returnTo`, which names the client screen that
started the sign-in. Any other value gets a 400. A request without it keeps the
JSON callback, and so does explicit linking.

| `returnTo` | Return path |
| --- | --- |
| `game` | `/auth/google/return` |
| `account-preview` | `/account-preview/google/return` |

- The state carries the choice, and Core stores the Origin of the request next to
  it. The callback answers with a 303 to that origin, or to `CLIENT_PUBLIC_URL`
  if the origin is unknown or no longer in `CORS_ALLOWED_ORIGINS`. A request can
  supply no address. The callback URL registered at Google is unchanged.
- The return address holds one hint, `?google=` with `signed-in`, `registration`,
  `canceled` or `failed`. It proves nothing. Invalid, expired and replayed states,
  provider errors and accounts that cannot sign in all give `failed`. Core logs an
  internal failure as `core.google_return_failed` without the request values.
- `signed-in` comes with the normal session cookies. `registration` comes with
  the 15-minute ticket in its HttpOnly cookie. Starting again in the same browser
  drops an unfinished ticket.
- GET `google/pending` answers `{ "pending": true }` while this browser can still
  complete a registration. It needs the ticket and the browser cookie, uses
  nothing up and tells nothing about the identity.

Core goes first in a rollout: an older client never sends `returnTo`. A Core from
before this change ignores `returnTo` and answers with JSON, so a newer client
needs this Core.

`npm run test:auth:local` covers this with a synthetic provider and a disposable
replica set, in `test/oidc-return.test.cjs`.

### Session after Google registration (#1401)

A successful POST `complete-registration` also sets the normal session cookies
and clears the ticket. The answer stays `{ "outcome": "registered" }`, so an older
client keeps working and only learns of the session at its next `me`. Account,
identity and session come from one transaction. If any of them fails, none
exists and the same ticket works again until it expires.

Core refuses a taken username, a taken email address, wrong policy versions and a
used or expired ticket with the same 400. GET `google/pending` tells whether
another try can work. If the answer to a successful request gets lost, continuing
with Google signs in to the new account.

### Browser OAuth UX redesign

The [approved same-tab browser continuation](../docs/architecture/backend/backend-authentication.md#browser-sign-in-and-google-continuation-owner-approved-target-2026-12-28) also defines the [client screens](../docs/architecture/backend/client-migration-contract.md#sign-in-screens-1402). They are delivered (#1402) and run against compiled Core and a synthetic provider in `npm run test:browser:accounts` of the client. Nobody has tried them with the real Google yet; that is part of the [owner qualification](#owner-staging-qualification-1202).

| Behavior | Checked by |
| --- | --- |
| Return, status, forged and expired states, origins, JSON mode, logs | `core/test/oidc-return.test.cjs` |
| Registration with a session, conflicts, concurrency, failure and retry | `core/test/oidc-return.test.cjs` |
| Linking, unlinking, deletion, provider binding | `core/test/oidc.test.cjs` |
| Built game and preview: known and new player, cancel, reload, back, double submission, matching address, unavailable account, outage, expiry, foreign browser, automatic check, password registration, reset request, linking, private data in addresses, storage and logs | `npm run test:browser:accounts` |
| Sign-in before the world, one session across tabs and addresses | `npm run test:browser:online` |
| The real Google, Turnstile and mail | Owner, below |

### Trying the sign-in with the real Google (owner)

Do this at the private deployment, as part of [#1202](https://github.com/mr-exception/salimon/issues/1202)
and [#1220](https://github.com/mr-exception/salimon/issues/1220). Deploy Core first, then the client. The callback
address registered at Google stays the same. Record the two revisions, the time and each result, and no credentials.

1. Open the client in a private window. Check that the first screen has the sign-in form and one Google button.
2. Continue with a Google account that Salimon does not know. The same tab must return to **Finish your account**.
   Reload once; the form must stay.
3. Read both policy links, choose a username and accept. The account must open without another visit to Google.
4. Sign out and continue with the same Google account. The account must open directly.
5. Start again and cancel at Google. The sign-in form must say that it was canceled.
6. Continue with a Google account whose address belongs to an existing password account. No account may open. Sign in
   with the password instead and link Google under **Manage account**, then sign out and continue with Google.
7. Press **Enter the world** and check that the game starts.
8. Look at the address bar after each return. It may show no code, token, name or email address.

## Internal runtime activation

Leave `AUTH_ENABLED` unset or set it to `false` for health-only startup. Setting
it to `true` requires HTTPS origins, `OPENAPI_ENABLED=false`, `MAIL_PROVIDER=ses`,
`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`,
`TURNSTILE_SECRET_KEY`, `TERMS_VERSION` and `PRIVACY_POLICY_VERSION`.
The callback must match the configured API origin and
`/api/v1/auth/google/callback`. The Turnstile hostname comes from the exact
client origin. The HTTP process queues mail in the durable outbox. The
separate worker owns SES delivery. Set `AWS_REGION=us-east-1` for the owner's
selected deployment; omission retains `eu-central-1`. The SES configuration
set, sender identity, exact SNS topic and certificate host must match this
region; any unsupported region or mismatched topic is rejected by the mail
commands.

Configure `AUTH_JWT_KEY_ID` and `AUTH_JWT_PRIVATE_KEY` with the active signer.
`AUTH_JWT_PUBLIC_KEYS` is a JSON list of `[key ID, public PEM]` pairs so old
verification keys can coexist with the active key. The active signer must
match its verification key. `AUTH_ABUSE_KEY`, `AUTH_CSRF_KEY`,
`AUTH_OIDC_FLOW_KEY`, `MAIL_PAYLOAD_KEY` and `MAIL_SUPPRESSION_KEY` are distinct
32-byte values encoded in standard Base64.

`AUTH_TRUSTED_PROXY_IPS` takes a comma-separated list of literal addresses for
the immediate ingress. It is required when listening on all interfaces. The
ingress must replace client forwarding headers, and direct access to Core must
be restricted by the deployment. Core will accept forwarded IPs only from a
listed immediate peer and rejects insecure auth requests. Authentication startup checks the writable replica and
required account index definitions without applying changes. Only the image's
entry point adds missing indexes before that, and only with
[`AUTO_MIGRATE_INDEXES=true`](../docs/architecture/backend/private-launch-hosting.md#database-indexes).

### Overload limits (#1465)

Core admits an authentication request before it reads the body or asks the database, and runs only a few costly operations at once.
Every limit is optional, and an unset or empty variable means the default. The defaults are a starting point, not a measured capacity.

| Variable | Default | What it bounds |
| --- | --- | --- |
| `AUTH_REQUESTS_PER_CLIENT_PER_MINUTE` | 120 | Requests to `/api/v1/auth` from one client |
| `AUTH_CONCURRENT_REQUESTS` | 24 | Such requests in progress, of all clients |
| `AUTH_CONCURRENT_REQUESTS_PER_CLIENT` | 4 | The same for one client. Not above the total |
| `AUTH_PASSWORD_OPERATIONS` | 2 | Argon2 operations at once. Each takes a core and 19 MiB |
| `AUTH_QUEUED_PASSWORD_OPERATIONS` | 8 | Operations that wait for one of these places |
| `AUTH_PASSWORD_QUEUE_MS` | 3000 | The longest wait for a place |
| `AUTH_PROVIDER_REQUESTS` | 4 | Requests at once to Google, Turnstile and the password screening together |

- One client is an IPv4 address or an IPv6 /64, as the [trusted ingress](../docs/architecture/backend/backend-architecture.md#internal-gameplay-websocket) names it.
- A client over its own limit gets 429, and everybody gets 503 while Core is full, both with `Retry-After` and the generic message.
  `core.auth_refused` and `core.auth_overloaded` log the cause at most once a minute, without an address.
- A place stays taken until its work has ended, also when the client left. A request that is not complete after 10 seconds is dropped.
- The [persistent counters](../docs/architecture/backend/backend-authentication.md#abuse-and-auditing), the CAPTCHA and the hashing parameters are unchanged. Health and gameplay have
  their own budgets. A restart resets these limits.

An earlier Core ignores the variables, so no order of deployment matters.

Start staging in health-only mode. After verifying the private ingress and
preparing the isolated providers, activate auth only for the test audience
during the [owner qualification](#owner-staging-qualification-1202).
Public activation stays gated on live qualification and launch policy.
The compiled HTTP fixture exercises the internal composition with
disposable MongoDB and synthetic provider responses.

## Operations and staging handoff (#1064)

Use [the staging Compose definition](compose.staging.yml) as the isolated
Coolify service. Route the staging HTTPS hostname to Core's internal port 3000.
Supply the image revision, HTTPS origins, staging database settings and
selected `AWS_REGION` through Coolify. See the [owner configuration status](../docs/architecture/backend/backend-b1-configuration.md#owner-configuration-status) for outstanding setup. Keep the existing client and MongoDB outside this Compose project.
The image exposes health and readiness. Keep Swagger and public authentication
closed during this rollout.

Run `npm run build && bash scripts/test-staging-compose.sh` from `core/` to
validate the Compose contract against the production configuration parser
using fixture values. This command renders the configuration without starting
containers or contacting providers.

Follow the steps below to prepare the services for [owner qualification](#owner-staging-qualification-1202).

1. Use isolated staging with explicit auth configuration and its own account
   database, secrets, provider identities and allowed HTTPS origins. Verify
   immediate-peer IP configuration and real cookie, origin and callback
   behavior before staging sign-off.
2. Apply the account index migration before enabling Core auth, the worker or
   SNS intake. Core does it at its start with `AUTO_MIGRATE_INDEXES=true`.
   Otherwise run
   `docker compose -f compose.staging.yml run --rm account-migrate` using
   `CORE_STAGING_MIGRATION_URI` only for this operation. Verify the additive
   indexes and rehearse restore against a disposable database.
3. Run the mail roles [inside Core](#mail-inside-core-1384), or start `mail-worker` with the `auth-mail` Compose profile and the
   staging image used by Core. Set `CORE_STAGING_WORKER_MONGODB_URI` for its
   restricted database identity. Give the worker the restricted SES
   sending identity. Share `MAIL_PAYLOAD_KEY`, `MAIL_SUPPRESSION_KEY`, and
   `AUTH_ABUSE_KEY` with Core. The worker processes durable recovery, day
   3 and day 6 reminders, and due purges and expired unverified accounts in bounded sweeps. Mail delivery
   retains its existing at-least-once semantics.
4. Send original SNS envelopes from an authenticated staging relay to
   `docker compose -f compose.staging.yml run --rm -T mail-sns` on stdin.
   Use `CORE_STAGING_SNS_MONGODB_URI` for this consumer. It needs account
   index metadata verification and suppression/outbox writes. Configure
   the relay to acknowledge only after a successful exit. Complete SNS
   subscription confirmation out of band and verify the exact topic and
   signature version 2. For continuous deployment, run the
   [queue consumer](#automatic-bounce-and-complaint-intake-1237) instead and
   keep this command for diagnosing a single envelope.
5. The recovery routes commit account-independent admission before their
   generic response. The [limits of the queue](../docs/architecture/backend/backend-authentication.md#password-reset-links-and-the-recovery-queue-1472)
   also give generic responses when a request is filtered or the queue is full. A storage error
   on an explicit recovery request returns a generic 503. The worker
   atomically removes a request and commits any account rate limit, token
   and encrypted outbox effects. It retains pending work across restarts
   until the 30-minute reset or one-hour reactivation request window
   elapses. Before staging sign-off verify admission under load, restart,
   saturation, expiry and privacy. Drain pending recovery and mail or let
   them expire before replacing shared mail payload keys; keep all running
   components on the same keys.
6. Install the new signing public key alongside the old verification key
   before switching the signer. Share the active key ID and verification
   ring consistently across the composition. After old access tokens can no
   longer be valid, retire the old key. Keep private keys restricted and
   verify logout/revocation still applies to tokens minted by either key.
7. Validate real SES delivery and bounce/complaint ingestion, the approved
   Google callback and claims, Turnstile and password-screening provider
   behavior, proxy limits, legal/age/export/retention policies, and rollback.
   Keep public auth off until those gates and the B1 gaps below are resolved.

### Mail modules (#1383)

`src/mail/main.ts` holds the standalone commands `worker`, `sqs` and `sns`: configuration, signals, exit codes and what they open.
The work is in `runMailWorker` (`src/mail/worker.ts`) and `consumeMailQueue` (`src/mail/sqs.ts`), which any process can run:

- Importing them starts nothing. They install no process handlers and never end the process.
- They use the repository, outbox, provider and SQS client that the caller gives them and never close these. Only a client that
  `consumeMailQueue` opened itself, because it was given none, is closed at its end. `openMailProvider` hands its provider to the caller,
  who calls `close`.
- An aborted `signal` ends them once the running step or batch is finished. An idle wait or a long poll ends at once.
- The worker does one thing at a time and rejects on the first failure outside the delivery itself. The queue consumer handles its own
  failures and waits longer after each. Neither loses work: it stays in the database or in the queue.

### Mail inside Core (#1384)

Core can run both roles itself, so that they need no process, database pool or container of their own. Each has its own switch, which is
`true` or `false` and `false` by default:

| Variable | Role | Also needs |
| --- | --- | --- |
| `MAIL_WORKER_EMBEDDED` | The work of `node dist/mail/main.js worker` | `AUTH_ENABLED=true`, `SES_CONFIGURATION_SET`, `SES_SNS_TOPIC_ARN` |
| `MAIL_EVENTS_EMBEDDED` | The work of `node dist/mail/main.js sqs` | The same, and `SES_SQS_QUEUE_URL` |

- A role that is on and lacks something stops Core at its start with `core.invalid_configuration` and the name of the variable.
- They start after Core listens, share its account repository, database pool and outbox, and have their own SES and SQS client. Both use
  the AWS credentials in Core's environment. Core opens no other port for them.
- On SIGTERM they start nothing new and end their waits and long polls at once. Core gives the running step up to 40 seconds before it closes
  the accounts. A step that takes longer is left with `core.mail_role_abandoned`, and its mail or message is taken up again after the start.
- The [hosting guide](../docs/architecture/backend/private-launch-hosting.md#mail) has the AWS policy, the move from separate applications and the way back.
- Run each role in one place. The commands `worker` and `sqs` refuse to start with an environment that gives their role to Core.

**Faults (#1385).** A fault of SES, SQS or one role never stops Core, the game or the other role. `GET /api/v1/health/ready` answers as without
the roles, still with 200, and adds what each is doing, such as `"mail": { "worker": "running", "sqs": "degraded" }`:

| State | Meaning | Log |
| --- | --- | --- |
| `starting` | Nothing went through yet | `core.mail_role_started` |
| `running` | The last round of work went through | `core.mail_role_running`, or `core.mail_role_recovered` after a fault |
| `degraded` | SES did not take the last mail, SQS or the certificate download failed, or the role itself failed | `core.mail_role_degraded`, `core.mail_role_failed` |
| `stopped` | Core is ending | `core.mail_role_stopped` |

These records name the `role`, `worker` or `sqs`, and a fault its [category](README.md#phases-and-categories). `core.mail_role_failed` means that
the role itself ended, mostly because of the database. It starts again after 1 second, then after twice as long each time, up to a minute. A category
of credentials, rights or a missing resource needs the owner, because trying again cannot help. The role still tries, so it recovers without a
restart once the cause is gone. The worker stays `degraded` until SES takes a mail. The retries of each mail and each message stay as they are.

### Test the single application (#1387)

All three need Docker and the disposable MongoDB of `docker compose up -d --wait mongo`, and contact no provider. From `core/`:

```sh
npm ci && npm run build && docker build --tag salimon-core:qualify .
npm run test:single-app          # about 1 minute
npm run test:single-app:compare  # about 4 minutes
npm run test:backup              # under 1 minute
```

The last one makes and checks [backups](../docs/architecture/backend/backup-and-restore.md) on MongoDB servers of its own. The first runs the unchanged image as Coolify would, against a loopback SES, SNS and SQS and a local time server. It covers play, reminders, deleted accounts,
password resets, signed and forged bounces, faults, a stop and a kill during a delivery, and the way back to separate commands. The second compares one application with
three, with 8 moving players and 2 mails and 2 bounces per second. On 2026-12-28 one application needed 214 MB of memory and three needed 351 MB,
39 % less, at the same 60 ticks per second and the same answer times. [The pull request](https://github.com/mr-exception/salimon/pull/1394) has all values. Two short runs each on a shared
machine show the saving, not what a server can carry.

Not covered: production mode with a TLS database (the test uses test mode), real AWS, and Coolify.

## Automatic bounce and complaint intake (#1237)

Core can run this consumer [itself](#mail-inside-core-1384). Otherwise the `mail-events` Compose service runs `node dist/mail/main.js sqs`
(`npm run mail:sqs`). It long-polls one SQS queue that is subscribed to the
SES events topic, and replaces relaying envelopes to `mail-sns` by hand. It
opens no listener. Each message body goes unchanged to the same SNS verifier
and suppression code as `mail-sns`.

### Configuration

| Variable | Value |
| --- | --- |
| `SES_SQS_QUEUE_URL` | `https://sqs.<region>.amazonaws.com/<account>/salimon-ses-events-queue`. Must be a Standard queue in `AWS_REGION`. Other forms stop startup. |
| `AWS_REGION`, `SES_SNS_TOPIC_ARN`, `SES_CONFIGURATION_SET`, `MAIL_PAYLOAD_KEY`, `MAIL_SUPPRESSION_KEY` | The values used by the mail worker. |
| `CORE_STAGING_SNS_MONGODB_URI` | The restricted database identity already used by `mail-sns`. |
| `CORE_STAGING_SQS_ACCESS_KEY_ID`, `CORE_STAGING_SQS_SECRET_ACCESS_KEY`, optional `CORE_STAGING_SQS_SESSION_TOKEN` | A dedicated queue consumer identity. Compose passes these to this service only, as its AWS credentials. Do not reuse the SES sending identity. |

Enter secrets in the restricted Coolify environment or approved secret manager.

### AWS setup

Create everything in the account and region of the SES events topic. Replace
the placeholders in angle brackets.

1. Create a Standard dead-letter queue `salimon-ses-events-dlq` with 14-day
   retention, then a Standard queue `salimon-ses-events-queue` with 4-day
   retention. Keep SQS-managed encryption (SSE-SQS) enabled on both. A customer
   KMS key additionally needs a key policy that lets `sns.amazonaws.com` use
   it, and `kms:Decrypt` for the consumer. Message age counts from the
   original send, so the dead-letter queue needs the longer retention.
2. Set the redrive policy on `salimon-ses-events-queue`:

   ```json
   {"deadLetterTargetArn": "arn:aws:sqs:<region>:<account>:salimon-ses-events-dlq", "maxReceiveCount": 10}
   ```

3. Allow only the exact topic to send to `salimon-ses-events-queue`:

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [{
       "Effect": "Allow",
       "Principal": {"Service": "sns.amazonaws.com"},
       "Action": "sqs:SendMessage",
       "Resource": "arn:aws:sqs:<region>:<account>:salimon-ses-events-queue",
       "Condition": {"ArnEquals": {"aws:SourceArn": "<exact SES_SNS_TOPIC_ARN>"}}
     }]
   }
   ```

4. Subscribe the queue to the topic with **raw message delivery off**. Raw
   delivery removes the signature, so every event would be rejected. Confirm
   the topic uses signature version 2.
5. Give the consumer identity only this policy:

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [{
       "Effect": "Allow",
       "Action": ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:ChangeMessageVisibility"],
       "Resource": "arn:aws:sqs:<region>:<account>:salimon-ses-events-queue"
     }]
   }
   ```

6. Add an alarm for any visible message in the dead-letter queue.

### Start, verify and roll back

After the account migration, set the variables and start the service with the
`mail-events` Compose profile. In Coolify, add it to `COMPOSE_PROFILES`. The
log shows `core.mail_events_started`. In private staging, send from the worker
identity to `bounce@simulator.amazonses.com` and
`complaint@simulator.amazonses.com`. Expect `core.mail_event_processed`, a new
`mail_suppression` record for each address and an empty queue. Then send a
message to the queue that is not a signed envelope and confirm that it is
rejected and reaches the dead-letter queue. Queue access for this test belongs
to an operator, not to the consumer. Remove the simulator records from the
staging database before repeating the test. These live checks are owner-run and
unverified until recorded in #1202.

To roll back, stop `mail-events` or remove its profile. Events wait in the
queue for up to 4 days, and `mail-sns` still accepts a single envelope.
Suppressions already recorded remain valid. The service adds no schema change.

### Delivery and failure behavior

- One receive takes up to 10 messages with a 20-second long poll and a
  120-second visibility timeout. The batch is handled concurrently, and the
  next receive waits for it to finish.
- A message is deleted only after its signature is verified and every
  recipient is suppressed, or after a verified event needs no suppression.
  Duplicates and redelivery after a crash repeat an idempotent write.
- Any other message stays queued. Its retry delay is 120, 240, 480 and then
  900 seconds. With `maxReceiveCount` 10, a dependency outage of about 100
  minutes passes before an event moves to the dead-letter queue. After a
  longer outage, fix the cause and use the SQS dead-letter queue redrive.
  Inspect rejected messages before redriving them.
- A queue, certificate, database or acknowledgement failure also pauses
  intake for 1 second, doubling to at most 60 seconds. Rejected envelopes do
  not pause intake.
- On `SIGTERM`, polling stops and in-flight messages get at most 30 seconds
  to finish, followed by one 5-second queue request. The Compose stop grace
  period is 60 seconds. Unfinished messages return to the queue.

Logs are JSON lines with the SQS message ID, receive count and an error
category. They never contain addresses, message bodies, URLs or credentials.

| Event | Meaning |
| --- | --- |
| `core.mail_event_processed` | Verified, applied and deleted. |
| `core.mail_event_retry` | The certificate, database or time limit failed. It will be retried. |
| `core.mail_event_rejected` | The envelope is untrusted or malformed. Check raw delivery, topic and region first. |
| `core.mail_event_ack_failed`, `core.mail_event_defer_failed` | The delete or retry-delay request failed. The message returns after its visibility timeout. |
| `core.mail_queue_unavailable` | Polling failed. `aws_access_denied`, `aws_credentials_missing` or `aws_resource_missing` indicates setup. [All categories](README.md#phases-and-categories). |

## Owner staging qualification (#1202)

Select an immutable Core image digest and record the matching Git revision,
the prior known-good image, and migration order. Store credentials in the
restricted Coolify environment or approved secret manager. Keep the staging
Core and preview restricted to authorized testers throughout the exercise,
including access to the Google callback and email-link pages.

| Step | Run and record |
| --- | --- |
| 1. Prepare staging | Set the exact Core and private client HTTPS origins and the trusted immediate proxy addresses. Configure the [provider prerequisites](../docs/architecture/backend/backend-b1-configuration.md#handover-checklist) for this environment. Render the intended Compose service and profiles with `docker compose -f compose.staging.yml --profile auth-mail --profile operations config --quiet`. Start Core in health-only mode and confirm the existing public client remains available independently. |
| 2. Verify MongoDB and migration (AC-1) | From the isolated service network, connect with the staged TLS and authentication settings. Confirm `hello` reports `setName: rs0` and a writable primary. Confirm the application identities work for their documented responsibilities and privileges reserved for migration are denied to runtime identities. Run the explicit migration above and verify startup recognizes the resulting indexes. Take a staging backup and restore it into a disposable database. Record the restore outcome and representative data/index checks before removing the disposable database. |
| 3. Verify ingress and rollback (AC-1) | Confirm HTTPS, exact CORS origins, rejection of an untrusted Origin, Core liveness/readiness under `/api/v1/health`, and that `/api/v1/docs` and `/api/v1/docs-json` are unavailable. Verify an unauthenticated visitor is denied access by staging ingress. Rehearse restoring the prior image and configuration, accounting for migration compatibility, and verify Core readiness and the existing public client after rollback. Return to the recorded candidate digest for smoke tests. |
| 4. Qualify mail (AC-2) | Verify the selected-region SES domain, DKIM/SPF/DMARC, sending approval, `noreply@salimon.net` and the selected configuration set. Start the staged worker and use controlled recipients to prove delivery. Trigger controlled bounce and complaint events, confirm the signed notification traverses the [queue consumer](#automatic-bounce-and-complaint-intake-1237), and verify recipient suppression. On a test delivery, exercise a recoverable provider failure and worker restart. Record the retry and final disposition. Verify quota and billing notifications reach the intended operator. |
| 5. Exercise private browser flows (AC-3) | Keep the access restriction in place and enable auth for the test audience. Confirm the Google consent screen and test-user access, the exact `/api/v1/auth/google/callback` redirect, and successful sign-in with a staged account. Confirm Turnstile works on the staged client hostname and rejects a failed or repeated challenge. With a disposable account, complete controlled registration, verification email, sign-in, password reset and reactivation. Verify a used reset/recovery link is rejected and the pre-reset session is revoked. Confirm the normal client remains independent. |
| 6. Record results | In #1202, record the candidate source SHA and image digest, previous digest, UTC times, procedures exercised, per-criterion outcomes, and any failures or limitations. Use nonsecret identifiers and redacted excerpts. Mark each unexecuted live check as unverified. Keep public registration closed. |

The initial evidence status for AC-1, AC-2 and AC-3 is unverified until the
owner runs these steps against the selected image.

## Repeatable local auth qualification

Start a disposable loopback MongoDB replica set, then run `npm run build`
and `npm run test:auth:local` in `core/`. The tests create and remove random
fixture databases. They accept an unauthenticated literal loopback
`CORE_TEST_MONGODB_URI` with `replicaSet` and `directConnection=true` only,
defaulting to the local `rs0` test replica set on port 27017. Do not point
the command at a shared database service or supply credentials.

The tests use ephemeral loopback HTTP listeners in test mode, generated
keys, synthetic accounts and stubbed providers. The verification response
is also checked for its browser document and privacy headers. The command
exits and closes the listeners when it finishes. It is a test runner with
no standalone auth server, no Docker startup change, and no staging or
production activation. Real HTTPS, provider and rollback gates above apply.

## Local acceptance matrix

| Contract | Reproducible evidence |
| --- | --- |
| Composed account authority | `test/auth-integration.test.cjs` follows registration and mock Turnstile through SES SDK command capture, verification, email change, key rollover, concurrent refresh and password reset. Checks CSRF/Origin, generic login responses, encrypted payload cleanup and HMAC-scoped limits. |
| OIDC | `test/oidc.test.cjs` exercises signed synthetic provider responses, browser binding, linking, last-method rule and reserved/deleted identities. |
| Authentication primitives | `test/auth.test.cjs`, `test/auth-persistence.test.cjs` and `test/sessions.test.cjs` cover Argon2id and screening, key/claims policy, atomic token consumption/expiry, anti-abuse limits and challenge replay, concurrent rotation and revocation. |
| Mail | `test/mail.test.cjs` and `test/outbox.test.cjs` cover authenticated mock SNS, lease fencing, retry and restart, bounce suppression, stale jobs and payload removal. `test/mail-queue.test.cjs` covers queue configuration, acknowledgement order, retry bounds, rejected envelopes and shutdown. `test/mail-events.test.cjs` runs the compiled queue consumer with the real AWS SDK against a loopback SQS stub and MongoDB, including a crash before acknowledgement. |
| Lifecycle | Registration, password, email-change and account-lifecycle API fixtures check grace deadlines, address/identity races, replay, rollback, other-session versus all-session revocation, reactivation and purge. |
| Audit and minimization | The composed fixture verifies the 90-day audit TTL index and absence of raw identifier/IP data in audit and rate-limit rows. Lifecycle fixtures verify purge and minimal username retention. These checks validate the index contract and explicit cleanup without waiting for MongoDB TTL's background deletion. |
| Isolation | `test/api.test.cjs` covers the compiled production entry point. Build and run a bounded client production smoke independently. Full E2E stays nightly. |

## Security notices

Successful provider link and unlink each record a redacted audit event and
queue a link-free notice to the verified account address in the same
transaction. A successful sign-in is classified as suspicious for this
notice only when it passed the existing password-login or OIDC abuse-policy
challenge. Failed guesses, routine sign-ins, and challenged registrations
do not generate login notices. Every successful challenged sign-in is
audited, with at most one such mail queued per account during the existing
15-minute login window.

The worker checks that the account is active and the verified current
address still matches the queued recipient. Normal suppression and retry
rules apply. An enqueue write failure rolls back the associated transaction.
For a standalone local session composition, supply `securityOutbox`;
composed auth with a mail feature reuses its configured outbox. Before
staging, verify the shared worker uses the matching mail keys.

A successful older nightly run does not prove full E2E at the integrated
revision. Record revision-bound nightly and hosted PR evidence separately
before closing #1063.
