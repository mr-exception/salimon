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
| Manual registration | POST `register`, `resend-verification`, `correct-unverified-email`, and GET/POST `verify-email`. Registration requires Turnstile. The original seven-day gameplay grace deadline stays fixed. Verification links last 24 hours. Account access remains available after grace expires. |
| Password and sessions | POST `login`, `refresh`, `logout`, `logout-all`, GET `csrf`, `me`, `sessions`, DELETE `sessions/:id`. Access JWTs last six hours and refresh secrets roll for seven days. Cookies are Secure, HttpOnly, SameSite=Strict and host-only. Refresh uses CSRF and `X-Refresh-Request`. A duplicate request ID during the grace period returns a conflict without issuing divergent cookies. A distinct replay revokes the affected family. |
| Federated access | POST `google`, GET `google/callback`, POST `complete-registration`, POST `google/link`, POST `google/link/complete`, DELETE `google/link`. Signed OIDC claims, state, nonce and PKCE are checked. Explicit linking requires recent authentication and unlink preserves a usable login method. Matching email alone never links accounts. |
| Password lifecycle | POST `set-password`, `change-password`, `forgot-password`, GET/POST `reset-password`. Set-first requires recent linked-provider authentication. Change preserves the current session and revokes others. Reset requires the current verified address and an existing password, consumes a 30-minute link and revokes all sessions. Anonymous requests give generic acceptance. |
| Email change | POST `request-email-change`, GET/POST `confirm-email-change`. Request requires recent authentication. Confirmation requires the initiating session and a one-hour link. The original address stays authoritative until the unique-address transaction commits. Other sessions are revoked and a notice goes to the prior address. |
| Deletion and recovery | POST `delete-account`, POST `request-reactivation`, GET/POST `reactivate-account`. Explicit deletion with recent authentication revokes all sessions. Recovery requires a one-hour token and must complete before the exact 28-day deadline. For an unverified address, the separate deletion-time proof and a new screened password are required. Recovery issues no session. Purge releases email/provider identifiers and preserves the username reservation. |

Treat generic rejection and acceptance responses as status only. An acceptance
does not establish identity, delivery, or account state. Recent authentication
uses login time and does not renew on refresh. For gameplay, use the
`accountAccess` and `gameplayAccess` decisions separately and reevaluate after
verification expiry, revocation, suspension or deletion. Socket disconnect,
character/ship ownership transitions and recovery semantics belong to later
gameplay modules. Account registration creates no gameplay entities.

## Internal runtime activation

Leave `AUTH_ENABLED` unset or set it to `false` for health-only startup. Setting
it to `true` requires HTTPS origins, `OPENAPI_ENABLED=false`, `MAIL_PROVIDER=ses`,
`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`,
`TURNSTILE_SECRET_KEY`, `TERMS_VERSION` and `PRIVACY_POLICY_VERSION`.
The callback must match the configured API origin and
`/api/v1/auth/google/callback`. The Turnstile hostname comes from the exact
client origin. The HTTP process queues mail in the durable outbox. The
separate worker owns SES delivery.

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
required account index definitions without applying changes.

Keep deployed authentication off pending owner validation of the HTTPS
ingress, providers, rotation, rollback, durable reset/recovery ingress and
public launch policy. The compiled HTTP fixture exercises the internal
composition with disposable MongoDB and synthetic provider responses.

## Operations and staging handoff (#1064)

Use [the staging Compose definition](compose.staging.yml) as the isolated
Coolify service. Route the staging HTTPS hostname to Core's internal port 3000.
Supply the image revision, HTTPS origins and staging database settings through
Coolify. Keep the existing client and MongoDB outside this Compose project.
The image exposes health and readiness. Keep Swagger and public authentication
closed during this rollout.

Run `npm run build && bash scripts/test-staging-compose.sh` from `core/` to
validate the Compose contract against the production configuration parser
using fixture values. This command renders the configuration without starting
containers or contacting providers.

For the owner's live acceptance, record the deployed image revision and the
previous known-good revision. Verify HTTPS, readiness, restricted access,
client availability, provider smoke tests, quota and billing notifications,
and backup restoration into a disposable database. Rehearse rollback by
redeploying the prior Core image, then check Core readiness and the existing
client independently. Use the provider handover checklist above for credentials
and provider-specific evidence. Record any database migration order alongside
the image revisions before attempting rollback.

1. Use isolated staging with explicit auth configuration and its own account
   database, secrets, provider identities and allowed HTTPS origins. Verify
   immediate-peer IP configuration and real cookie, origin and callback
   behavior before staging sign-off.
2. Apply the account index migration explicitly before enabling Core auth,
   the worker or SNS intake. Run
   `docker compose -f compose.staging.yml run --rm account-migrate` using
   `CORE_STAGING_MIGRATION_URI` only for this operation. Verify the additive
   indexes and rehearse restore against a disposable database.
3. Start `mail-worker` with the `auth-mail` Compose profile and the
   staging image used by Core. Set `CORE_STAGING_WORKER_MONGODB_URI` for its
   restricted database identity. Give the worker the restricted SES
   sending identity. Share `MAIL_PAYLOAD_KEY`, `MAIL_SUPPRESSION_KEY`, and
   `AUTH_ABUSE_KEY` with Core. The worker processes durable recovery, day
   3 and day 6 reminders, and due purges in bounded sweeps. Mail delivery
   retains its existing at-least-once semantics.
4. Send original SNS envelopes from an authenticated staging relay to
   `docker compose -f compose.staging.yml run --rm -T mail-sns` on stdin.
   Use `CORE_STAGING_SNS_MONGODB_URI` for this consumer. It needs account
   index metadata verification and suppression/outbox writes. Configure
   the relay to acknowledge only after a successful exit. Complete SNS
   subscription confirmation out of band and verify the exact topic and
   signature version 2.
5. The recovery routes commit account-independent admission before their
   generic response. IP and identifier limits and the 32 pending slots per
   kind also give generic responses when filtered or full. A storage error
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
| Mail | `test/mail.test.cjs` and `test/outbox.test.cjs` cover authenticated mock SNS, lease fencing, retry and restart, bounce suppression, stale jobs and payload removal. |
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
