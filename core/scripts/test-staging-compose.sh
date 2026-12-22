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
  assert.equal(core.environment.AWS_REGION, "eu-central-1")
  assert.deepEqual(core.expose, ["3000"])
  assert.equal(core.ports, undefined)
  assert.ok(core.healthcheck.test.join(" ").includes("/api/v1/health/ready"))
  const config = loadConfig(core.environment)
  assert.equal(config.mode, "production")
  assert.equal(config.openApi, false)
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
  for (const service of [core, sns, migration]) {
    assert.equal(service.environment.AWS_ACCESS_KEY_ID, undefined)
    assert.equal(service.environment.AWS_SECRET_ACCESS_KEY, undefined)
  }
  assert.equal(sns.stdin_open, true)
  assert.equal(sns.environment.AUTH_ABUSE_KEY, undefined)
'
for variable in CORE_STAGING_IMAGE CORE_STAGING_API_URL CORE_STAGING_CLIENT_URL CORE_STAGING_MONGODB_URI CORE_STAGING_MONGODB_DATABASE; do
  if env -u "$variable" "${compose[@]}" config --quiet >/dev/null 2>&1; then
    printf 'Compose accepted missing %s\n' "$variable" >&2
    exit 1
  fi
done
printf 'Staging Compose contract passed\n'
