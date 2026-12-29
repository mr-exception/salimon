#!/usr/bin/env bash
# Restore a backup into a new, disposable MongoDB without a way out, let Core check it and remove it again.
# It takes no address of a server, so it cannot reach or change the database of the game.
# Guide: docs/architecture/backend/backup-and-restore.md
set -euo pipefail
umask 077

usage() {
  cat >&2 <<'TEXT'
Usage: restore-check.sh --archive FILE --target salimon-restore-NAME --core-image IMAGE
  --archive     A backup of backup.sh. Its .manifest has to be beside it
  --target      The name of the new server, such as salimon-restore-2026-12. Nothing with this name may exist
  --core-image  The image of the Core that made the backup
TEXT
  exit 2
}
fail() { echo "failed  $*" >&2; exit 1; }

archive='' target='' core_image=''
while (($#)); do
  (($# >= 2)) || usage
  case $1 in
    --archive) archive=$2 ;; --target) target=$2 ;; --core-image) core_image=$2 ;;
    *) usage ;;
  esac
  shift 2
done
[[ $archive && $core_image && $core_image != -* ]] || usage
[[ $target =~ ^salimon-restore-[a-z0-9-]{1,40}$ ]] || fail 'The target must be a new name that starts with salimon-restore-, never an address or an existing server'

[[ -f $archive && $archive == *.archive.gz ]] || fail 'The archive does not exist or is not a .archive.gz file'
manifest=${archive%.archive.gz}.manifest
[[ -f $manifest ]] || fail "The manifest is missing: $manifest"
field() { sed -n "s/^$1=//p" "$manifest" | head -1; }
database=$(field database)
[[ $(field format) == 1 && $database =~ ^[a-zA-Z][a-zA-Z0-9_-]{0,62}$ ]] || fail 'The manifest is not one of this backup tool'
[[ $(field archive) == "$(basename "$archive")" ]] || fail 'The manifest belongs to another archive'
[[ $(field bytes) == "$(stat -Lc %s "$archive")" ]] || fail 'The archive does not have the size that its manifest names. It is cut off or changed'
[[ $(field sha256) == "$(sha256sum "$archive" | cut -d' ' -f1)" ]] || fail 'The archive does not match its checksum. It is damaged or changed'
tools=${BACKUP_TOOLS_IMAGE:-mongo:8.0}
[[ $(field tools) == "$tools" ]] || fail "The backup was made with other MongoDB tools. Set BACKUP_TOOLS_IMAGE as for the backup"
echo 'ok      The archive matches its manifest'

docker version >/dev/null 2>&1 || fail 'Docker does not answer'
docker image inspect "$core_image" >/dev/null 2>&1 || fail 'The Core image is not on this server'
[[ -z $(docker ps --all --quiet --filter "name=^/?$target\$") && -z $(docker network ls --quiet --filter "name=^$target\$") ]] ||
  fail "$target exists already. This check only uses a server that it makes itself. Choose another name"

network='' server=''
log=$(mktemp)
# Remove only what this run made, by its own id.
cleanup() {
  [[ -z $server ]] || docker rm --force --volumes "$server" >/dev/null 2>&1 || true
  [[ -z $network ]] || docker network rm "$network" >/dev/null 2>&1 || true
  rm -f "$log"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

began=$SECONDS
# An internal network has no route out, so nothing here can send mail or reach a provider or the real database.
network=$(docker network create --internal "$target")
# Expired records stay, so that the check sees what the backup holds.
server=$(docker run --detach --name "$target" --network "$network" "$tools" \
  mongod --replSet "$target" --bind_ip_all --setParameter ttlMonitorEnabled=false)
mongo() { docker exec "$server" mongosh --quiet --eval "$1" 2>/dev/null; }
ready=''
for _ in {1..60}; do
  ready=$(mongo "try { rs.initiate({ _id: '$target', members: [{ _id: 0, host: '$target:27017' }] }) } catch {}; print(db.hello().isWritablePrimary)" | tail -1) || true
  [[ $ready != true ]] || break
  sleep 1
done
[[ $ready == true ]] || fail 'The disposable server did not start'
[[ $(mongo "print(db.adminCommand({ listDatabases: 1, nameOnly: true }).databases.filter(({ name }) => !['admin', 'config', 'local'].includes(name)).length)") == 0 ]] ||
  fail 'The disposable server is not empty'

if ! docker exec --interactive "$server" mongorestore --archive --gzip --oplogReplay --stopOnError <"$archive" >"$log" 2>&1; then
  grep -iE 'fail|error' "$log" | tail -3 >&2 || true
  fail 'The backup cannot be restored'
fi
restored=$((SECONDS - began))
echo "ok      Restored into $target in $restored s"

# Without any setting of the real Core: no sign-in keys, mail roles or providers.
docker run --rm --network "$network" --read-only "$core_image" node dist/backup-check.js "$target" "$database" >"$log" 2>&1 && passed=true || passed=''
grep -E '^(ok|failed|warning) ' "$log" || true
if [[ ! $passed ]]; then
  # Core's own records hold no secrets.
  grep -E '"level":"(warn|error)"' "$log" | tail -5 >&2 || true
  fail 'This backup did not pass'
fi
echo "ok      The backup of $(field finished) can be restored. The check took $((SECONDS - began)) s and removed its copy"
