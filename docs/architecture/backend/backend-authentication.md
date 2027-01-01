---
title: "B1 — Authentication and account management"
domain: "architecture/backend"
status: mixed-contract
---

# B1 — Authentication and account management

Status: owner-approved account and admission contract (2026-12-08). See [delivery status](../../STATUS.md#backend) for implemented scope, integration and qualification. Companion: [configuration handover](backend-b1-configuration.md), [architecture](backend-architecture.md), [persistence](backend-persistence-recovery.md). Backend lives in `core/`; NestJS, TypeScript, Mongoose/MongoDB, modular monolith, REST /api/v1. No guest accounts or guest gameplay in the persistent universe. Registration alone creates neither character nor ship. The client-only game remained unchanged until B8; since #1219 the shipped client is online only.

## Roadmap and isolation
B1 authentication; B2 profiles/character lifecycle; B3 universe/world; B4 authoritative simulation; B5 persistence/recovery; B6 networking/presence; B7 integrated backend readiness; B8 frontend migration (explicit breaking-change milestone); B9 rollout. These are implementation planning boundaries, not claims of feature availability. Persistence and security foundations must be introduced wherever needed, not delayed until later phases. B8 requires tested gameplay parity, authoritative persistence, networking/reconnect, recovery, security/performance, migration and rollback plans. No mandatory backend dependency for client before B8. **Owner-approved B8 cutover (2026-12-21): fresh start, no local-save import.** Retain existing valid backend accounts. Each player's first online entry provisions a fresh authoritative character run through verified admission; local characters, ships, inventory, saves and progress cannot become online state. Require authentication, compatible client/backend versions and authoritative gameplay state for every shipping gameplay route. Local gameplay remains an isolated development/test environment only after cutover. Preserve B7/B8 acceptance and verified rollback gates; this approval does not authorize deleting production data or existing browser save bytes. See [#1219](https://github.com/mr-exception/salimon/issues/1219).

## Identity and registration
Permanent account ID; normalized unique username (ASCII letters, digits, underscore; 3–24; case-insensitive, original casing preserved), immutable. The name of an account that was ever verified is reserved forever, including after deletion. The name of an account that was never verified is free again when that account ends. Reserve admin/system/salimon and explicit system names; defer content moderation. Unique case-insensitive private email; no provider-specific alias stripping. Accept versioned terms/privacy policy; minimum age policy before public launch. Manual registration uses username/email/password, login uses username or email plus password. Google OIDC registration requires username selection and policy acceptance; verified trusted Google claims may establish email verification. No automatic account merging/linking by email. Unverified provider email must follow verification requirements.

Manual registration immediately queues verification email and permits gameplay for 7 days from original registration; reminders day 3 and 6; resend/correction never extends deadline. Delivery failure allows correction. Keep account identity separate from character/run death.

### Provisional accounts (owner-approved, [#1467](https://github.com/mr-exception/salimon/issues/1467), 2026-12-29)

An account is provisional until its address is verified. This replaces the earlier rules that a provisional account keeps account access after seven days and is never deleted automatically.

- **What it can do:** play for seven days from registration, correct its address, verify it, change it with proof of the new one, set or change its password, and delete itself. It cannot link a provider. A provider linked before this rule stays usable and can be unlinked.
- **Verification needs two proofs:** the mailed token, bound to purpose, account and address, and a live session of that same account with CSRF token and exact Origin. A token alone never verifies, signs in or changes anything. A player on another device signs in there first. Registration with a trusted provider address stays verified directly.
- **End at seven days:** a provisional account is over at its exact deadline for sign-in, refresh, account access and gameplay, whether or not a sweep has run. Its sockets disconnect safely. A sweep of 20 accounts a minute then removes it and frees its username, address and provider identities. A registration that meets an expired holder frees it at once.
- **Deletion:** a provisional account that its player deleted ends at the same deadline instead of after 28 days. Until then its recovery still needs the mailed token and the proof from the deletion.
- **Address held by someone else:** a registration with an address that a provisional account holds gets the usual generic answer. The address gets a one-hour link, at most three an hour. Its page explains the effect, and only an explicit confirmation ends the holding account. One transaction checks again that the account still holds the address and is still unverified, then removes it with its sessions, tokens and provider links. The owner registers a new account and gets nothing of the old one. A verified account never gives its address up this way.
- **Suspended accounts** keep their name and address, verified or not, until an operator decides.
- **Game records** of an ended account are neither deleted nor changed, and no terminal outcome is invented. They stay under its random account ID, which no account gets again. This is what the purge of a deleted account has always done. Removing the character and releasing the ship on permanent deletion, as described under [account lifecycle](#action-tokens-and-account-lifecycle), remains gameplay work for both kinds.

## Credentials and sessions
Passwords: 15–128 characters, Unicode/spaces allowed, no mandatory character classes, reject common/compromised passwords using privacy-preserving checks, Argon2id with benchmarked parameters; no periodic expiry. Password reset uses single-use link, generic response, revokes all sessions, requires login again. Google-only account can set first password after recent reauthentication. Change password revokes other sessions. Never log passwords/tokens.

JWT access lifetime 6h; random opaque hashed refresh token rolling 7d from rotation, no absolute maximum, no remember-me option. Rotate atomically, detect replay and revoke affected family; handle legitimate concurrent refresh without issuing divergent valid tokens (client single-flight and explicit server concurrency contract). Check account and session revocation on protected requests despite JWT expiry; validate issuer/audience/algorithm/key ID and rotate signing keys. Secure HttpOnly cookies, CSRF protection, exact trusted origins, TLS. List/revoke individual sessions, logout current/all. Concurrent account sessions allowed; one gameplay connection, new connection replaces old safely (later networking phase). Session revocation and account suspension immediately prohibit protected access and future gameplay connections.

Google uses authorization-code OIDC with state, nonce, PKCE, verified issuer/audience/subject/expiry, minimal openid/email/profile scopes. No Google access/refresh token retention or profile photo import. Generic provider interface, unique issuer/provider subject. Explicit link/unlink with recent authentication; never remove last login method; Google email changes do not alter Salimon email. No automatic matching-email linking. Do not expose OAuth codes/tokens in logs or redirects.

### Live access of connected players (#1470)

A connected player gets up to 30 snapshots a second. Core therefore reads the session and the account once at the connection and then keeps
[their access](../../../core/src/sessions/live-access.ts) in memory: the two IDs, the end of the access token, of the session and of the verification period.
It keeps no token. Snapshots and commands ask this record, and it answers `allowed`, `denied` or `uncertain`.

| What can change access | How Core learns it | How soon |
| --- | --- | --- |
| Logout, logout everywhere, suspension, password or address change, reset, unlinking, deletion, verification, the end of an unverified account, a replayed refresh token | The transaction [announces the account](../../../core/src/accounts/access-changes.ts) before it writes | Before the change is visible. Access is `uncertain` until the transaction has ended and a new reading has answered |
| A change by another process or by an operator | [Change streams](../../../core/src/sessions/access-feed.ts) on `accounts` and `sessions` | Asynchronously, usually within milliseconds, and at the latest with the next batch |
| The end of the token, the session or the verification period | The time in the record | At once. A reading can confirm a session that was refreshed, but it never extends the token |

- **One batch reads everybody** every `revalidateMs` (5 seconds): two queries by `_id` for up to 256 connections. The number of snapshots does not matter.
  Readings never overlap, and everything that becomes due meanwhile shares the next one.
- **A reading counts only when nothing changed since it began.** A connection is registered before its first reading, and the streams are open before any reading counts.
- **Uncertain means closed.** Nothing goes out and no command goes in while a transaction holds the account, after a failed reading, while a change stream is lost or silent,
  or when the last answer is older than two intervals plus `ownerRequestMs` (20 seconds with the example settings). The player waits for at most `ownerRequestMs` and then loses the connection with code 1013, which D1
  treats as an outage of Core. A new connection gets 503. Access returns only with a fresh reading after the streams are open.
- **Durable gameplay does not use this record.** `lockGameplaySession` still checks the session and the account inside each transaction.
- **New code that takes access away** must call `changesAccess` in its repository transaction before it writes.

The streams select only `status`, `emailVerifiedAt`, `verificationDeadline`, `revokedAt`, `expiresAt`, deletions and replacements. The revisions that each gameplay write
raises never reach Core. MongoDB needs `find` and `changeStream` on these two collections. The role `readWrite` on the database includes both.

Measured on one machine with 32 connections and an interval of one second: 960 snapshots a second caused 2 queries and 64 documents each second, so 0.4 queries and 12.8
documents a second at five seconds. External changes closed the access after 4 to 8 ms.

## Browser sign-in and Google continuation (owner-approved target, 2026-12-28)

**Delivery boundary:** this changed the online client and account-preview experience after B8. It is implemented and not yet qualified with the real Google. Core offers the [same-tab return and the pending status](../../../core/B1-validation.md#same-tab-google-return-1400) and [signs a new account in](../../../core/B1-validation.md#session-after-google-registration-1401), and the client has the [screens](client-migration-contract.md#sign-in-screens-1402). The normal sign-in screen and the optional account preview share the following flow.

- The anonymous landing screen is a conventional sign-in form: username or email, password, Sign in, a visible Forgot password action, a separate Create account action and one prominent **Continue with Google** button. Create account opens the manual registration form (username, email, password, required policy consent and Turnstile) with an obvious way back to Sign in; the same Google continuation is available there. Account-management and explicit provider-link actions belong to authenticated accounts; do not intermix diagnostic controls with sign-in.
- Selecting Continue with Google initiates the existing browser-bound OIDC flow (POST `auth/google`, using the allowed Origin and credentials). If abuse policy requires a challenge, guide the user through Turnstile and resume the same intent; do not require a separate authorization-start button, a new tab or a manually copied link. Show loading, block duplicate requests, and navigate the current tab to the validated Google authorization URL when ready.
- Google returns to the existing Core callback. Core verifies the authorization code, state, nonce, PKCE, provider claims, expiry and browser binding as before. For the new browser flow Core redirects the same tab to a dedicated client return route at its trusted, configured HTTPS client origin (e.g. `/auth/google/return`), not to a user-supplied arbitrary destination. Select the destination only from validated configuration and, where needed to support the isolated preview, a validated browser flow-bound allowed origin/entry context; use fixed return paths. Maintain the existing registered Google callback URL. Never include a code, session token, completion ticket, provider token, email or username in the client URL; at most a non-sensitive outcome hint. A hint is never proof of authentication or a pending registration. The client clears callback hints after reading them and obtains authoritative state via Core (credentialed session read and minimal browser-bound pending-registration status). Handle direct visits, refresh, back, canceled/denied/expired or invalid callbacks and temporary service errors safely.
- If the verified issuer and provider subject identify an existing active account, issue normal host-only Secure HttpOnly session cookies and automatically restore the account in the client on return. No additional Google sign-in or Check Google sign-in action. Preserve admission checks and the explicit Enter the world action; no character creation or gameplay admission during authentication.
- If the verified provider identity is new, Core begins the existing short-lived, single-use, browser-bound registration completion flow. The returning client immediately presents the completion form with required unique immutable username and explicit current Terms/Privacy consent. Google supplies the email and identity, never a password. Do not silently accept policies, generate a username, create an account before completion, or ask the user to select whether this is login or registration. A valid completion creates account and provider identity transactionally and issues the normal federated session once (using existing session authority; if session issuance cannot be completed, provide a safe retry/sign-in path without creating another account). Return directly to the authenticated account view without a second trip to Google; maintain the trusted-email verification/grace rules. Cancel/expiry restarts sign-in; duplicate submission, callback or reload must not create duplicate accounts or sessions.
- “Existing account” means an existing linked provider identity, not merely a matching email. If a Google identity is unlinked and its email is reserved by an existing account, do not auto-link, merge, overwrite credentials or create a duplicate. Provide a generic safe sign-in/recovery/explicit linking path without account enumeration. Preserve recent-auth requirements, deleted-account recovery and suspension behavior, the existing last-login-method restriction and explicit linking/unlinking. Do not turn a sign-in callback into a link.
- Preserve the existing POST initiation contract with an explicit compatible browser-redirect mode for the new client; bind the mode to validated OIDC state. Retain the legacy JSON callback behavior for existing clients and explicit linking during a compatible Core-first rollout. A completion status endpoint must reveal only the minimal pending state of the short-lived browser-bound ticket, not its contents, and never consume it on read. Continue protecting against CSRF, open redirects, replay, credential leakage and abuse. Session cookies remain same-site and host-only; do not introduce browser token storage or loosen CORS. Normal password sign-in, recovery and account lifecycle remain supported.

Verify the built-client same-tab journey with a synthetic provider and isolated Core: existing linked identity, first-time completion, matching-email collision, username/policy rejection, expired/replayed/malformed callback, forged return hint, cancellation, reload/back, server unavailable, challenge/retry, and explicit link/unlink regression. Check accessible responsive layout, keyboard focus, loading and error states. Live Google/provider qualification remains owner-run; no external provider secrets are needed for implementation.

## Action tokens and account lifecycle
Verification 24h; reset 30m; email change 1h; reactivation 1h; freeing an address 1h; Google registration completion 15m; provider linking 10m; recent authentication 10m. Single-use, purpose-bound, cryptographically random, hashed at rest, explicit expiry, atomic consumption; new issue invalidates previous token of same purpose, except for [password resets](#password-reset-links-and-the-recovery-queue-1472). Bind sensitive tokens to intended account/address/session as applicable. TTL cleanup is not authorization. Outbox may temporarily require encrypted token-bearing payloads; redact logs and delete sensitive payloads after dispatch/expiry.

Email change requires recent authentication; retain old address until new one verified, enforce uniqueness atomically, notify old address, revoke other sessions; no grace-period extension. Notify on suspicious login, password/email changes, provider link/unlink, deletion/recovery (not every login).

Deletion requires recent authentication and explicit confirmation; soft-delete for exactly 28 days, revoke all sessions, notify by email. A [provisional account](#provisional-accounts-owner-approved-1467-2026-12-29) ends at its verification deadline instead. Reserve email, username and provider identities during recovery. Login/register/reset attempts for deleted account offer recovery via rate-limited generic responses; same email registration sends reactivation link rather than creating duplicate. Recovery verifies email, restores original account ID and identities, does not auto-login or extend deletion window. Reject recovery at/after deadline regardless of cleanup timing. Atomic recovery versus purge; scheduled idempotent purge removes/anonymizes personal data, releases email/provider identity, retains minimal username reservation of accounts that were verified. Unverified email must not be treated as proof of ownership of an account with an attacker-selected credential; recovery must safely handle pre-verification credentials and revoke compromised methods. Account data export and legal retention policy before public launch.

Later gameplay modules: deletion makes character offline; ship and inventory remain physical, continue normal simulation during 28 days. On permanent deletion remove character, ship becomes unowned, inventory stays aboard; no resurrection of destroyed ship/run on recovery. No automatic deletion of inactive verified accounts; abandoned ship cleanup separate policy. B1 exposes lifecycle/admission contracts only, no game entity creation or cleanup implementation.

### Password reset links and the recovery queue (#1472)

Nobody can end a player's reset link by asking for another one:

- An account has at most **three valid reset links**, each for 30 minutes. A newer link leaves the others alone. While there are three, no further one is sent.
- The limit of three requests an hour for each account stays.
- The first successful reset uses its link, ends all others and revokes every session, in one transaction. Of several links used at once, one succeeds.
  A mail that still waits in the outbox is dropped when its link has ended. A change of the password or the address ends every link, too.
- The other action tokens keep one valid token for each purpose.

Requests for a reset or a reactivation wait in a [durable queue](../../../core/src/accounts/recovery-ingress.ts) for the worker:

| Limit, for each of the two kinds | Value | When it is reached |
| --- | --- | --- |
| Waiting requests | 32 | The request is dropped, and the log says `core.recovery_queue_full` |
| For one client address, or one IPv6 /64 | 2 | The request is dropped |
| For one address or username | 1 | The waiting request serves both |
| Failed attempts of the worker | 5, after 5, 15, 45 and 135 seconds | The request ends with `core.recovery_request_dropped`. Others go first meanwhile |
| Age | 30 minutes for a reset, 60 for a reactivation | The request ends |

Unique indexes enforce the limits, so they hold for requests that arrive together and for several processes. The public answer is the same in every case, and nothing
looks for the account before the worker does. Only a request that enters the queue counts against the hourly limit of its address, so repeated ones cannot use
up the owner's attempts. The queue stores the identifier encrypted, and identifiers and client addresses for the limits as keyed digests under `AUTH_ABUSE_KEY`.

## Abuse and auditing
Configurable MongoDB counters with atomic increments, explicit expiry and TTL cleanup; enforce per-account/identifier and per-IP limits with trusted proxy configuration. Manual registration Turnstile required; Google registration and login challenge on suspicious activity. Registration 5/hour/IP; failed login 5/15min/account then progressive delays; verification resend 60s and 5/hour; freeing an address 3/hour/address; reset and recovery 3/hour/account; email change 3/day/account; refresh 30/min/session. Bound anonymous/unknown identifier abuse and email bombing; generic sensitive responses, no permanent automatic lock. Validate Turnstile server-side and prevent replay. Before all this, Core bounds requests, password operations and provider requests [in memory](../../../core/B1-validation.md#overload-limits-1465); an overload answers a generic 429 or 503 with `Retry-After` and is never reported as a wrong password or CAPTCHA. Administrative suspension supported via restricted backend capability; staff and their site have [their own contract](backoffice.md), apart from player accounts. Security events structured and redacted, 90-day initial retention, limited IP retention, never credentials/raw tokens. Production secret handling and key rotation required.

## Storage and mail
Collections: accounts, auth_identities, sessions, auth_tokens, auth_events, mail_outbox, rate_limits, minimal permanent username reservations. Versioned indexes, unique normalized identifiers and provider subjects, atomic multi-document transitions on MongoDB replica set; UTC server time. Protect outbox and token-bearing data, no sensitive log fields. Amazon SES v2 SDK using the deployment-selected `AWS_REGION` (`eu-central-1` default or `us-east-1`), region-matched SNS topic/certificate validation, noreply@salimon.net, HTML/plain text templates in repo, MongoDB outbox with leases/retries/backoff, mock/Mailpit locally, authenticated SNS bounce/complaint handling and suppression, delivered continuously through an [SQS consumer](../../../core/B1-validation.md#automatic-bounce-and-complaint-intake-1237); permanent delivery failures stop retries and permit correction. Email provider downtime does not roll back registration. Track delivery attempts without claiming exactly-once external delivery; handle ambiguous send results and stale tokens. See configuration handover for real credentials.

## API contract
All routes below under /api/v1; names are proposed stable contract to refine in OpenAPI. POST auth/register, login, complete-registration, verify-email (session, CSRF and token), resend-verification, reclaim-email, forgot-password, reset-password, set-password, change-password, refresh, logout, logout-all; POST auth/google, GET auth/google/callback, auth/me; GET auth/sessions and DELETE auth/sessions/:id; provider link initiation/callback and unlink; account email-change request/confirmation; account deletion and recovery request/confirmation. Define explicit DTO validation, generic errors, cookie/CSRF contract, status and deadline fields, authorization guards (account access vs gameplay eligibility). No UI changes in B1.

## Delivery and acceptance
Independent core Docker/Coolify service core.salimon.net, health/readiness, structured redacted logs, OpenAPI (restricted/disabled production), environment validation, secrets injected externally, no Redis/microservices. Unit and API integration (real isolated MongoDB replica set) on PRs; full E2E nightly only. Mock OIDC/email/Turnstile, staging real SES/OIDC/CAPTCHA smoke tests when supplied; concurrency, replay, expiry boundaries, authorization bypass, state transitions, deletion races, outbox restart, privacy and revocation tests. Existing client regression and independent deployment required. External service credentials do not block initial coding; real staging checks remain gated on owner handover. Player MFA/passkeys (staff MFA belongs to the [Backoffice](backoffice.md)), additional providers, moderation UI, player/ship implementation and frontend integration deferred.

### B2.1 internal run records

Account registration and authentication remain independent of run creation. The
internal character repository stores one current living run per account in
`characters` alongside the existing carried inventory. It records historic
ship ownership separately from the active pod binding. See the [durable lifecycle
records](backend-persistence-recovery.md#internal-character-lifecycle-records)
for the schema and migration.

### B2.2 internal starter provisioning

Core accepts an explicit provision operation on an already authenticated
account with a verified gameplay session. It locks and rechecks the account,
session and current region ownership within the durable transaction. An
eligible account can receive a new run after a terminal outcome. The prior
run, ship ownership, equipment IDs and receipt history remain associated with
the old run. Registration and login remain separate entry points. The future [prepared starter-region pool](../../specifications/universe/universe-catalog-and-starter-pool.md#5-prepared-starter-region-pool) supplies prequalified ready allocations to this provision operation, not external provider requests or bulk generation during registration. Pool claim and new-run provisioning must share the fenced durable transaction; exhaustion gives explicit availability/retry without an incomplete run.

The server supplies a versioned starter manifest. B3 must allocate via the approved [starting-zone contract](../../specifications/universe/canonical-planet-generation.md#approved-starting-zone-placement-2026-12-21), using an eligible planet in the 40–75 light-year range, not a mandatory Vesper fixture or a client-selected spawn. The allocator must provide
and verify the canonical landed site, hull support, safe exterior avatar
position and supported ship-local pod mount using the same transaction.
The [bundled starter allocator](../../../core/src/characters/published-starter.ts)
checks a published site's conservative distance range and rejects overlapping
starter clearance envelopes. It picks a planet and site from the admitted
region and verifies the site's physical evidence under the provisioning
transaction. The trusted admission owner can lock the current Core tick in
that transaction. A canonical reservation uses the planet and stable site
identity, so a change of owning region cannot free an occupied site. The
version 2 supply manifest must pass the isolated ten-day pod endurance forecast
before it can allocate a run. The allocator also rejects missing or exhausted
starter resources. The regional owner verifies current obstruction and frame
evidence. The shipped starter publication is verified in compiled Core against
an isolated replica set. B6 owns public
admission and transport and must supply verified account, actor, session, and
owner context. This internal provisioning boundary is not public admission. [Live character admission](backend-architecture.md#live-character-admission) composes it with gameplay connections; see [delivery status](../../STATUS.md#backend).
