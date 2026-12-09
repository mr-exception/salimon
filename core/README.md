# Salimon Core

This service is independent of the browser client. B1.1 provides the HTTP
bootstrap, validated runtime configuration and MongoDB readiness. Account
routes, credentials for external providers, and client integration belong to
later milestones.

## Development

Use Node.js 22 or newer, npm, and Docker Compose v2.

```sh
cd core
docker compose up -d --wait mongo
cp .env.example .env
npm ci
npm run build
npm run start:local
```

- `GET http://127.0.0.1:3000/api/v1/health/live` returns 200 when Core serves HTTP.
- `GET http://127.0.0.1:3000/api/v1/health/ready` returns 200 when a writable
  MongoDB replica-set primary is reachable, or 503 otherwise. Core can start
  while MongoDB is unavailable and recover on a later readiness request.
- Set `OPENAPI_ENABLED=true` locally to expose `/api/v1/docs` and
  `/api/v1/docs-json`. This is restricted to loopback-bound development and
  test processes. Production refuses an attempt to enable it.

For a packaged local run, use `docker compose up -d --build --wait`. Compose
creates a single-node local replica set and publishes both ports on loopback.
Use `CORE_HTTP_PORT` and `CORE_MONGO_PORT` to avoid collisions. For an alternate
MongoDB port, update `MONGODB_URI` in `.env`. The host URI uses a direct connection
because the replica member advertises its Compose DNS name. The packaged Core
container connects through that DNS name. Run `docker compose down` to stop
the stack, or `docker compose down -v` to erase the disposable local database.

## Runtime configuration

The container image defaults to production mode. An independent production
process binds to `0.0.0.0` by default. Supply the public HTTPS API and client
origins, the exact comma-separated CORS origin allowlist, the logical MongoDB
database name, and an authenticated MongoDB URI with TLS verification. Inject
deployment credentials as environment variables. The service exits before
listening on invalid configuration and reports only the invalid variable name
in a JSON event. Startup failures omit runtime error payloads and HTTP request
contents. Avoid embedding credentials in command arguments or version control.

## Checks

```sh
npm run build
npm test
npm run test:api
bash scripts/test-compose.sh
```

The API suite requires the isolated replica set. Use `CORE_TEST_MONGODB_URI`
to select a different local port. It exercises the compiled entry point,
including production fail-closed behavior, unavailable and ready database states,
CORS, and restricted OpenAPI. The packaged lifecycle check runs nightly and
can be dispatched for diagnosis. It verifies that liveness survives a database
outage and readiness recovers after the replica set returns.

The GitHub Actions `build` gate reports the context required by main. For
Core-only changes the Core build, unit and API job runs independently. Client
changes still trigger the existing build, tests and browser smoke. Shared CI
changes validate both. The scheduled Navigation client full suite remains
independent of Core.

## Account persistence

After starting the local replica set and building Core, apply the initial
account indexes explicitly:

```sh
node --env-file=.env dist/accounts/migrate.js
```

With configuration already supplied in the environment, use
`npm run migrate:accounts`. Run this before using the account repository.
The additive v1 migration can be rerun and never drops indexes. Core startup
does not perform schema changes.

`openAccountRepository` exposes the Mongoose models and an explicit replica-set
transaction boundary. Pass the transaction session to each write in a
multi-document operation. Keep callbacks free of external side effects because
MongoDB can retry them. Account insertion writes the permanent username
reservation and account together. Provider identity creation can join that
transaction. The reservation only stores the normalized username and survives
account removal.

The UTC clock is injectable. Session and token lookups check expiry explicitly.
The lifecycle helper distinguishes account access from gameplay admission
after the verification deadline. These foundations have no public account
endpoints, issue no credentials, and create no gameplay entities.
