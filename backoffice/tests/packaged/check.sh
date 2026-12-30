#!/usr/bin/env bash
# Builds both images, starts them with new keys and an empty database, tests them in Chromium and removes everything again.
# `--no-build` uses the images from the last run.
set -euo pipefail
cd "$(dirname "$0")"
STACK_DIR="$(mktemp -d)"; export STACK_DIR
stack=(docker compose --env-file /dev/null -p salimon-packaged -f "$PWD/compose.yml")
trap '"${stack[@]}" down -v --remove-orphans >/dev/null 2>&1; rm -rf "$STACK_DIR"' EXIT

for name in AUTH_ABUSE_KEY AUTH_CSRF_KEY AUTH_OIDC_FLOW_KEY MAIL_PAYLOAD_KEY MAIL_SUPPRESSION_KEY ADMIN_ABUSE_KEY ADMIN_CSRF_KEY ADMIN_MFA_KEY; do
  export "$name=$(openssl rand -base64 32)"
done
AUTH_JWT_PRIVATE_KEY="$(openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 2>/dev/null)"
AUTH_JWT_PUBLIC_KEYS="[[\"stack\",\"$(openssl pkey -pubout <<<"$AUTH_JWT_PRIVATE_KEY" | awk '{printf "%s\\n", $0}')\"]]"
export AUTH_JWT_PRIVATE_KEY AUTH_JWT_PUBLIC_KEYS
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=salimon-packaged -keyout "$STACK_DIR/tls.key" -out "$STACK_DIR/tls.crt" 2>/dev/null \
  -addext 'subjectAltName=DNS:core.salimon.localhost,DNS:backoffice.salimon.localhost,DNS:play.salimon.localhost,DNS:api.pwnedpasswords.com'
# Both containers read these as another user. The folder itself stays closed.
chmod 644 "$STACK_DIR/tls.key" "$STACK_DIR/tls.crt"

[ "${1:-}" = --no-build ] || "${stack[@]}" build
if ! "${stack[@]}" up -d --wait --wait-timeout 120; then
  "${stack[@]}" logs --no-color core backoffice proxy
  exit 1
fi
cd ../..
npx playwright test --config tests/packaged/playwright.config.ts --trace off
