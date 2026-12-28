#!/usr/bin/env bash
# Back up the MongoDB server of Core while Core runs. It only reads from the server.
# Guide: docs/architecture/backend/backup-and-restore.md
set -euo pipefail
umask 077

usage() {
  cat >&2 <<'TEXT'
Usage: backup.sh --config FILE --database NAME --output FOLDER [--network NAME] [--ca FILE]
  --config    A file with one line, `uri: mongodb://…`, that only you can read
  --database  The database of Core. The backup fails if it is not on the server
  --output    An existing private folder for the backup
  --network   The Docker network where the server answers
  --ca        The certificate authority of the server. The address then needs tlsCAFile=/run/backup/ca.pem
TEXT
  exit 2
}
fail() { echo "failed  $*" >&2; exit 1; }

config='' database='' output='' network='' ca=''
while (($#)); do
  (($# >= 2)) || usage
  case $1 in
    --config) config=$2 ;; --database) database=$2 ;; --output) output=$2 ;; --network) network=$2 ;; --ca) ca=$2 ;;
    *) usage ;;
  esac
  shift 2
done
[[ $config && $output && $database =~ ^[a-zA-Z][a-zA-Z0-9_-]{0,62}$ ]] || usage
[[ -f $config && -r $config ]] || fail 'The --config file cannot be read'
[[ $(stat -Lc %a "$config") =~ 00$ ]] || fail 'Others can read the --config file. Run: chmod 600 on it'
[[ -z $ca || -f $ca ]] || fail 'The --ca file does not exist'
[[ -d $output && -w $output ]] || fail 'The --output folder does not exist or cannot be written'

image=${BACKUP_TOOLS_IMAGE:-mongo:8.0}
started=$(date -u +%Y-%m-%dT%H:%M:%SZ) began=$SECONDS
name=salimon-${started//:/}
partial=$output/$name.partial archive=$output/$name.archive.gz manifest=$output/$name.manifest
[[ ! -e $partial && ! -e $archive && ! -e $manifest ]] || fail 'A backup with this name exists already'
log=$(mktemp)
container=salimon-backup-$$-$RANDOM
trap 'docker rm --force "$container" >/dev/null 2>&1 || true; rm -f "$log" "$partial"' EXIT

options=(--rm --name "$container" --volume "$(realpath "$config"):/run/backup/config.yaml:ro" --entrypoint mongodump)
[[ -z $network ]] || options+=(--network "$network")
[[ -z $ca ]] || options+=(--volume "$(realpath "$ca"):/run/backup/ca.pem:ro")
# `--oplog` also records what changes meanwhile, so the restored data are those of one moment: the end of the backup.
if ! docker run "${options[@]}" "$image" --config /run/backup/config.yaml --oplog --archive --gzip >"$partial" 2>"$log"; then
  # The tool names servers and collections, but an address can hold a password.
  sed -E 's#mongodb(\+srv)?://[^ ]*#(address)#g' "$log" | grep -iE 'fail|error|denied|unauthorized|no space' | tail -3 >&2 || true
  fail 'The backup is incomplete and was removed'
fi
for collection in accounts characters simulation_checkpoint_heads; do
  grep -qF "done dumping \`$database.$collection\`" "$log" || fail "The server has no collection $database.$collection. The backup was removed. Check --database"
done
grep -q 'oplog entr' "$log" || fail 'The backup has no record of the changes made meanwhile, so it was removed'
gzip -t "$partial" || fail 'The backup cannot be read back, so it was removed'

bytes=$(stat -c %s "$partial")
sha256=$(sha256sum "$partial" | cut -d' ' -f1)
finished=$(date -u +%Y-%m-%dT%H:%M:%SZ)
sync "$partial"
mv --no-clobber "$partial" "$archive"
printf '%s\n' format=1 "archive=$name.archive.gz" "bytes=$bytes" "sha256=$sha256" "database=$database" "started=$started" "finished=$finished" "tools=$image" >"$manifest"
echo "ok      $archive"
echo "        $bytes bytes in $((SECONDS - began)) s. Next: restore-check.sh --archive $archive"
