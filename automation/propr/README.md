# Local ProPR automation

Optional operator-only stack for Salimon on macOS Docker Desktop. Not part of Coolify or game deployment. The official launcher manages sibling containers through Docker; Compose manages only the launcher. Do not run a second ProPR stack on the same daemon.

## First-time setup

From this directory:

```sh
cp .env.example .env
mkdir -p "$HOME/.salimon-propr"/{data,logs,repos}
chmod 700 "$HOME/.salimon-propr"
cp runtime.env.example "$HOME/.salimon-propr/.env"
chmod 600 "$HOME/.salimon-propr/.env"
openssl rand -hex 32
```

Edit the Compose .env to use your actual absolute runtime path. In the runtime .env replace SESSION_SECRET with the generated value and confirm the administrator username. Install the shared ProPR GitHub App on **Salimon only**, then provision routing credentials using the official CLI (one-time enrollment requires Node.js 22+ and GitHub authentication):

```sh
cd "$HOME/.salimon-propr"
npx --package propr-cli propr login
npx --package propr-cli propr relay enroll
```

Follow [upstream local setup](https://docs.propr.dev/docs/tutorials/setup-local) for enrollment, including any required GitHub CLI login. Do not run propr start or setup while the Compose launcher is running. Alternatively follow the upstream own-App instructions and configure its absolute private-key path. Never commit credentials.

Return to automation/propr in your checkout:

```sh
docker compose config --quiet
docker compose pull
docker compose up -d
docker compose logs -f launcher
```

Open http://localhost:5173. Add mr-exception/salimon on main, configure a new managed agent login (no host credential mounts), and restrict triggers to authorized operators and the propr label. Set repository concurrency to one and keep automatic merge disabled until a test PR passes. Configure mandatory CI and protect automation/propr/** and .github/workflows/** using upstream repository settings and GitHub branch protection. These UI settings are not automatically applied by this Compose file.

## Operations

```sh
docker compose down
docker ps --filter name=propr-
```

The launcher should clean up its child containers on graceful shutdown; verify before restarting. Persistent data is outside Git. Back up the runtime directory, Redis volume and agent worktrees according to upstream maintenance guidance. For updates, stop, change the image reference to a verified release tag or digest, pull, and start again. The initial template uses upstream's documented latest tag because a release-specific registry tag has not been verified.

## Security and verification

Docker socket access gives the launcher control of the Docker daemon and its accessible mounts. This is not a strong security boundary from the rest of your Mac. Use a separate VM/daemon for strict isolation. No home or checkout mount is passed to the launcher. Child containers have their own upstream-managed mounts. Keep Docker Desktop running and the Mac awake. The launcher publishes API/UI itself, with loopback bindings configured in the runtime environment; verify with docker ps before enabling agents.

This wrapper translates the [official launcher invocation](https://docs.propr.dev/docs/tutorials/setup-server) into Compose. Runtime smoke testing on Docker Desktop is required: verify startup, loopback ports, authentication, one low-risk task, persistence across restart, and child cleanup. No production or CI changes are required.
