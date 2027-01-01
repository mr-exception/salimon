#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
export CORE_STAGING_IMAGE=example.invalid/salimon-core:fixture
export CORE_STAGING_API_URL=https://staging-core.example.invalid
export CORE_STAGING_CLIENT_URL=https://staging-client.example.invalid
export CORE_STAGING_MONGODB_URI='mongodb://fixture:placeholder@db.example.invalid/?replicaSet=fixture&tls=true'
export CORE_STAGING_MONGODB_DATABASE=salimon_staging_fixture
export CORE_STAGING_WORKER_MONGODB_URI='mongodb://worker:placeholder@db.example.invalid/?replicaSet=fixture&tls=true'
export CORE_STAGING_SNS_MONGODB_URI='mongodb://notification:placeholder@db.example.invalid/?replicaSet=fixture&tls=true'
export CORE_STAGING_MIGRATION_URI='mongodb://migrator:placeholder@db.example.invalid/?replicaSet=fixture&tls=true'
export AWS_ACCESS_KEY_ID=fixture
export AWS_SECRET_ACCESS_KEY=fixture
export AWS_SESSION_TOKEN=fixture
export CORE_STAGING_SQS_ACCESS_KEY_ID=queue-fixture
export CORE_STAGING_SQS_SECRET_ACCESS_KEY=queue-fixture
export CORE_STAGING_SQS_SESSION_TOKEN=queue-fixture
export SES_SNS_TOPIC_ARN=arn:aws:sns:us-east-1:123456789012:fixture
export SES_SQS_QUEUE_URL=https://sqs.us-east-1.amazonaws.com/123456789012/salimon-ses-events-queue
unset AWS_REGION

compose=(docker compose --env-file /dev/null -f compose.staging.yml)
"${compose[@]}" config --format json | node --input-type=commonjs -e '
  const assert = require("node:assert/strict")
  const { loadConfig } = require("./dist/config")
  const { services, volumes } = JSON.parse(require("node:fs").readFileSync(0, "utf8"))
  assert.deepEqual(Object.keys(services), ["core"])
  assert.equal(volumes, undefined)
  const core = services.core
  assert.equal(core.image, process.env.CORE_STAGING_IMAGE)
  assert.equal(core.environment.AUTH_ENABLED, "false")
  assert.equal(core.environment.GAMEPLAY_ENABLED, "false")
  assert.equal(core.restart, "unless-stopped")
  assert.equal(core.environment.AWS_REGION, "eu-central-1")
  assert.deepEqual(core.expose, ["3000"])
  assert.equal(core.ports, undefined)
  assert.ok(core.healthcheck.test.join(" ").includes("/api/v1/health/ready"))
  const config = loadConfig(core.environment)
  assert.equal(config.mode, "production")
  assert.equal(config.openApi, false)
  assert.equal(config.autoMigrateIndexes, false)
  assert.equal(config.apiPublicUrl, process.env.CORE_STAGING_API_URL)
  assert.deepEqual(config.corsOrigins, [process.env.CORE_STAGING_CLIENT_URL])
  assert.equal(config.mongodbDatabase, process.env.CORE_STAGING_MONGODB_DATABASE)
'
export AWS_REGION=us-east-1
"${compose[@]}" --profile auth-mail --profile operations config --format json | node --input-type=commonjs -e '
  const assert = require("node:assert/strict")
  const { loadConfig } = require("./dist/config")
  const { services, volumes } = JSON.parse(require("node:fs").readFileSync(0, "utf8"))
  assert.equal(volumes, undefined)
  const { core, "mail-worker": worker, "mail-sns": sns, "account-migrate": migration } = services
  for (const [name, script] of [["character-migrate", "characters/migrate"], ["universe-migrate", "universe/baseline"], ["starter-world-migrate", "world/migrate-starter"]]) {
    assert.deepEqual(services[name].command, ["node", `dist/${script}.js`])
    assert.deepEqual(services[name].environment, migration.environment)
  }
  assert.deepEqual(worker.command, ["node", "dist/mail/main.js", "worker"])
  assert.deepEqual(sns.command, ["node", "dist/mail/main.js", "sns"])
  assert.deepEqual(migration.command, ["node", "dist/accounts/migrate.js"])
  const [http, delivery, notification, migrate] = [core, worker, sns, migration].map(service => {
    assert.equal(service.ports, undefined)
    assert.equal(service.image, process.env.CORE_STAGING_IMAGE)
    return loadConfig(service.environment)
  })
  assert.equal(new Set([http, delivery, notification, migrate].map(config => config.mongodbDatabase)).size, 1)
  assert.equal(new Set([http, delivery, notification, migrate].map(config => config.mongodbUri)).size, 4)
  assert.equal(worker.environment.AWS_ACCESS_KEY_ID, "fixture")
  for (const service of [core, worker, sns]) assert.equal(service.environment.AWS_REGION, "us-east-1")
  assert.equal(migration.environment.AWS_REGION, undefined)
  // In split mode Core gets no AWS credentials.
  for (const service of [core, sns, migration]) {
    assert(!service.environment.AWS_ACCESS_KEY_ID)
    assert(!service.environment.AWS_SECRET_ACCESS_KEY)
  }
  assert.equal(sns.stdin_open, true)
  assert.equal(sns.environment.AUTH_ABUSE_KEY, undefined)
  assert.equal(services["mail-events"], undefined)
'
"${compose[@]}" --profile auth-mail --profile mail-events config --format json | node --input-type=commonjs -e '
  const assert = require("node:assert/strict")
  const { loadConfig } = require("./dist/config")
  const { isMailTopic } = require("./dist/mail/sns")
  const { isMailQueueUrl } = require("./dist/mail/sqs")
  const { services } = JSON.parse(require("node:fs").readFileSync(0, "utf8"))
  const { core, "mail-worker": worker, "mail-events": events } = services
  assert.deepEqual(events.command, ["node", "dist/mail/main.js", "sqs"])
  assert.equal(events.image, process.env.CORE_STAGING_IMAGE)
  assert.equal(events.ports, undefined)
  assert.equal(events.expose, undefined)
  assert.equal(events.restart, "unless-stopped")
  assert.equal(events.stop_grace_period, "1m0s")
  const { environment } = events
  assert.equal(loadConfig(environment).mongodbUri, process.env.CORE_STAGING_SNS_MONGODB_URI)
  assert.equal(environment.MAIL_PROVIDER, "ses")
  assert.equal(environment.AWS_REGION, "us-east-1")
  assert.equal(environment.AUTH_ABUSE_KEY, undefined)
  assert.equal(isMailTopic(environment.SES_SNS_TOPIC_ARN, environment.AWS_REGION), true)
  assert.equal(isMailQueueUrl(environment.SES_SQS_QUEUE_URL, environment.AWS_REGION), true)
  assert.equal(isMailQueueUrl(environment.SES_SQS_QUEUE_URL, "eu-central-1"), false)
  for (const name of ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN"]) {
    assert.equal(environment[name], "queue-fixture")
    assert.equal(worker.environment[name], "fixture")
    assert.equal(core.environment[name], "")
  }
  assert.equal(worker.environment.SES_SQS_QUEUE_URL, undefined)
  const { loadEmbeddedMailConfig } = require("./dist/mail/embedded")
  assert.deepEqual(loadEmbeddedMailConfig(core.environment, loadConfig(core.environment)), {})
'
# One application: Core runs both roles with its own identity, and the services for them refuse the same environment.
single=(env AUTH_ENABLED=true MAIL_WORKER_EMBEDDED=true MAIL_EVENTS_EMBEDDED=true SES_CONFIGURATION_SET=fixture
  MAIL_PAYLOAD_KEY="$(printf %032d 1 | base64)" MAIL_SUPPRESSION_KEY="$(printf %032d 2 | base64)" AUTH_ABUSE_KEY="$(printf %032d 3 | base64)"
  CORE_STAGING_MAIL_ACCESS_KEY_ID=mail-fixture CORE_STAGING_MAIL_SECRET_ACCESS_KEY=mail-fixture CORE_STAGING_MAIL_SESSION_TOKEN=mail-fixture)
"${single[@]}" "${compose[@]}" config --format json | node --input-type=commonjs -e '
  const assert = require("node:assert/strict")
  const { loadConfig } = require("./dist/config")
  const { loadEmbeddedMailConfig } = require("./dist/mail/embedded")
  const { services } = JSON.parse(require("node:fs").readFileSync(0, "utf8"))
  assert.deepEqual(Object.keys(services), ["core"])
  const { core } = services
  const { worker, sqs } = loadEmbeddedMailConfig(core.environment, loadConfig(core.environment))
  assert.deepEqual([worker.mode, worker.region, worker.configurationSet], ["ses", "us-east-1", "fixture"])
  assert.equal(sqs.queueUrl, process.env.SES_SQS_QUEUE_URL)
  for (const name of ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN"]) assert.equal(core.environment[name], "mail-fixture")
  assert.equal(core.stop_grace_period, "1m0s")
  assert.deepEqual([core.ports, core.expose, core.command ?? null], [undefined, ["3000"], null])
'
"${single[@]}" "${compose[@]}" --profile auth-mail --profile mail-events config --format json | node --input-type=commonjs -e '
  const assert = require("node:assert/strict")
  const { spawnSync } = require("node:child_process")
  const { services } = JSON.parse(require("node:fs").readFileSync(0, "utf8"))
  for (const [name, variable] of [["mail-worker", "MAIL_WORKER_EMBEDDED"], ["mail-events", "MAIL_EVENTS_EMBEDDED"]]) {
    const { command, environment } = services[name]
    const { status, stderr } = spawnSync(command[0], command.slice(1), { env: { PATH: process.env.PATH, ...environment }, encoding: "utf8" })
    assert.equal(status, 1)
    assert.equal(JSON.parse(stderr).variable, variable)
  }
'
env -u SES_SQS_QUEUE_URL "${compose[@]}" --profile mail-events config --format json | node --input-type=commonjs -e '
  const { isMailQueueUrl } = require("./dist/mail/sqs")
  const { services } = JSON.parse(require("node:fs").readFileSync(0, "utf8"))
  const { SES_SQS_QUEUE_URL: url, AWS_REGION: region } = services["mail-events"].environment
  require("node:assert/strict").equal(isMailQueueUrl(url, region), false)
'
AUTO_MIGRATE_INDEXES=true "${compose[@]}" --profile operations config --format json | node --input-type=commonjs -e '
  const assert = require("node:assert/strict")
  const { loadConfig } = require("./dist/config")
  const { services } = JSON.parse(require("node:fs").readFileSync(0, "utf8"))
  assert.equal(loadConfig(services.core.environment).autoMigrateIndexes, true)
  assert.equal(services["account-migrate"].environment.AUTO_MIGRATE_INDEXES, undefined)
'
GAMEPLAY_ENABLED=true AUTH_ENABLED=true GAMEPLAY_TRANSFER_KEY="$(printf %032d 0 | base64)" \
  GAMEPLAY_SETTINGS="$(tr -d '\n' < gameplay-settings.example.json)" "${compose[@]}" config --format json | node --input-type=commonjs -e '
  const { loadGameplayRuntimeConfig } = require("./dist/online/runtime-config")
  const { services } = JSON.parse(require("node:fs").readFileSync(0, "utf8"))
  require("node:assert/strict").equal(loadGameplayRuntimeConfig(services.core.environment).settings.visibility.distanceM, 100)
'
for variable in CORE_STAGING_IMAGE CORE_STAGING_API_URL CORE_STAGING_CLIENT_URL CORE_STAGING_MONGODB_URI CORE_STAGING_MONGODB_DATABASE; do
  if env -u "$variable" "${compose[@]}" config --quiet >/dev/null 2>&1; then
    printf 'Compose accepted missing %s\n' "$variable" >&2
    exit 1
  fi
done
printf 'Staging Compose contract passed\n'
