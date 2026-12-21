---
title: "B1 — External configuration and owner handover"
domain: "architecture/backend"
status: mixed-contract
---

# B1 — External configuration and owner handover

Status: approved B1 direction; external configuration pending. No credentials belong in this document or in Git.

## Repository and rollout boundary

The owner confirmed that the backend will be initialized in `core/`, which is currently empty. Use NestJS, TypeScript, MongoDB and the existing [backend architecture](backend-architecture.md) and [persistence contract](backend-persistence-recovery.md). For new backend code, `core/` supersedes the older proposed `server/` directory. Do not initialize a second backend. Keep the existing client, its deployment and client-only gameplay operational until the explicit B8 integration milestone. B1 is backend-only.

External credentials are not a prerequisite for implementing B1. Use isolated local MongoDB, mock mail and OIDC providers, and test-only CAPTCHA configuration. Request real values from the owner only when staging or deployment needs them. Never commit secrets, paste them into issues or PRs, or expose them to client bundles. The owner should provision secrets directly into restricted Coolify environment settings or an approved secret manager.

The owner confirmed `https://core.salimon.net` as the production API origin. The staging hostname has not been selected. This records the handover only and does not enable public authentication or register any callback.

## Handover checklist

| Service | Owner-provided configuration or confirmation | Needed by |
| --- | --- | --- |
| Amazon SES v2 | AWS account access via an authorized operator; Frankfurt (eu-central-1) domain identity for salimon.net verified; production sending access approved in that region; restricted sending credentials or short-lived role access; confirmed sender noreply@salimon.net | Real email staging test |
| DNS | Ability to configure SES DKIM, SPF/custom MAIL FROM (mail.salimon.net), DMARC and core.salimon.net records in the authoritative DNS zone; confirm Route 53 if used | SES verification and deployment |
| SES events / SNS | Configuration set, SNS topic and subscription details for bounce/complaint events; validated HTTPS endpoint or equivalent authenticated consumer; confirmation of event delivery | Email reliability staging test |
| Google OAuth | Google Cloud project, Web application OAuth client ID and secret; approved consent screen and test users if required; exact authorized callback URL for each environment | Real Google sign-in staging test |
| Cloudflare Turnstile | Site key and secret key for each environment, permitted hostnames | Real anti-abuse staging test |
| MongoDB | Connection URI, database name, restricted application credentials, replica-set configuration with TLS/authentication as appropriate, backup and restore plan | Backend staging deployment |
| Coolify | Independent core service, deployment environment, secret injection access, API hostname and HTTPS routing; client service remains independent | Deployment smoke tests |
| Legal/public registration | Approved privacy policy, terms of service, policy version identifiers, minimum age policy and support contact | Public launch, not initial development |

Do not request root AWS credentials. SES sender permissions should be scoped to required sending actions and verified identity where supported; separate provisioning and runtime identities. Use short-lived credentials where practical, otherwise rotate a dedicated restricted access key. Google scopes are limited to openid, email and profile. No Google API refresh token storage is required.

## Proposed runtime configuration contract

Names below are proposed implementation defaults, not existing environment variables. Final names and validation belong in the core configuration module. A committed example environment file may contain placeholders only.

| Variable | Secret? | Purpose |
| --- | --- | --- |
| NODE_ENV, PORT | No | Runtime mode and HTTP port |
| API_PUBLIC_URL | No | Public API base URL |
| CLIENT_PUBLIC_URL, CORS_ALLOWED_ORIGINS | No | Trusted client origins and safe redirect targets |
| MONGODB_URI | Yes | MongoDB connection |
| MONGODB_DATABASE | No | Logical database |
| AUTH_JWT_PRIVATE_KEY | Yes | Access-token signing key, generated securely per environment |
| AUTH_JWT_PUBLIC_KEY, AUTH_JWT_KEY_ID | No | Verification and key rotation |
| AUTH_TOKEN_HASH_KEY | Yes | Keyed token hashing, if used by implementation |
| AUTH_ACCESS_TTL_SECONDS | No | 21600 (6 hours) |
| AUTH_REFRESH_TTL_SECONDS | No | 604800 (7 days, rolling) |
| MAIL_PROVIDER | No | ses in production; mock or local mail in development |
| AWS_REGION | No | eu-central-1 |
| AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY | Restricted / secret | Only if external runtime cannot use short-lived AWS identity |
| AWS_SESSION_TOKEN | Yes | When using temporary AWS credentials |
| SES_FROM_EMAIL, SES_FROM_NAME | No | noreply@salimon.net; Salimon |
| SES_CONFIGURATION_SET | No | SES delivery event configuration |
| SES_SNS_TOPIC_ARN | No | Allowlisted event topic |
| GOOGLE_CLIENT_ID | No | OAuth application identifier |
| GOOGLE_CLIENT_SECRET | Yes | OAuth confidential client credential |
| GOOGLE_REDIRECT_URI | No | Exact callback per environment. The production API origin is https://core.salimon.net. The staging origin and callback are still to be selected. |
| TURNSTILE_SITE_KEY | No | Future frontend site key |
| TURNSTILE_SECRET_KEY | Yes | Backend CAPTCHA verification |
| TERMS_VERSION, PRIVACY_POLICY_VERSION | No | Accepted policy versions |

Signing keys and other application-generated secrets need not be supplied manually by the owner if an authorized deployment operator can generate and inject them securely. Validate configuration at startup; production must fail closed if required security configuration is absent. Mock providers must not silently activate in production. Keep staging and production credentials and databases separate.

## Deployed account operations

[Core B1 validation](../../../core/B1-validation.md#operations-and-staging-handoff-1064)
owns the startup order and staging tests for the auth API, mail worker,
SNS consumer and explicit account migration. Use separate database
identities for each process against the same isolated staging database.
Give the migration identity index-management privileges and keep it out of
the running services. Restrict the SNS consumer to index metadata reads and
suppression/outbox writes. Give SES permissions only to the mail worker.
Provision shared mail and abuse keys where the runbook requires them.

## Validation before real-user rollout

- SES: verify DNS and regional sending approval; send controlled test emails; exercise retries, bounce and complaint handling; configure quota and billing alerts.
- Google: test login, registration, explicit linking, invalid state/nonce and redirect rejection.
- Turnstile: exercise success, failure and replay protection with server-side validation.
- MongoDB: test unique indexes, transactions, backup/restore and readiness.
- Coolify: verify HTTPS, health/readiness endpoints, restricted Swagger, secret redaction, independent client availability and rollback.
- Record configuration status and nonsecret identifiers only; never record actual secret values.

No real external service setup is required to begin backend coding. Public registration is gated on successful staging validation and approved policies. Frontend authentication remains deferred until B8.

## Private account preview

The client includes an opt-in `/account-preview` entry point. Without
`VITE_B1_PREVIEW_API_ORIGIN` it falls through to the normal local client.
Use an exact HTTPS Core origin and a private client origin authorized in Core.
The preview never admits a player to the world. It displays account and
gameplay eligibility from Core.

To expose registration, provide the public `VITE_B1_TURNSTILE_SITE_KEY`,
`VITE_B1_TERMS_VERSION`, `VITE_B1_PRIVACY_VERSION`, `VITE_B1_TERMS_URL`, and
`VITE_B1_PRIVACY_URL`. The versions must match Core. Google opens in a
separate tab, where the existing Core callback shows the result. Return to
the preview to check sign-in or complete registration or linking. Provider
keys and all signing, mail and session secrets stay on Core.

The isolated browser check builds Core and the preview, then runs
`node client/scripts/private-preview-smoke.cjs` against the standard disposable
Core Mongo replica. Set the preview API origin and policy links to
`https://127.0.0.1:27401` (with paths for the policy links), policy versions to
`fixture-terms` and `fixture-privacy`, and the public site key to `fixture-site`.
The script generates local TLS and signing material and replaces only provider
responses. `PLAYWRIGHT_CHROMIUM_EXECUTABLE` and `PREVIEW_CAPTURE_PATH` are
optional. No staged or public provider is used.
