---
title: "Hosting guide for the Backoffice"
domain: "architecture/backend"
status: implementation-record
---

# Hosting guide for the Backoffice

Steps for the owner to put the [Backoffice](backoffice.md) on the existing Coolify server ([#1513](https://github.com/mr-exception/salimon/issues/1513)). They build on the [hosting guide for the private launch](private-launch-hosting.md), which puts Core there.
The guide assumes `https://core.salimon.net` for Core and `https://backoffice.salimon.net` for the site. Both must stay under one domain, or browsers will not send the cookie of the staff.

**None of these steps has been done on the live server.** [What was tested](#what-was-tested) lists what ran.

The order matters: Core with its indexes, then its admin settings, then the first Super Admin, then the site. Each step works alone and can be undone.

## 1. Update Core

1. [Make a backup and check it](backup-and-restore.md).
2. Deploy a version of Core that has the Backoffice routes, still without the settings below. Nothing changes for players.
3. With `AUTO_MIGRATE_INDEXES=true` the log shows `core.index_migration_completed` for the stage `admin`. Otherwise run `node dist/admin/migrate.js` as a user who [may create indexes](private-launch-hosting.md#database-indexes).

## 2. Turn on administration

Print three new keys, and keep a copy in your password manager:

```sh
for name in ADMIN_ABUSE_KEY ADMIN_CSRF_KEY ADMIN_MFA_KEY; do echo "$name=$(openssl rand -base64 32)"; done
```

Add these variables to the Core application and deploy again. Administration needs the [sign-in of players](private-launch-hosting.md#3-turn-on-sign-in-and-the-game) to be on.

| Variable | Value |
| --- | --- |
| `ADMIN_ENABLED` | `true` |
| `ADMIN_ORIGIN` | `https://backoffice.salimon.net`, exactly, without a slash at the end. Do not add it to `CORS_ALLOWED_ORIGINS`, or Core refuses to start |
| `ADMIN_ABUSE_KEY`, `ADMIN_CSRF_KEY`, `ADMIN_MFA_KEY` | The printed values |

**Never lose `ADMIN_MFA_KEY`.** A backup of the database needs it: without this key no authenticator app and no recovery code works, and every member needs a [reset](#staff).

Check that Core now asks for a sign-in. The answer must be `401`. A `404` means that administration is still off:

```sh
curl -s -o /dev/null -w '%{http_code}\n' https://core.salimon.net/api/v1/admin/auth/me
```

## 3. Deploy the site

1. In the DNS of `salimon.net`, add `backoffice` with the address of the server, like the entry of Core.
2. In Coolify, add an application from this repository with the Dockerfile build pack:

   | Setting | Value |
   | --- | --- |
   | Base directory | `/` |
   | Dockerfile location | `/docker/Dockerfile.backoffice` |
   | Domain | `https://backoffice.salimon.net`. Coolify's proxy then gets the certificate |
   | Exposed port | `8080` |
   | Health check path | `/health` |
   | Build variable `VITE_CORE_ORIGIN` | `https://core.salimon.net` |

   The site has no other variable, no volume and no secret. The address of Core is built into the page and into its headers, so a change needs a new build. Without it, or with an address that is not HTTPS, the build stops and the
   running site stays.
3. Deploy, and check the answer. It must show the site's own `content-security-policy`, once, with `connect-src https://core.salimon.net`:

   ```sh
   curl -sI https://backoffice.salimon.net/
   ```

4. Give this service the same [HSTS label](private-launch-hosting.md#browser-security-headers) as the other two. Every other security header comes from the image. A second one from the proxy would only cause confusion.

**An extra gate** such as Cloudflare Access can stand in front of `backoffice.salimon.net`. It is optional, and it never replaces the sign-in, because Core is reachable without the site. Do not put it in front of Core, which would
stop the game. If Cloudflare passes the traffic of the site, turn off what adds scripts to pages, such as Rocket Loader and Web Analytics. The policy of the site blocks them.

## 4. Create the first Super Admin

There is no first password. Open the terminal of the **Core** application in Coolify:

```sh
node dist/admin/staff.js add <name> super-admin
```

It prints an enrollment code once, valid for 30 minutes. Open `https://backoffice.salimon.net`, choose **I have an enrollment code**, set a password, and connect an authenticator app. Then save the ten recovery codes in your password
manager. Add a second Super Admin or keep those codes safe, because nobody can restore access from the site itself.

### Staff

The same command without arguments lists what it can do. `add`, `role`, `disable`, `enable` and `list` do what they say. `reset` takes the password and the second factor away and prints a new code, for somebody who lost their phone
and their recovery codes. Each change ends the sessions of that member at once.

## 5. Check it

1. Sign in, and open the dashboard, an account and **System health**.
2. In the network view of the browser, the cookie `__Host-salimon-admin` has `Secure`, `HttpOnly` and `SameSite=Strict`.
3. Sign out. The address of the account now shows only the sign-in.
4. In a private window, sign in to the game with a player account. `https://backoffice.salimon.net` must still ask for a staff sign-in.
5. The game is unaffected: `https://core.salimon.net/api/v1/health/ready` answers as before.

Record the commit and the results in [#1513](https://github.com/mr-exception/salimon/issues/1513).

## Turn on the commands

So far staff can only read. When you want them to suspend accounts, revoke sessions and manage roles in the site, set `ADMIN_COMMANDS_ENABLED=true` on Core and deploy. The [contract](backoffice.md#commands-phase-2) says who may do what.
Try it first with an account of your own, and look at **Audit log** afterwards. To take it back, set `false`: the site can only read again, and what was done stays.

## Updates and going back

- **Updates.** Deploy Core first, then the site from the same commit. An older site keeps working with a newer Core for reading, and shows an error where an answer changed.
- **The site is broken.** Deploy its previous version in Coolify. It stores nothing, so nothing else has to go back.
- **Administration is a risk.** Set `ADMIN_ENABLED=false` on Core and deploy. Every admin route is gone, also for somebody with a stolen session. The game and the data stay. Staff can sign in again once it is `true`.
- **One member is a risk.** `node dist/admin/staff.js disable <name>`.
- **Core has to go back** to a version without administration. That works with the new indexes and collections, which it ignores. Set `ADMIN_ENABLED=false` first.

## When it does not work

| Symptom | What to do |
| --- | --- |
| Core reports `core.invalid_configuration` with `ADMIN_ORIGIN` | It is not one plain HTTPS address, or it is also in `CORS_ALLOWED_ORIGINS` or `API_PUBLIC_URL` |
| `core.invalid_configuration` with `ADMIN_KEYS` | Two keys are equal, or one repeats another key of Core |
| `core.invalid_configuration` with `ADMIN_ENABLED` | It needs `AUTH_ENABLED=true` |
| The site says that Core cannot be reached | `ADMIN_ORIGIN` is not exactly the address in the browser, or `VITE_CORE_ORIGIN` was another one when the site was built. The browser's console names the refused address |
| A sign-in starts again after the password | The site and Core are not under one domain, or the browser blocks the cookie |
| Every code of the app is refused | The clock of the phone or of the server is wrong, or `ADMIN_MFA_KEY` changed |
| Everybody has to wait after a few wrong passwords | Core sees one address for all. Correct `AUTH_TRUSTED_PROXY_IPS` |

## What was tested

On 2026-12-30, on one machine and in the checks of the pull request, [`npm run test:packaged`](../../../backoffice/README.md#check) ran the unchanged images of the site and of Core behind an HTTPS proxy: the web server without root
rights and with a read-only file system, headers, caching, the indexes, the first Super Admin by the command above, the sign-in with an app code, accounts and the dashboard without a violation of the policy, sign-out, and that Core
refuses a visitor, a request without the token of the page, and another site of the same domain.

**Not run:** Coolify, the DNS entry, a public certificate, `NODE_ENV=production` with an authenticated MongoDB together with administration, Cloudflare Access, and staff on real phones. These need the live server and remain the owner's.
