---
title: "B1 — External configuration and owner handover"
domain: "architecture/backend"
status: mixed-contract
---

# B1 — External configuration and owner handover

Status: approved B1 configuration direction. Actual deployment and provider qualification are separate from implementation; see [delivery status](../../STATUS.md#backend). No credentials belong in this document or in Git.

## Repository and rollout boundary

The owner confirmed `core/` as the backend location; the service is now implemented there. Use NestJS, TypeScript, MongoDB and the existing [backend architecture](backend-architecture.md) and [persistence contract](backend-persistence-recovery.md). For new backend code, `core/` supersedes the older proposed `server/` directory. Do not initialize a second backend. Keep the existing client, its deployment and client-only gameplay operational until the explicit B8 integration milestone. B1 is backend-only.

External credentials are not a prerequisite for implementing B1. Use isolated local MongoDB, mock mail and OIDC providers, and test-only CAPTCHA configuration. Request real values from the owner only when staging or deployment needs them. Never commit secrets, paste them into issues or PRs, or expose them to client bundles. The owner should provision secrets directly into restricted Coolify environment settings or an approved secret manager.

The owner confirmed `https://core.salimon.net` as the production API origin. The staging hostname has not been selected. This records the handover only and does not enable public authentication or register any callback.

## Handover checklist

| Service | Owner-provided configuration or confirmation | Needed by |
| --- | --- | --- |
| Amazon SES v2 | AWS account access via an authorized operator; domain identity for salimon.net verified in the selected `AWS_REGION` (`us-east-1` for the owner's deployment; `eu-central-1` remains the default); production sending access approved in that region; restricted sending credentials or short-lived role access; confirmed sender noreply@salimon.net | Real email staging test |
| DNS | Ability to configure SES DKIM, SPF/custom MAIL FROM (owner reports `nexus.salimon.net`), DMARC and core.salimon.net records in the authoritative DNS zone; confirm Route 53 if used | SES verification and deployment |
| SES events / SNS | Configuration set, SNS topic and subscription details for bounce/complaint events; SQS queue, dead-letter queue and consumer identity for the [automatic consumer](../../../core/B1-validation.md#automatic-bounce-and-complaint-intake-1237); the stdin command remains available for diagnostics; confirmation of event delivery | Email reliability staging test |
| Google OAuth | Google Cloud project, Web application OAuth client ID and secret; approved consent screen and test users if required; exact authorized callback URL for each environment | Real Google sign-in staging test |
| Cloudflare Turnstile | Site key and secret key for each environment, permitted hostnames | Real anti-abuse staging test |
| MongoDB | Connection URI, database name, restricted application credentials, replica-set configuration with TLS/authentication as appropriate, backup and restore plan | Backend staging deployment |
| Coolify | Independent core service, deployment environment, secret injection access, API hostname and HTTPS routing; client service remains independent | Deployment smoke tests |
| Legal/public registration | Approval of the [drafted](private-launch-hosting.md#policies) privacy policy and terms of service with their open points, policy version identifiers, minimum age policy and support contact | Public launch, not initial development |

Do not request root AWS credentials. SES sender permissions should be scoped to required sending actions and verified identity where supported; separate provisioning and runtime identities. Use short-lived credentials where practical, otherwise rotate a dedicated restricted access key. Google scopes are limited to openid, email and profile. No Google API refresh token storage is required.

## Owner configuration status

Owner-reported on 2026-12-22. **Configured** means the owner says the resource or value was entered, not that a live provider request, deployment or staging acceptance passed. Do not block offline implementation on missing real credentials. Do not enable public auth or consider B1/B8/B9 qualified from this record. Keep values and account identifiers out of Git; use separate staging resources and secrets.

| Area | Reported state | Remaining / next action |
| --- | --- | --- |
| Core and MongoDB | Existing Core and authenticated TLS replica-set MongoDB running and connected; production Core origin `https://core.salimon.net`. | Confirm selected staging origins, private ingress, restricted per-process database identities, CA trust and replica readiness; explicit account-index migration with separate migration credentials; backup/restore and rollback evidence. |
| Google OAuth | Owner added `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` to Core; callback for existing production origin is `/api/v1/auth/google/callback`. Google Cloud setup completed per owner; no Core restart reported. | Confirm consent screen/test users and exact redirect/origin for private staging; exercise real sign-in, callback, linking and rejection. |
| Cloudflare Turnstile | Site widget created, `TURNSTILE_SECRET_KEY` added to Core and `VITE_B1_TURNSTILE_SITE_KEY` added as a client build variable; client Dockerfile support merged in [#1236](https://github.com/mr-exception/salimon/pull/1236). | Confirm widget hostname for private staging and validate real challenge, rejection and replay; client rebuild pending. |
| SES identity and access | Existing `salimon.net` SES identity in N. Virginia (`us-east-1`); custom MAIL FROM reported as `nexus.salimon.net`. Production-access request submitted while account was in sandbox. | Verify identity/DKIM/MX/SPF/DMARC and actual regional sending approval; configure quota/billing notifications; controlled delivery from `noreply@salimon.net`. Do not assume approval from submission. |
| SES/SNS settings | Owner created `salimon` configuration set and `salimon-ses-events` SNS topic, hard-bounce/complaint destination and ran signature-v2 and restricted publishing policy commands. `AWS_REGION=us-east-1`, `MAIL_PROVIDER=ses`, `SES_CONFIGURATION_SET`, `SES_SNS_TOPIC_ARN` entered on Core. | Verify regional resources, effective policy and signature version; propagate shared configuration to mail worker/notification consumer. Test event delivery and suppression. Keep raw SNS envelope verification. |
| IAM SES sender | Restricted sending user/access key created following scoped SES v2 send-only setup. | Inject credentials into the mail worker only (`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, optional `AWS_SESSION_TOKEN` for temporary credentials), or use appropriate restricted role; verify scope and rotate safely. Key not reported as installed. |
| Automated SNS delivery | The SQS consumer from [#1237](https://github.com/mr-exception/salimon/issues/1237) is implemented as the `mail-events` staging service. No queue or consumer deployment reported. Existing one-shot SNS stdin command remains supported. | Follow the [setup and verification steps](../../../core/B1-validation.md#automatic-bounce-and-complaint-intake-1237): Standard queue and DLQ, restricted SNS subscription without raw delivery, dedicated SQS credentials and `SES_SQS_QUEUE_URL`; deploy and verify retry, acknowledgment and suppression. |
| Server signing and shared secrets | Not yet generated/configured. | Generate `AUTH_JWT_KEY_ID`, `AUTH_JWT_PRIVATE_KEY`, `AUTH_JWT_PUBLIC_KEYS` and five independent Base64 32-byte secrets (`AUTH_ABUSE_KEY`, `AUTH_CSRF_KEY`, `AUTH_OIDC_FLOW_KEY`, `MAIL_PAYLOAD_KEY`, `MAIL_SUPPRESSION_KEY`). Share only the appropriate keys with the mail services per runbook. |
| Ingress, policy and client preview | Current public origins known; remaining auth configuration deferred. | Determine literal immediate reverse proxy addresses (`AUTH_TRUSTED_PROXY_IPS`) and restrict ingress; set `TERMS_VERSION` and `PRIVACY_POLICY_VERSION` to the versions of the [policy pages](private-launch-hosting.md#policies) (drafts `private-1`), approve their text, minimum age, support/contact and policy URLs. Add remaining client build variables `VITE_B1_PREVIEW_API_ORIGIN`, `VITE_B1_TERMS_VERSION`, `VITE_B1_PRIVACY_VERSION`, `VITE_B1_TERMS_URL`, `VITE_B1_PRIVACY_URL` for the private preview. |
| Runtime and qualification | Existing Core remains health-only for this rollout; no auth activation/restart or mail-worker deployment reported. | Apply account migration explicitly, run independent mail worker and notification intake, enable auth only in private staging after preflight, rebuild preview, perform revision-bound live tests and record results. Public activation remains gated on [B1 validation](../../../core/B1-validation.md#owner-staging-qualification-1202) and launch policy. |

### Deferred security hardening: MongoDB runtime identities (2026-12-28)

During the owner-operated Coolify setup, a read-only connection-status check
showed that Core uses the MongoDB server-wide `root` role. A separate
database-scoped mail-worker identity was created, but the owner reported that
the worker configuration temporarily reuses Core's existing database
credentials. The owner deferred the credential separation as a security
improvement. This is a temporary private-setup exception, not evidence that
the deployment meets the least-privilege or public-launch qualification gates.

Outstanding work before public rollout:

- Provision and verify a non-administrative Core runtime identity scoped to the
  production database and its required operations.
- Switch the mail worker to its separate database-scoped identity; verify the
  worker's index checks, delivery, recovery and account-maintenance operations.
- Give the SNS/SQS consumer its own restricted identity for index metadata
  reads and suppression/outbox writes. Keep migration-only index-management
  credentials separate from all continuously running services.
- Back up the database, switch the runtime URIs securely without changing the
  database, TLS or replica-set contract, and verify readiness, mail processing,
  gameplay persistence and denial of administrative operations. Rehearse
  rollback before retiring or rotating the formerly shared credentials.
- Record nonsecret verification results in [#1220](https://github.com/mr-exception/salimon/issues/1220)
  and the [B1 qualification record](../../../core/B1-validation.md#owner-staging-qualification-1202).
  Do not treat this deferral as a waiver of those requirements.

### AWS region contract

The owner selected `us-east-1` instead of the earlier Frankfurt setup. `AWS_REGION`
is a runtime setting shared by the Core API, mail worker and SNS intake;
`eu-central-1` is the backward-compatible default only when absent, and
`us-east-1` is the other supported region. Invalid explicit values fail closed;
the exact configured SNS topic ARN and regional HTTPS signing certificate host
must match the selected region. The same region must host the SES identity,
configuration set and SNS topic. This does not change the fixed sender address
or grant additional regions by inference. The SQS consumer requires its queue in
the same region.

The operational handoff is authoritative for subsequent Codex sessions: start
with the remaining actions above and the linked issue, use mock providers for
cloud development, and update this status only from owner reports or recorded
nonsecret live evidence. Do not request credentials in chat, issues or PRs.

## Proposed runtime configuration contract

The original proposed variable table is historical context, **not an environment reference**. For actual names, constraints and process-specific configuration, use the [Core B1 runbook](../../../core/B1-validation.md), [runtime validation](../../../core/src/auth/runtime-config.ts), and [local example](../../../core/.env.example). Never populate a deployment from the proposed names.

The original proposed variable table is retained in [the previous revision](https://github.com/mr-exception/salimon/blob/76d7a51f994855069481b9ef6dd4045db6507f81/docs/architecture/backend/backend-b1-configuration.md#proposed-runtime-configuration-contract).

Signing keys and other application-generated secrets need not be supplied manually by the owner if an authorized deployment operator can generate and inject them securely. Validate configuration at startup; production must fail closed if required security configuration is absent. Mock providers must not silently activate in production. Keep staging and production credentials and databases separate.

## Deployed account operations

[Core B1 validation](../../../core/B1-validation.md#operations-and-staging-handoff-1064)
owns the startup order and staging tests for the auth API, mail worker,
SNS consumer and explicit account migration. Use separate database
identities for each process against the same isolated staging database.
Give the migration identity index-management privileges and keep it out of
the running services, unless Core adds its own indexes with
[`AUTO_MIGRATE_INDEXES=true`](private-launch-hosting.md#database-indexes) ([#1486](https://github.com/mr-exception/salimon/issues/1486)).
Then Core's identity needs `readWrite` on its one database. Restrict the SNS consumer to index metadata reads and
suppression/outbox writes. The live Core needs `find` and `changeStream` on
`accounts` and `sessions` for [live access](backend-authentication.md#live-access-of-connected-players-1470). `readWrite` includes both. Give SES permissions only to the mail worker.
Provision shared mail and abuse keys where the runbook requires them.

For the private launch the owner chose one Core application that also runs the
mail worker and the queue consumer ([#1382](https://github.com/mr-exception/salimon/issues/1382)).
Its one AWS identity may only send as the approved sender and use the one queue.
The [hosting guide](private-launch-hosting.md#mail) has the policy, the move and
the way back. The separate identities above stay the target for the split.

## Validation before real-user rollout

- SES: verify DNS and regional sending approval; send controlled test emails; exercise retries, bounce and complaint handling; configure quota and billing alerts.
- Google: test login, registration, explicit linking, invalid state/nonce and redirect rejection.
- Turnstile: exercise success, failure and replay protection with server-side validation.
- MongoDB: test unique indexes, transactions, backup/restore and readiness.
- Coolify: verify HTTPS, health/readiness endpoints, restricted Swagger, secret redaction, independent client availability and rollback.
- Record configuration status and nonsecret identifiers only; never record actual secret values.

No real external service setup is required to begin backend coding. Public registration is gated on successful staging validation and approved policies. The private account preview is available separately. Mandatory online gameplay authentication remains gated by B8.

## Private account preview

The client includes an opt-in `/account-preview` entry point. Without
`VITE_B1_PREVIEW_API_ORIGIN` that address opens the game's sign-in like any other.
Use an exact HTTPS Core origin and a private client origin authorized in Core.
The preview never admits a player to the world. It displays account and
gameplay eligibility from Core.

To expose registration, provide the public `VITE_B1_TURNSTILE_SITE_KEY`,
`VITE_B1_TERMS_VERSION`, `VITE_B1_PRIVACY_VERSION`, `VITE_B1_TERMS_URL`, and
`VITE_B1_PRIVACY_URL`. The versions must match Core and the client's own
[policy pages](private-launch-hosting.md#policies), or the build stops. The preview and the game
share their [sign-in screens](client-migration-contract.md#sign-in-screens-1402).
Google opens in the same tab and returns to `/auth/google/return` in the game or
`/account-preview/google/return` in the preview. The client's host must answer
both with the client's page, as [`docker/nginx.conf`](../../../docker/nginx.conf)
does. Deploy a Core with [the same-tab return](../../../core/B1-validation.md#same-tab-google-return-1400)
before this client. Keep the existing Google callback URL, exact trusted HTTPS
origins and same-site session cookies.
Provider keys and all signing, mail and session secrets stay on Core.

For Coolify builds using [`docker/Dockerfile.client`](../../../docker/Dockerfile.client),
set all six `VITE_B1_*` preview variables above as client build-time variables.
The Dockerfile declares them before the Vite build; no backend secrets belong
in those arguments. Rebuild the client when these values change. The
Docker build also needs [Core's origin](#client-build-for-online-play).

The isolated browser check is `npm run test:browser:accounts` in `client`. It
builds Core and the client with fixture settings and needs the standard
disposable Core Mongo replica. The nightly Core run includes it.
The script generates local TLS and signing material and replaces only provider
responses. `PLAYWRIGHT_CHROMIUM_EXECUTABLE`, `PREVIEW_CAPTURE_PATH` and
`CAPTURE_DIR`, a folder for pictures of every screen, are optional. No staged or public provider is used.

## Client build for online play

The [hosting guide](private-launch-hosting.md) lists the steps for the private launch.

The client is the online game at every address ([#1219](https://github.com/mr-exception/salimon/issues/1219)). It needs
`VITE_ONLINE_API_ORIGIN` when it is built: the exact HTTPS origin of a Core with `GAMEPLAY_ENABLED=true`. The Docker
build stops without it, so a deployment that lacks it leaves the running client in place. A plain `npm run build`
without it makes a client that says it has no game server. This setting is separate from `VITE_B1_PREVIEW_API_ORIGIN`.
Registration uses the other five `VITE_B1_*` variables above.

The client's own origin must be in Core's allowed origins. The session cookies
are `SameSite=Strict`, so the client and Core must share one site, such as
`salimon.net` and `core.salimon.net`.

The local game is only a development and test build: `npm run dev:offline`, or `npm run build:offline` for
`.offline-fixture/`. Never deploy it as the current client. To return players to the former local game, deploy the last
client revision before the cutover. Their saves are still in their browsers. See the
[rollback steps](client-migration-contract.md#rollback).
