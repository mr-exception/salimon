#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
export CORE_STAGING_IMAGE=example.invalid/salimon-core:fixture
export CORE_STAGING_API_URL=https://staging-core.example.invalid
export CORE_STAGING_CLIENT_URL=https://staging-client.example.invalid
export CORE_STAGING_MONGODB_URI='mongodb://fixture:placeholder@db.example.invalid/?replicaSet=fixture&tls=true'
export CORE_STAGING_MONGODB_DATABASE=salimon_staging_fixture

compose=(docker compose --env-file /dev/null -f compose.staging.yml)
"${compose[@]}" config --format json | node --input-type=commonjs -e '
  const assert = require("node:assert/strict")
  const { loadConfig } = require("./dist/config")
  const { services, volumes } = JSON.parse(require("node:fs").readFileSync(0, "utf8"))
  assert.deepEqual(Object.keys(services), ["core"])
  assert.equal(volumes, undefined)
  const core = services.core
  assert.equal(core.image, process.env.CORE_STAGING_IMAGE)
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
for variable in CORE_STAGING_IMAGE CORE_STAGING_API_URL CORE_STAGING_CLIENT_URL CORE_STAGING_MONGODB_URI CORE_STAGING_MONGODB_DATABASE; do
  if env -u "$variable" "${compose[@]}" config --quiet >/dev/null 2>&1; then
    printf 'Compose accepted missing %s\n' "$variable" >&2
    exit 1
  fi
done
printf 'Staging Compose contract passed\n'
