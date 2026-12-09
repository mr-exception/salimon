#!/usr/bin/env bash
set -euo pipefail

project="salimon-core-e2e-$$"
compose=(docker compose -p "$project")
export CORE_HTTP_PORT="${CORE_HTTP_PORT:-33053}"
export CORE_MONGO_PORT="${CORE_MONGO_PORT:-37053}"
url="http://127.0.0.1:$CORE_HTTP_PORT/api/v1/health"
cleanup() { "${compose[@]}" down -v; }
trap cleanup EXIT

"${compose[@]}" up --build -d --wait --wait-timeout 120
curl --fail --silent --show-error "$url/live"
curl --fail --silent --show-error "$url/ready"

"${compose[@]}" stop mongo
test "$(curl --silent --show-error --output /dev/null --write-out '%{http_code}' "$url/ready")" = 503
curl --fail --silent --show-error "$url/live"

"${compose[@]}" up -d --wait --wait-timeout 90 mongo
curl --fail --silent --show-error --retry 10 --retry-connrefused --retry-delay 1 "$url/ready"
printf '\n'
