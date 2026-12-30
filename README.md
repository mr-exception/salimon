# Salimon

Salimon is a persistent space exploration and survival game: illustrated overhead 2D planetary and spaceship gameplay, with an interactive 3D celestial world view and physically simulated flight programs as the approved future navigation direction. The browser client plays online and requires an account and a running game server. It has not been launched publicly yet.

- [Documentation index](docs/README.md)
- [Current playable browser status](docs/implementation/current-client-status.md)
- [Navigation design and remaining discussion](docs/specifications/navigation/navigation-design.md)
- [Client setup](client/README.md)
- [Backend architecture](docs/architecture/backend/backend-architecture.md)
- [GitHub issues](https://github.com/mr-exception/salimon/issues)

## Run locally

Node >=22.18:

```sh
cd client
npm ci
npm test
npm run build
npm run dev:offline
```

This opens the local development game, which needs no server. The shipped client needs [Core](core/README.md).

With Docker Engine/Desktop and Compose v2, from repository root:

```sh
VITE_ONLINE_API_ORIGIN=https://core.example.test docker compose up --build -d
```

Open http://localhost:8080 (override with `SALIMON_PORT=3000`). Stop with `docker compose down`. Replace the origin with your Core's. The container serves the static client, not the game server.

## Repository layout

- `client/`: React/TypeScript browser, domain and rendering, tests.
- `core/`: NestJS/TypeScript game server; see [B1 configuration](docs/architecture/backend/backend-b1-configuration.md).
- `backoffice/`: internal administration site for staff; see [its setup](backoffice/README.md).
- `docs/`: categorized knowledge base; start at [the index](docs/README.md).
- `AGENTS.md`: mandatory retrieval and independent review instructions.
- `art/`: current art sources and reference assets.
- `automation/`, `.github/`, `docker/`: automation, CI and deployment.

Follow the [acceptance policy](docs/engineering/acceptance-policy.md), [coding conventions](docs/engineering/coding-conventions.md) and [documentation maintenance](docs/governance/documentation-maintenance.md). Use PR descriptions and CI artifacts for evidence; do not commit task report dumps. Historical reports and Rust contracts are available via the [archive index](docs/decisions/2d-migration-register.md).
