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

The original proposed variable table is historical context, **not an environment reference**. For actual names, constraints and process-specific configuration, use the [Core B1 runbook](../../../core/B1-validation.md), [runtime validation](../../../core/src/auth/runtime-config.ts), and [local example](../../../core/.env.example). Never populate a deployment from the proposed names.

The original proposed variable table is retained in [the previous revision](https://github.com/mr-exception/salimon/blob/76d7a51f994855069481b9ef6dd4045db6507f81/docs/architecture/backend/backend-b1-configuration.md#proposed-runtime-configuration-contract).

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

No real external service setup is required to begin backend coding. Public registration is gated on successful staging validation and approved policies. The private account preview is available separately. Mandatory online gameplay authentication remains gated by B8.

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

For Coolify builds using [`docker/Dockerfile.client`](../../../docker/Dockerfile.client),
set all six `VITE_B1_*` preview variables above as client build-time variables.
The Dockerfile declares them before the Vite build; no backend secrets belong
in those arguments. Rebuild the client when these values change. Leaving the
preview API origin unset preserves the normal local client.

The isolated browser check builds Core and the preview, then runs
`node client/scripts/private-preview-smoke.cjs` against the standard disposable
Core Mongo replica. Set the preview API origin and policy links to
`https://127.0.0.1:27401` (with paths for the policy links), policy versions to
`fixture-terms` and `fixture-privacy`, and the public site key to `fixture-site`.
The script generates local TLS and signing material and replaces only provider
responses. `PLAYWRIGHT_CHROMIUM_EXECUTABLE` and `PREVIEW_CAPTURE_PATH` are
optional. No staged or public provider is used.
