---
title: "Back up Core and check the backup"
domain: "architecture/backend"
status: implementation-record
---

# Back up Core and check the backup

Two scripts for the owner ([#1413](https://github.com/mr-exception/salimon/issues/1413)). [`backup.sh`](../../../core/scripts/backup.sh) copies the MongoDB server of Core into one file while the
game runs. [`restore-check.sh`](../../../core/scripts/restore-check.sh) restores that file into a new, disposable MongoDB, lets Core check it and removes it again. Neither changes the
database of the game, stops an application or deletes a backup. A backup that was never checked is only a hope, so run both.

## Not decided yet

The owner decides these. The scripts set none of them, and nothing here is a promise about data loss or downtime:

- How often to back up, how many backups to keep and for how long. Old ones also hold the data of deleted accounts, so the [Privacy Policy](private-launch-hosting.md#policies) has to fit.
- Where the second copy is, who may open it and how it is encrypted.
- How much play may be lost, and how long a return may take.
- Who may approve a restore for real players.

## What a backup holds

`mongodump --oplog` reads the whole server and also records every change that happens meanwhile. Restored together they are the server **at the moment when the backup ended**, across all
collections and with whole transactions. [MongoDB offers this only for a whole replica set](https://www.mongodb.com/docs/database-tools/mongodump/), not for one database. A copy of a single database while the game runs mixes different moments. That is why these limits exist:

- The file holds **every database on that server**, and its MongoDB users with their password hashes. A server only for Core keeps it small.
- It needs a replica set, which Core needs anyway. A sharded cluster is not supported.
- Some commands meanwhile make the backup fail, such as renaming a collection or changing a MongoDB user. Core never does that. Do not run a migration meanwhile.
- The log of MongoDB must reach back over the duration of the backup. If it does not, the backup fails.
- Play after the end of the backup is not in it.
- Secrets are not in it. Keep the keys of Core in your password manager: without `MAIL_PAYLOAD_KEY` waiting mail cannot be opened, and without the sign-in keys everybody has to sign in again.

## Prepare once

You need a shell on the server, with Docker, Bash and the usual GNU tools. The MongoDB tools come from the image `mongo:8.0`. The tools, the server and the place
of a restore need the same major version. For another one set `BACKUP_TOOLS_IMAGE`, for example to `mongo:7.0`, for both scripts.

1. Copy both scripts from the repository, at the commit of the deployed Core, for example to `/root/salimon`.
2. Create a user that can only make backups. Open `mongosh` on the server as its administrator:

   ```js
   use admin
   db.createUser({ user: 'core_backup', pwd: passwordPrompt(), roles: ['backup'] })
   ```

3. Write the address to `/root/salimon/backup.yaml`, as one line, and run `chmod 600` on it. Use an editor, so that the password does not get into the history of the shell. Special characters
   in the password need [percent encoding](https://www.mongodb.com/docs/manual/reference/connection-string/).

   ```yaml
   uri: mongodb://core_backup:PASSWORD@HOST:27017/?replicaSet=rs0&tls=true&authSource=admin
   ```

   `HOST` is the name that the replica set itself uses. If the server has a certificate of its own authority, pass that authority's file with `--ca` and add `&tlsCAFile=/run/backup/ca.pem`
   to the address.
4. Create a private folder: `mkdir -m 700 /root/salimon/backups`. It needs room for a backup, and the check needs room for the whole restored server.

## Make a backup

```sh
bash backup.sh --config backup.yaml --network coolify --database salimon_private --output backups
```

`--network` is the Docker network in which `HOST` answers. Leave it out for a public name.

It writes `salimon-<time>.archive.gz` and a `.manifest` with the time, size and SHA-256 checksum. Keep both together. On any fault the script ends with an exit code other than 0, says why, and leaves no
half file. It never prints the address or the password.

To run it on a schedule, put the same line into `cron` or a Coolify scheduled task that runs on the server itself. Nothing does so yet. Let the schedule tell you when it fails, and watch the free space, because nothing removes old
backups.

**Keep it safe.** The file has e-mail addresses, password hashes, sessions and everybody's progress, and it is **not encrypted**. Copy it only encrypted, for example with `age` or `gpg`, to a place other than this
server, and keep the key apart from it. Never put it into the repository, an issue or a chat.

## Check a backup

```sh
bash restore-check.sh --archive backups/salimon-2026-12-28T200000Z.archive.gz --target salimon-restore-december --core-image IMAGE
```

`IMAGE` is the image of the running Core. `docker ps` shows its name. Use that same version, because another one can expect other indexes.

The script makes a new MongoDB with the name that you give and removes it at the end. **It cannot reach the real database:**

- It takes a name, never an address. The name must start with `salimon-restore-`, and no container or network may have it already.
- The new server is in a Docker network without a way out and has no open port. So the check can neither send mail nor reach a provider or another server.
- Core gets none of its real settings: no keys, no mail roles, no AWS.

| Step | What must be true |
| --- | --- |
| File | Size and checksum match the manifest |
| Restore | MongoDB reads the whole file and all recorded changes |
| Collections and indexes | Everything that this version of Core needs is there |
| Records | Accounts, sign-in identities, names, characters, ships, pods, operations and receipts belong together |
| Checkpoint | The newest checkpoint of the world matches its checksums and the operations beside it |
| World | Core opens the world one second after the backup, reports ready and saves it again |

The last line starts with `ok` and names the time of the backup. Only then is it a good backup.

| Message | What to do |
| --- | --- |
| `does not match its checksum`, `cut off or changed` | Copy the file again from its source, or use an older backup |
| `cannot be restored` | The file was damaged when it was written, or the tools have another version. Make a new backup |
| `Not a complete backup of this database` | `--database` was wrong, or the game had not started yet |
| `The indexes are not those of this version` | Use the Core image that ran at the time of the backup. Otherwise run the [migrations](private-launch-hosting.md#2-deploy-core-without-the-game) on the real server and back up again |
| `The newest checkpoint of the world is damaged`, `Core cannot open the world` | Keep this backup, check an older one, and look into it before you need it |
| `exists already` | Choose another name. If an interrupted check left it, look at it first, then remove the container and network of that name |

## Before an update

1. Make a backup and check it.
2. Deploy as in the [hosting guide](private-launch-hosting.md#later).
3. Often you can go back [without a restore](client-migration-contract.md#rollback). Try that first, because a restore loses all play since the backup.

## Restore for real

This is not automated, on purpose. It replaces what players did since the backup, so it needs a decision by the owner each time. The safe way never writes into the old database:

1. Stop Core, and separate mail applications if there are any. Make one more backup of the current state, even a damaged one.
2. Check the backup that you want, as above.
3. Create a **new, empty** MongoDB server with a replica set. Do not reuse the old one, and compare the names twice. Restore into it with
   `mongorestore --archive --gzip --oplogReplay --stopOnError`, as a user with a
   [role of its own for `anyAction` on `anyResource`](https://www.mongodb.com/docs/database-tools/mongorestore/mongorestore-behavior-access-usage/), because replaying changes needs all rights. Remove that user afterwards.
   Never use `--drop`. The backup brings the MongoDB users of the old server with it.
4. Set `MONGODB_URI` of Core to the new server and start Core. The backup must be younger than `simulation.tickDebt`, three days in the proposed settings, or Core
   [needs a higher limit](private-launch-hosting.md#when-it-does-not-start) for this start.
5. Look at `/api/v1/health/ready`, sign in and look at a character. Mail that was waiting at the time of the backup can go out a second time. Expired mail does not.
6. Accounts deleted since the backup are back. Delete them again.
7. Keep the old server until everything has worked for a few days. To go back, set `MONGODB_URI` to it again.

These steps for a real server were not tested. Rehearse them on a second server before you need them.

## What was tested

On 2026-12-28 with `npm run test:backup`, the real Core image and MongoDB 8.0 in containers on one cloud machine:

- A backup while Core ran with two characters and another program changed records in transactions. The world went on without a failed checkpoint, and the restored records were from one moment.
- A backup over TLS with a password, by a user with only the role `backup`. Every record and index of the restored database was the same as in the source, and the source had not changed.
- Refused, each with its reason: cut, changed and foreign archives, a missing database, a wrong password, a readable address file, and existing or unclear targets. No secret was in the output, and nothing was left behind.

The backup took 1.1 s and its file had 1.3 MB. The check took 7 s. A real server with more data and a slower disk takes longer. These are observations, not targets.

Not tested: Coolify, the owner's server, a large database and a failure of the replica set during a backup. That stays with [#1220](https://github.com/mr-exception/salimon/issues/1220).
