---
title: "Hosting guide for the private launch"
domain: "architecture/backend"
status: implementation-record
---

# Hosting guide for the private launch

Steps for the owner to put Core and the online client on the existing Coolify server ([#1220](https://github.com/mr-exception/salimon/issues/1220)).
The guide assumes `https://core.salimon.net` for Core and `https://salimon.net` for the client. Replace them if yours differ, but
keep both under one domain, or browsers will not send the sign-in cookie.

[What was tested](#what-was-tested) lists what ran before this was written. No hosted server was part of that.

## 1. Prepare

- **Database.** Use a new, empty database on the current MongoDB server, for example `salimon_private`. Core's database user needs
  `readWrite` on it. A new database needs no `migrate:starter-world`, the one migration that only a backup undoes.
- **Time.** On the server, `timedatectl` must show `System clock synchronized: yes`. Outgoing UDP port 123 must be open.
  Core refuses to start the world without a trustworthy clock.
- **Proxy address.** Find the address of Coolify's proxy in the network that it shares with Core:

  ```sh
  docker inspect coolify-proxy --format '{{range $name, $net := .NetworkSettings.Networks}}{{$name}} {{$net.IPAddress}}{{"\n"}}{{end}}'
  ```

- **Secrets.** Run this in a private folder. It prints seven variables and writes `jwt-private.pem`. Keep a copy in your password manager.

  ```sh
  for name in AUTH_ABUSE_KEY AUTH_CSRF_KEY AUTH_OIDC_FLOW_KEY MAIL_PAYLOAD_KEY MAIL_SUPPRESSION_KEY GAMEPLAY_TRANSFER_KEY; do
    echo "$name=$(openssl rand -base64 32)"
  done
  openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out jwt-private.pem
  echo "AUTH_JWT_PUBLIC_KEYS=[[\"key-1\",\"$(openssl pkey -in jwt-private.pem -pubout | awk '{printf "%s\\n", $0}')\"]]"
  ```

- **Game settings.** From the repository root, print the value of `GAMEPLAY_SETTINGS` on one line, with today as the first day of the universe:

  ```sh
  tr -d '\n' < core/gameplay-settings.example.json | sed "s/\"day\": [0-9]*/\"day\": $(( $(date +%s) / 86400 ))/"
  ```

  Save the printed value. The first start stores that day in the database, and Core refuses any other day afterwards.

## 2. Deploy Core without the game

Core is one Coolify application with the Dockerfile build pack, base directory `/core` and exposed port `3000`.

1. In its settings choose **Consistent name (no rolling updates)**. Only one Core may own the world, so a second one started next to
   it during an update cannot become ready.
2. Set the health check path to `/api/v1/health/ready` and the stop grace period to 60 seconds.
3. Set the variables of the first table and deploy. Mark `AUTH_JWT_PRIVATE_KEY` as **Multiline** and the other values as **Literal**.
4. Search the application's log for `core.index_migration_completed`. It must be there for `accounts` and for `characters`. To add the indexes yourself instead, see [below](#database-indexes).

| Variable | Value |
| --- | --- |
| `API_PUBLIC_URL` | `https://core.salimon.net` |
| `CLIENT_PUBLIC_URL`, `CORS_ALLOWED_ORIGINS` | `https://salimon.net` |
| `MONGODB_URI` | The current one. It must use TLS and a password |
| `MONGODB_DATABASE` | `salimon_private` |
| `AUTO_MIGRATE_INDEXES` | `true`. Core adds [missing indexes](#database-indexes) by itself at each start |

If Core runs from [`compose.staging.yml`](../../../core/compose.staging.yml) instead, the first four values are named `CORE_STAGING_API_URL`, `CORE_STAGING_CLIENT_URL`,
`CORE_STAGING_MONGODB_URI` and `CORE_STAGING_MONGODB_DATABASE`. The file also needs `CORE_STAGING_IMAGE`. All other names are the same.

### Database indexes

A new version of Core can need indexes that the database does not have yet, and Core refuses to run without those of accounts, and with administration on also without those of staff. With `AUTO_MIGRATE_INDEXES=true` the image adds them before it
starts the clock daemon and the game. It accepts only `true` or `false`, and without the variable it is off.

- **What it changes.** It runs `migrate:accounts`, `migrate:characters`, `migrate:admin`, which is for the [Backoffice](backoffice.md) and is harmless without it, and then `migrate:universe`. They create missing collections and indexes and one marker of the schema version. They never drop, rename or change an index, and never
  touch a player's data. Existing indexes are kept, not built again. The last one also copies the worlds of the image into the [universe catalog](../../specifications/universe/universe-catalog-and-starter-pool.md#8-delivery) where they are missing, and never replaces an active catalog. It never moves the world: `migrate:starter-world` stays a command that you run yourself.
- **What it needs.** `readWrite` on the one database, which Core has anyway. In detail these are `createCollection`, `createIndex`, `find`, `insert` and `update`. It uses Core's own `MONGODB_URI`.
- **How long it takes.** Well under a second when nothing is missing. An index on a large collection takes longer, and Core is not ready meanwhile.
- **If the database does not answer**, it tries six times within about a minute and then ends the container. The restart policy starts it again.
- **If MongoDB refuses an index**, it stops at once, and neither the clock daemon nor the game starts. [The table below](#when-it-does-not-start) tells what to do. An index that was added before the failure stays and does no harm.

Make a [backup](backup-and-restore.md) before each update all the same.

**Without it.** If the running Core may not create indexes, leave the variable out or set it to `false`. Then run these commands before the new version starts, with the image of that version and a database user
who may create indexes. They print nothing on success and can run again:

```sh
node dist/accounts/migrate.js
node dist/characters/migrate.js
node dist/admin/migrate.js
node dist/universe/baseline.js
```

With `compose.staging.yml` these are `docker compose -f compose.staging.yml run --rm account-migrate`, `character-migrate`, `admin-migrate` and `universe-migrate`, with that user in `CORE_STAGING_MIGRATION_URI`.

## 3. Turn on sign-in and the game

Add these variables and deploy again.

| Variable | Value |
| --- | --- |
| `AUTH_ENABLED`, `GAMEPLAY_ENABLED` | `true` |
| `GAMEPLAY_SETTINGS`, `GAMEPLAY_TRANSFER_KEY`, the five other generated keys, `AUTH_JWT_PUBLIC_KEYS` | From step 1 |
| `AUTH_JWT_KEY_ID` | `key-1` |
| `AUTH_JWT_PRIVATE_KEY` | The contents of `jwt-private.pem` |
| `AUTH_TRUSTED_PROXY_IPS` | The proxy address from step 1 |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | From Google Cloud |
| `GOOGLE_REDIRECT_URI` | `https://core.salimon.net/api/v1/auth/google/callback`, the same in Google Cloud |
| `TURNSTILE_SECRET_KEY` | From Cloudflare. The widget must allow `salimon.net` |
| `TERMS_VERSION`, `PRIVACY_POLICY_VERSION` | `private-1` for both, the versions of the [policy pages](#policies) |
| `MAIL_PROVIDER`, `AWS_REGION` | `ses`, `us-east-1` |
| `GAMEPLAY_TIME_SERVERS` | Optional. Your time servers, separated by spaces. The default is `pool.ntp.org` |

Core needs about ten seconds to trust its clock. Then the answer to this must start with `{"status":"ready","database":"ready"`:

```sh
curl https://core.salimon.net/api/v1/health/ready
```

### Mail

Core queues mail, and two roles do the rest: the *worker* sends it and looks after password resets, account recovery, reminders and deleted accounts. The
*events* role reads bounces and complaints and blocks those addresses. Without the worker nobody receives a verification or password reset message. Testers can
start with Google meanwhile, because accounts whose address Google vouches for need no verification.

For the private launch run both inside the Core application. They need no application, domain, port or start command of their own. The start command stays the
image's own. Add these variables to Core and deploy again:

| Variable | Value |
| --- | --- |
| `MAIL_WORKER_EMBEDDED`, `MAIL_EVENTS_EMBEDDED` | `true`. Each can also be on alone |
| `SES_CONFIGURATION_SET`, `SES_SNS_TOPIC_ARN` | The names in the SES and SNS consoles |
| `SES_SQS_QUEUE_URL` | The queue from the [AWS setup](../../../core/B1-validation.md#aws-setup). Only for the events role |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | The keys of the identity below. Keep them only in Coolify and your password manager |

`MAIL_PROVIDER`, `AWS_REGION`, the keys and the database stay as they are. In `compose.staging.yml` the last two are named `CORE_STAGING_MAIL_ACCESS_KEY_ID` and
`CORE_STAGING_MAIL_SECRET_ACCESS_KEY`.

**AWS identity.** Create one IAM user for this Core with only this policy. Replace the angle brackets. It can send from this one address and read this one queue:

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Action": "ses:SendEmail",
    "Resource": [
      "arn:aws:ses:<region>:<account>:identity/salimon.net",
      "arn:aws:ses:<region>:<account>:configuration-set/<SES_CONFIGURATION_SET>"
    ],
    "Condition": {"StringEquals": {"ses:FromAddress": "noreply@salimon.net"}}
  }, {
    "Effect": "Allow",
    "Action": ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:ChangeMessageVisibility"],
    "Resource": "arn:aws:sqs:<region>:<account>:salimon-ses-events-queue"
  }]
}
```

**What you give up for now.** One process holds the sign-in keys, the database login and the AWS keys, so a break-in into Core reaches all of them. Separate
applications keep them apart. That is why the split stays available, and why the policy above must stay this small.

**Move from separate mail applications.**

1. Take a backup of the database. The move changes no data.
2. Stop the separate mail worker and queue applications in Coolify and turn off their automatic deployment. Their logs must end with `core.mail_worker_stopped`
   and `core.mail_events_stopped`.
3. Compare `MAIL_PAYLOAD_KEY`, `MAIL_SUPPRESSION_KEY`, `AUTH_ABUSE_KEY`, `MONGODB_DATABASE`, `AWS_REGION` and the SES values with Core's. They must be the same, or
   Core cannot open the mail that waits.
4. Add the variables above to Core and deploy it. It waits for no other step, because mail and events stay in the database and in the queue meanwhile.
5. Check it as below. Delete the old applications and their AWS keys only when mail has worked for a few days.

If an old worker runs by mistake, no mail is lost: each one belongs to one worker at a time, and blocking an address twice changes nothing. But it uses memory for nothing.
The commands `worker` and `sqs` refuse to start with the variables of a Core that has their role. An application with its own variables cannot know, so step 2 matters.

**Check.** The readiness address now ends with `"mail":{"worker":"running","sqs":"running"}`. `starting` turns into `running` within about 20 seconds. `degraded` names a
fault that never stops the game: [what each state means](../../../core/B1-validation.md#mail-inside-core-1384). Then request a password reset for your own account.

**Back to separate applications.** Set both variables to `false` and deploy Core first. When its log shows `core.mail_role_stopped` for both roles, start the separate
applications with the commands `node dist/mail/main.js worker` and `node dist/mail/main.js sqs`, from the same image and with the same keys. Give each its own AWS identity and
database login again, as in the [mail runbook](../../../core/B1-validation.md#operations-and-staging-handoff-1064), and remove the AWS keys from Core. Do the same when mail
needs its own server or its own limits later.

## 4. Deploy the client

Deploy the client from the same commit as Core. Set these as build variables, because they are built into the page:

| Variable | Value |
| --- | --- |
| `VITE_ONLINE_API_ORIGIN` | `https://core.salimon.net`. The build stops without it |
| `VITE_B1_TURNSTILE_SITE_KEY` | The public key of the Turnstile widget |
| `VITE_B1_TERMS_VERSION`, `VITE_B1_PRIVACY_VERSION` | `private-1` for both, the same as in Core. The build stops if the page shows another version |
| `VITE_B1_TERMS_URL` | `https://salimon.net/terms` |
| `VITE_B1_PRIVACY_URL` | `https://salimon.net/privacy` |

### Policies

The client serves the Terms of Service at `/terms` and the Privacy Policy at `/privacy`, without the game or an account. **Both texts are drafts.** Each open decision in them starts with
"To be decided". They become final only when you have approved them and had them legally reviewed. Until then, use them for private tests and do not open registration to the public.

The texts are in [`client/policies`](../../../client/policies), one file for each version. Accounts record the version that they accepted, so never change a file after real players
have accepted it. To publish a new version:

1. Copy the current file to a new name, for example `client/policies/terms/2027-02.html`, and edit the copy. Remove the draft notice only from an approved text. Keep the old file.
2. Name the new version in [`policy-pages.ts`](../../../client/scripts/policy-pages.ts) and merge.
3. Change `TERMS_VERSION` or `PRIVACY_POLICY_VERSION` on Core and the matching `VITE_B1_*_VERSION` on the client.
4. Deploy Core, then rebuild the client. Between the two, Core refuses new registrations, because the old page still sends the old version. Sign-in and play go on.

Core asks for consent only at registration. It does not ask existing players to accept a new version.

### Browser security headers

Each header has one owner, so no answer carries two values of it:

| Owner | Headers |
| --- | --- |
| Nginx in the client image | `Content-Security-Policy`, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy` on every answer of the client, errors included |
| Core | The headers of its own answers, with the stricter policy, `no-referrer` and `no-store` of its account pages |
| The HTTPS proxy (Traefik in Coolify) | Only `Strict-Transport-Security`, for both addresses |

[`security-headers.ts`](../../../client/scripts/security-headers.ts) writes the client's headers while the image is built. It takes Core's address and the Turnstile key from the build
variables above, so a new address of Core needs a rebuild. The policy allows the client's own files, that one Core over HTTPS and WSS, and Turnstile if it has a key.
Google sign-in needs no entry, because it leaves the page. The policy allows no inline scripts and no `eval`, and no site can show the client in a frame.

Do these steps by hand. **All of them are still to be done on the live server.**

1. Look for middlewares or labels in Coolify that already set one of the client's five headers, and remove them.
2. Optional trial: set the build variable `CLIENT_CSP_MODE` to `report-only` and deploy. The browser then blocks nothing and writes each violation to its console. Nothing is sent anywhere.
   Sign in, register, reset a password and play. Then remove the variable and deploy again.
3. Check the deployed client from a checkout of the same commit. The check also fails when a header appears twice:

   ```sh
   node client/scripts/check-client-headers.mjs https://salimon.net https://core.salimon.net
   ```

4. Add HSTS as a Traefik label on both services, and attach the middleware to their HTTPS routers. Start with one day:

   ```text
   traefik.http.middlewares.hsts.headers.stsSeconds=86400
   ```

   Check with `curl -sI` that both addresses send `strict-transport-security: max-age=86400` once, that HTTP redirects to HTTPS, and that the certificates renew. After some days without trouble,
   raise the value to `31536000`, one year. Do not add `includeSubDomains` or `preload`: they bind every other subdomain and need their own review.

To turn back the policy, set `CLIENT_CSP_MODE=report-only` and deploy, or deploy the previous image. To turn back HSTS, replace the label with
`traefik.http.middlewares.hsts.headers.customResponseHeaders.Strict-Transport-Security=max-age=0`. A plain `stsSeconds=0` sends no header, so browsers would keep the old value. Keep HTTPS working:
a browser forgets HSTS only after its next visit or when the time runs out. That is why it starts with one day.

**Keep it private.** Core has no invitation list. Anyone who opens the client can register, and the world has room for 16 characters in all.
Put a password on the client's address in the proxy until the public launch. Do not put one on Core, because it would block the game's own requests.

## 5. Check it

First run the [launch check](../../../core/src/launch-check.ts) in the terminal of the Core application. It then compares the client with exactly the deployed Core:

```sh
LAUNCH_CLIENT_AUTH='user:password' node dist/launch-check.js https://core.salimon.net https://salimon.net
```

`LAUNCH_CLIENT_AUTH` is the password that you put on the client. Without it the check does not look into the client. It signs nobody in, changes nothing and prints no secret, so its output can go
into the issue. It covers HTTPS, readiness, the allowed sites, sign-in, the WebSocket route through the proxy, and whether the client belongs to this Core. Each failure names the setting to
correct. If the container cannot reach its own public address, run `npm ci && npm run build` in `core/` on your computer, at the deployed commit, and then the same command there.

Then play:

1. Two people sign in on two computers, meet, and see each other move.
2. One closes the browser and returns. The character is where it was.
3. Restart the database for half a minute while someone plays. The game reports the loss. When the database is back,
   `/api/v1/health/ready` shows `"simulation":"unavailable"` and then `ready` again, without your help.
4. Make a [backup and check it](backup-and-restore.md). The check restores it into a disposable server of its own.

Record the commit, the output of the check and the results in [#1220](https://github.com/mr-exception/salimon/issues/1220).

## Automatic restart

The image starts [`hosting.js`](../../../core/src/hosting.ts), which runs Core together with its clock daemon. Core never resumes a stopped world by itself. Once the
database answers again and Core still reports `simulation: unavailable` three times in 15 seconds, or stops answering, `hosting.js` ends the container.
Docker's restart policy starts it again. Coolify needs no extra service for this. On another host, use `restart: unless-stopped`.

| Event in a test | Ready again |
| --- | --- |
| Database back after a short outage | About 20 s after its return |
| Core process killed | 31 s |
| Stopped for 2.9 days, 16 characters | On the first start |
| Stopped for 2.9 days, four planets, 32 characters, 12 ships in orbit | 17 s, on the first start |
| The same with 24 ships in orbit | On the second start, which took 4 s |

After a kill the log shows a few `core.startup_failed` lines, until the dead process's claim on the world runs out.

## Open more planets

Everything works with one planet, which holds 16 runs for the life of the database. Three more planets with 16 sites each are [approved and tested](../../specifications/universe/canonical-planet-generation.md#approved-starting-planets-2027-01-01), but closed. Opening them is your decision, and nothing opens them by itself.
Look at **Starting sites** on the Backoffice dashboard to see how many are left. Do the steps first on a copy of the database, as in [the check of a backup](backup-and-restore.md#check-a-backup).

1. Deploy a Core and a client from the same commit, both with [#1536](https://github.com/mr-exception/salimon/issues/1536). An older client shows the notice about another version to everybody.
2. Stop Core. [Make a backup and check it](backup-and-restore.md). After the first run on a new planet only this backup leads back.
3. Run `node dist/world/migrate-planets.js add` in the image of this Core, with its `MONGODB_URI` and `MONGODB_DATABASE`. It answers `migrated`, or `current` if that was done before. It refuses while a Core still runs, also for up to 30 s after one was killed.
4. In `GAMEPLAY_SETTINGS` set `simulation.regions` to `4` and start Core. Nothing changes for players yet. Check that `core.region_recovered` appears in the log for all four regions, that `core.health` shows `ready` for each, and that the **System** page of the Backoffice shows them as healthy.
5. Play for a while like this. Until now you can go back: stop Core, run the command of step 3 with `remove`, and set `simulation.regions` to `1` again.
6. Add `"startingRegions": ["starter-s000007", "starter-s000006-p01", "starter-s000006-p00", "starter-s000007-p01"]` to `GAMEPLAY_SETTINGS`, or only some of them, and restart. New runs now begin on a random one of these planets.

| To go back | What to do |
| --- | --- |
| Close a planet for new runs | Take it out of `startingRegions` and restart. Who lives there goes on playing, so the planet keeps running |
| Take the planets away, nobody began there | Step 5. The command refuses if somebody did, and changes nothing |
| Take the planets away after somebody began there | Only a [restore](backup-and-restore.md#restore-for-real) of the backup of step 2. All play since then is lost, on the first planet too |
| Deploy an older Core | It refuses a database with four planets and the setting `startingRegions`. Take the planets away first |

Limits to know before:

- **Processor.** With 32 moving players on four planets, the most that the [proposed limits](#proposed-limits) let in, one test machine used 78% of one processor core. Core can use only one core for the game. So measure your server before you raise `transport.connections`.
- **Long stops.** After a stop Core flies every ship in orbit through the missed time, one planet after the other. On the test machine this took about 0.4 s for each ship and day. Four planets can have more ships in orbit than one. If it takes longer than `simulation.clockGapMs` (20 s), the first start ends with
  `core.simulation_suspended` and the reason `clock`. Nothing is lost: what was caught up is saved, and the image restarts Core by itself. In the test the second start was ready after 4 s. For one planet alone it must stay below `simulation.leaseMs` (30 s).
- **No station and no wreck in orbit** on the three new planets.

### Open a prepared planet

Core can prepare further planets, each with 16 sites. They are checked by the program but not approved by a person, so look at each one on a copy first. Opening one is your decision. Before you start, decide whether real stars should be in the galaxy, because that order cannot be changed later: [Import real stars and planets](#import-real-stars-and-planets).

1. Once, with the migrations done: run `npm run release:universe -- <name>` in `core`. It gives the universe catalog its recipe for fictional planets, which never changes afterwards.
2. Set `"starterPool": {"prepared": 10}` in `GAMEPLAY_SETTINGS` and restart. Core prepares the planets beside the game and logs `core.starter_preparer_failed` if it cannot.
3. Run `node dist/world/migrate-planets.js prepared`. It lists the region and body of each planet that is ready.
4. Stop Core, make a backup and check it. Then run `node dist/world/migrate-planets.js open <region>`.
5. Raise `simulation.regions` by one and add the region to `startingRegions`. Start Core.

`close <region>` takes the planet away while nobody has begun there. An older Core refuses a database with such a planet. Clients get what they need from Core, but need a build with [#1554](https://github.com/mr-exception/salimon/issues/1554).

| `starterPool` | Meaning | Start with |
| --- | --- | --- |
| `open` | Starts that Core keeps ready on planets that run | Nothing. It is 10 |
| `prepared` | Starts on planets that nobody opened, each on a planet of its own | `10`, or a few on a small server. `0` turns the preparing off |
| `concurrent` | Planets that are prepared at the same time | Nothing. It is 1 |

The preparer is one thread of low priority with at most 512 MB. Its caches hold 20,000 records and 20,000 sectors. These two are fixed in the program. Watch **Universe** in the Backoffice: how many starts are ready, whether the preparer runs, and its last problem.

| To go back | What to do |
| --- | --- |
| Stop preparing | Set `prepared` to `0` and restart. Planets that are ready stay |
| Take an opened planet away, nobody began there | Stop Core and run `node dist/world/migrate-planets.js close <region>`. Lower `simulation.regions` and take the region out of `startingRegions` |
| Take it away after somebody began there | Only a [restore](backup-and-restore.md#restore-for-real) of the backup of step 4. All play since then is lost. To stop new runs there, take it out of `startingRegions` |
| Use an earlier release of the catalog | It changes no planet that runs and no run. Prepared starts of the later release become invalid and are prepared again. There is no command for it, because nothing needs it in normal operation |
| Deploy an older Core | Take opened planets away and remove `starterPool` from the settings first |

### Import real stars and planets

This is optional, and the game never waits for it. Without it the catalog has the published planets and the recipe. These steps were tested with recorded answers of the sources. **Nobody has qualified a full import from the live sources yet, and nothing here approves the use of their data.** Do this first on a copy.

1. Read the terms and the required credits of [each source](../../specifications/universe/universe-catalog-and-starter-pool.md#2-scientific-source-ingestion-and-fictional-completion). The Backoffice shows them with each layer, but the client does not show any credit yet. Decide whether that is enough before players see such data.
2. Use a machine that reaches `gea.esac.esa.int`, `exoplanetarchive.ipac.caltech.edu` and `ssd.jpl.nasa.gov` by HTTPS and the database. Core itself needs none of them.
3. Begin with a small request, such as the stars within 10 parsecs: `npm run import:universe -- run nearby-v1 --source gaia-dr3-stars-v1 --parameters '{"minimumParallaxMas":100}'`. It can be stopped at any time. The same command goes on. `status`, `retry` and `cancel` take the same name.
4. Look at **Imports** and **Records set aside** in the Backoffice. A record without a usable distance is set aside and not guessed. A new value for a body that is already published is only a proposal and changes nothing. Import the Solar System now as well.
5. Publish them: `npm run release:universe -- <name> nearby-v1 <other layers>`. Only this makes them active. The first such release also fixes the recipe for the rest of the galaxy, which keeps its invented systems away from the stars that are in it. A star that comes later is added beside them.
6. Import the planets of other stars now, because each of them joins a star of the active release. Then publish again under another name.

If a source is down, the import waits longer and longer and ends as `failed` after eight tries. Nothing active changes, and planets are still prepared from what is there.

### Check the whole way

`npm run build && npm run qualify:universe` in `core` does all of it in about three minutes on a disposable database of the [local MongoDB](../../../core/README.md): an import through an outage, ten planets with 5,000 bodies each, new runs at the same time, `kill -9`, all 64 sites used, the next planet opened, and the check of a backup. Run it on a machine like your server and compare with the [measured numbers](../../specifications/universe/universe-catalog-and-starter-pool.md#the-whole-way). It tells nothing about the live sources, the network or a server under other load.

## Watch a running Core

Core logs one `core.health` line each minute, so Coolify needs no extra service. Open **Logs** of the Core application and search for `core.health`. [Health summary](../../../core/README.md#health-summary)
explains every field.

| To know | Look at |
| --- | --- |
| Whether the API answers | `/api/v1/health/live`. No new `core.health` line for some minutes also means that the process is stuck or gone |
| Whether the world runs | `simulation.ready`, then `ticksPerSecond` (60) and `lagTicks` (near 0) |
| Whether progress is saved | `checkpointAgeMs` (mostly below 6,000) and `newCheckpointFailures` (0) |
| Whether the database answers | `database`. If the world stopped but this says `ready`, read `reason` |
| Whether mail goes out | `mail`. A fault here never stops the game |
| Whether the server is too small | `eventLoopPercent` and `cpuPercent` for the processor. `container.memoryBytes` for memory, against `memoryLimitBytes` or the size of the server |

If you want alerts, start with these. They are suggestions, not measured limits:

- Coolify's own notifications for a container that stops or becomes unhealthy.
- An outside check of `/api/v1/health/ready` every minute, with an alert after three failures in a row.
- When you read the log by hand, search for `"degraded"`. One such line can be a short fault. Several in a row need you.
- Compare `process.rssBytes` of today with last week. Steady growth without more players is a leak.

`HEALTH_LOG_SECONDS` changes the interval or turns the summary off with `0`. Leave it unset for one minute.

## When it does not start

Core names the reason in its log, never a secret. [Find the cause of a failure](../../../core/README.md#find-the-cause-of-a-failure) lists the records for a running game, and [phases and categories](../../../core/README.md#phases-and-categories) tells where to look when Core or the mail worker does not start.

| Log or symptom | What to do |
| --- | --- |
| `core.invalid_configuration` with a variable | Correct that variable. `AUTH_JWT_KEYRING` means that the private and public key do not match |
| `core.index_migration_retry` | The database does not answer. Core tries again by itself. Check the database if it goes on |
| `core.index_migration_failed` with an `index` and `database_index_conflict` | `collection` has another index with the same name or the same fields. Compare it with `db.<collection>.getIndexes()` in `mongosh`. Core never replaces it. Make a backup, drop only that index by hand and deploy again |
| `core.index_migration_failed` with `duplicate_key` | Two records of `collection` have a value that must be unique. Do not delete one by guess: find out first which one the game uses |
| `core.index_migration_failed` with `database_permission_denied` | Give Core's database user `readWrite` on this database, or [add the indexes yourself](#database-indexes) |
| `database_schema_outdated` | Indexes are missing. Set `AUTO_MIGRATE_INDEXES=true` or [add them yourself](#database-indexes) |
| The container restarts again and again | Stop the application in Coolify, so that it stops asking the time servers and the database. Correct the cause in the last `error` line, then deploy. The previous version also runs with the new indexes |
| `core.clock_unsynchronized` | Check the server's clock and outgoing UDP port 123 |
| `downtime_exceeds_recovery_bound` | Core was off for longer than three days. Raise `simulation.tickDebt` to the downtime in seconds times 60. Starting takes about 1 s for each day and must stay within `simulation.clockGapMs`, so after more than about two weeks raise that and `simulation.leaseMs` for this start, too. What a start has caught up is saved, so the next one has less to do. At 30 s for a single planet Core never opens the world, because its lease has then run out |
| `core.startup_failed` in phase `gameplay_setup` for more than two minutes | Another Core still runs on this database, the first day in `GAMEPLAY_SETTINGS` changed, or the indexes are missing |
| `HTTPS required.` when signing in | The proxy's address changed. Update `AUTH_TRUSTED_PROXY_IPS`. This can happen when the proxy is recreated |

## Later

- **Rebuild Core without the build cache before 2027-06-28.** The image holds the official list of leap seconds, which expires. The game stops when it does.
  A list published in early 2027 carries the next date.
- **Updates.** [Make a backup and check it](backup-and-restore.md), deploy Core, then the client from the same commit.
- **Going back.** Follow the [rollback steps](client-migration-contract.md#rollback).

## Proposed limits

[`gameplay-settings.example.json`](../../../core/gameplay-settings.example.json) is a proposal for the first private server, not a measured production limit.
The values that matter most:

| Setting | Value | Reason |
| --- | --- | --- |
| `simulation.tickDebt` | 15,552,000 | Core can be off for three days |
| `simulation.leaseMs`, `clockGapMs` | 30 s, 20 s | A shorter lease recovers faster after a crash, but both must outlast the start of a full world |
| `transport.connections` | 32 | Twice the 16 characters, so that reconnecting players find room |
| `transport.attemptsPerClientPerMinute` | 20 | Players behind one address share it. The game retries about 8 times in the first minute of an outage |
| `simulation.queuedCommands` | 128 | Eight commands for each of 16 players |
| `clock.maxUncertaintyMs` | 500 | More than a healthy server needs, and still within one second |

## What was tested

On 2026-12-24 on one cloud machine, with Core in a container behind Traefik over HTTPS, an authenticated MongoDB with TLS and a local time server: both
migrations, signed-in play over the public WebSocket route, a lost database, a killed Core, a killed clock daemon and an orderly stop. With the proposed limits 16 moving players
kept 59.6 of 60 ticks per second. The client image was built and served. The crash tests used the same code on another base image. The unchanged Core image passed the
start, play and lost database checks.

On 2027-01-01 the steps for [more planets](#open-more-planets) on one cloud machine with 4 cores, with the compiled Core, a local MongoDB and the test clients beside it: an existing database that got the planets, 21 runs on four planets, takeoff, scanner and landing on each, a move between two planets
and three kills of Core ([source](../../../core/test/online/readiness-planets.test.cjs)). The [limits](client-migration-contract.md#measured-limits) were measured on the same machine.

The launch check was tested on 2026-12-26 against a running Core behind a simulated proxy, and against a client with a simulated password.

Not tested: Coolify itself, public time servers, real Google sign-in, Turnstile, SES, and a public network.
