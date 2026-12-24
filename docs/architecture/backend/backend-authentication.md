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
Permanent account ID; normalized unique username (ASCII letters, digits, underscore; 3–24; case-insensitive, original casing preserved), immutable and reserved forever, including after deletion. Reserve admin/system/salimon and explicit system names; defer content moderation. Unique case-insensitive private email; no provider-specific alias stripping. Accept versioned terms/privacy policy; minimum age policy before public launch. Manual registration uses username/email/password, login uses username or email plus password. Google OIDC registration requires username selection and policy acceptance; verified trusted Google claims may establish email verification. No automatic account merging/linking by email. Unverified provider email must follow verification requirements.

Manual registration immediately queues verification email and permits gameplay for 7 days from original registration; reminders day 3 and 6; resend/correction never extends deadline. At expiry allow account/recovery access but prohibit gameplay including existing sockets (safe disconnect when gameplay exists); verification restores admission. Never automatically delete unverified accounts. Delivery failure allows correction. Keep account identity separate from character/run death.

## Credentials and sessions
Passwords: 15–128 characters, Unicode/spaces allowed, no mandatory character classes, reject common/compromised passwords using privacy-preserving checks, Argon2id with benchmarked parameters; no periodic expiry. Password reset uses single-use link, generic response, revokes all sessions, requires login again. Google-only account can set first password after recent reauthentication. Change password revokes other sessions. Never log passwords/tokens.

JWT access lifetime 6h; random opaque hashed refresh token rolling 7d from rotation, no absolute maximum, no remember-me option. Rotate atomically, detect replay and revoke affected family; handle legitimate concurrent refresh without issuing divergent valid tokens (client single-flight and explicit server concurrency contract). Check account and session revocation on protected requests despite JWT expiry; validate issuer/audience/algorithm/key ID and rotate signing keys. Secure HttpOnly cookies, CSRF protection, exact trusted origins, TLS. List/revoke individual sessions, logout current/all. Concurrent account sessions allowed; one gameplay connection, new connection replaces old safely (later networking phase). Session revocation and account suspension immediately prohibit protected access and future gameplay connections.

Google uses authorization-code OIDC with state, nonce, PKCE, verified issuer/audience/subject/expiry, minimal openid/email/profile scopes. No Google access/refresh token retention or profile photo import. Generic provider interface, unique issuer/provider subject. Explicit link/unlink with recent authentication; never remove last login method; Google email changes do not alter Salimon email. No automatic matching-email linking. Do not expose OAuth codes/tokens in logs or redirects.

## Action tokens and account lifecycle
Verification 24h; reset 30m; email change 1h; reactivation 1h; Google registration completion 15m; provider linking 10m; recent authentication 10m. Single-use, purpose-bound, cryptographically random, hashed at rest, explicit expiry, atomic consumption; new issue invalidates previous token of same purpose. Bind sensitive tokens to intended account/address/session as applicable. TTL cleanup is not authorization. Outbox may temporarily require encrypted token-bearing payloads; redact logs and delete sensitive payloads after dispatch/expiry.

Email change requires recent authentication; retain old address until new one verified, enforce uniqueness atomically, notify old address, revoke other sessions; no grace-period extension. Notify on suspicious login, password/email changes, provider link/unlink, deletion/recovery (not every login).

Deletion requires recent authentication and explicit confirmation; soft-delete for exactly 28 days, revoke all sessions, notify by email. Reserve email, username and provider identities during recovery. Login/register/reset attempts for deleted account offer recovery via rate-limited generic responses; same email registration sends reactivation link rather than creating duplicate. Recovery verifies email, restores original account ID and identities, does not auto-login or extend deletion window. Reject recovery at/after deadline regardless of cleanup timing. Atomic recovery versus purge; scheduled idempotent purge removes/anonymizes personal data, releases email/provider identity, retains minimal username reservation. Unverified email must not be treated as proof of ownership of an account with an attacker-selected credential; recovery must safely handle pre-verification credentials and revoke compromised methods. Account data export and legal retention policy before public launch.

Later gameplay modules: deletion makes character offline; ship and inventory remain physical, continue normal simulation during 28 days. On permanent deletion remove character, ship becomes unowned, inventory stays aboard; no resurrection of destroyed ship/run on recovery. No automatic inactive account deletion; abandoned ship cleanup separate policy. B1 exposes lifecycle/admission contracts only, no game entity creation or cleanup implementation.

## Abuse and auditing
Configurable MongoDB counters with atomic increments, explicit expiry and TTL cleanup; enforce per-account/identifier and per-IP limits with trusted proxy configuration. Manual registration Turnstile required; Google registration and login challenge on suspicious activity. Registration 5/hour/IP; failed login 5/15min/account then progressive delays; verification resend 60s and 5/hour; reset and recovery 3/hour/account; email change 3/day/account; refresh 30/min/session. Bound anonymous/unknown identifier abuse and email bombing; generic sensitive responses, no permanent automatic lock. Validate Turnstile server-side and prevent replay. Administrative suspension supported via restricted backend capability; dashboard deferred. Security events structured and redacted, 90-day initial retention, limited IP retention, never credentials/raw tokens. Production secret handling and key rotation required.

## Storage and mail
Collections: accounts, auth_identities, sessions, auth_tokens, auth_events, mail_outbox, rate_limits, minimal permanent username reservations. Versioned indexes, unique normalized identifiers and provider subjects, atomic multi-document transitions on MongoDB replica set; UTC server time. Protect outbox and token-bearing data, no sensitive log fields. Amazon SES v2 SDK using the deployment-selected `AWS_REGION` (`eu-central-1` default or `us-east-1`), region-matched SNS topic/certificate validation, noreply@salimon.net, HTML/plain text templates in repo, MongoDB outbox with leases/retries/backoff, mock/Mailpit locally, authenticated SNS bounce/complaint handling and suppression, delivered continuously through an [SQS consumer](../../../core/B1-validation.md#automatic-bounce-and-complaint-intake-1237); permanent delivery failures stop retries and permit correction. Email provider downtime does not roll back registration. Track delivery attempts without claiming exactly-once external delivery; handle ambiguous send results and stale tokens. See configuration handover for real credentials.

## API contract
All routes below under /api/v1; names are proposed stable contract to refine in OpenAPI. POST auth/register, login, complete-registration, verify-email, resend-verification, forgot-password, reset-password, set-password, change-password, refresh, logout, logout-all; GET auth/google and auth/google/callback, auth/me; GET auth/sessions and DELETE auth/sessions/:id; provider link initiation/callback and unlink; account email-change request/confirmation; account deletion and recovery request/confirmation. Define explicit DTO validation, generic errors, cookie/CSRF contract, status and deadline fields, authorization guards (account access vs gameplay eligibility). No UI changes in B1.

## Delivery and acceptance
Independent core Docker/Coolify service core.salimon.net, health/readiness, structured redacted logs, OpenAPI (restricted/disabled production), environment validation, secrets injected externally, no Redis/microservices. Unit and API integration (real isolated MongoDB replica set) on PRs; full E2E nightly only. Mock OIDC/email/Turnstile, staging real SES/OIDC/CAPTCHA smoke tests when supplied; concurrency, replay, expiry boundaries, authorization bypass, state transitions, deletion races, outbox restart, privacy and revocation tests. Existing client regression and independent deployment required. External service credentials do not block initial coding; real staging checks remain gated on owner handover. MFA/passkeys, additional providers, moderation UI, player/ship implementation and frontend integration deferred.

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
the old run. Registration and login remain separate entry points.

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
