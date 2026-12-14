# Salimon

Salimon is a persistent space exploration and survival game: illustrated overhead 2D planetary and spaceship gameplay, with an interactive 3D celestial world view and physically simulated flight programs as the approved future navigation direction. The browser currently uses a local prototype; the server-authoritative multiplayer backend is planned, not shipped.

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
npm run dev
```

With Docker Engine/Desktop and Compose v2, from repository root:

```sh
docker compose up --build -d
```

Open http://localhost:8080 (override with `SALIMON_PORT=3000`). Stop with `docker compose down`. The current container serves the static browser build, not a game server.

## Repository layout

- `client/`: React/TypeScript browser, domain and rendering, tests.
- `core/`: planned NestJS/TypeScript backend location; see [B1 configuration](docs/architecture/backend/backend-b1-configuration.md).
- `docs/`: categorized knowledge base; start at [the index](docs/README.md).
- `AGENTS.md`: mandatory retrieval and independent review instructions.
- `art/`: current art sources and reference assets.
- `automation/`, `.github/`, `docker/`: automation, CI and deployment.

Follow the [acceptance policy](docs/engineering/acceptance-policy.md), [coding conventions](docs/engineering/coding-conventions.md) and [documentation maintenance](docs/governance/documentation-maintenance.md). Use PR descriptions and CI artifacts for evidence; do not commit task report dumps. Historical reports and Rust contracts are available via the [archive index](docs/decisions/2d-migration-register.md).
