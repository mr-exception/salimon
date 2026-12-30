# Salimon Backoffice

The internal administration site for Salimon staff. It talks only to [Core](../core/README.md), under `/api/v1/admin`. The [Backoffice contract](../docs/architecture/backend/backoffice.md) owns its rules, and
[delivery status](../docs/STATUS.md#backend) says what works today.

## Run

Node.js 22.18 or newer:

```sh
cd backoffice
npm ci
cp .env.example .env
npm run dev
```

The site opens at `http://127.0.0.1:5174`. `VITE_CORE_ORIGIN` is the only setting: the public origin of Core. The build and the development server stop without a valid one, and anything but a local Core
needs HTTPS. Its value is built into the page, so it is public. No other variable can get into the page.

The site shows nothing before somebody signs in, so it needs a Core with [administration](../core/README.md#administration) turned on, whose `ADMIN_ORIGIN` is the HTTPS address of this site. Without one, use the browser tests below:
they run the site with a local Core. The [packaged check](#check) does so with both images.

## Check

```sh
npm run build
npm test
npm run test:browser
```

`test:browser` needs the [local MongoDB](../core/README.md) and a built Core: `cd core && npm ci && npm run build && docker compose up -d --wait mongo`. The tests use a [real Core](tests/core/server.cjs) with made-up staff and
[records](tests/core/records.cjs), on a database of its own that is dropped at the end. Only `shell` and `lists` answer for Core themselves.

It builds the site and opens it in Chromium in a desktop and a narrow window. Set `CHROMIUM_PATH` to use a browser that is already installed, or run `npx playwright install chromium` once.
Screenshots go to `test-results/`, which Git ignores. Answers of Core that a test makes up live only in the tests. The site never falls back to them.

```sh
npm run test:packaged
```

`test:packaged` needs Docker, `openssl` and the free port 8443. It builds the images of the site and of Core, starts them [behind an HTTPS proxy](tests/packaged/compose.yml) with new keys and an empty database, and without a way to any
outside service. In Chromium it then checks the headers and the caching, the first sign-in, a list, and that nobody else gets in. It removes everything at the end. With `-- --no-build` it takes the images of the last run.
A pull request that changes the site or the administration of Core runs all of these.

## Host

[`Dockerfile.backoffice`](../docker/Dockerfile.backoffice) builds the site into a web server without root rights on port 8080. From the root of the repository:

```sh
docker build -f docker/Dockerfile.backoffice --build-arg VITE_CORE_ORIGIN=https://core.example.com -t salimon-backoffice .
```

[`security-headers.ts`](scripts/security-headers.ts) writes its headers from the same address, so the page can talk to that Core only. The [hosting guide](../docs/architecture/backend/backoffice-hosting.md) has the steps for a server.

## Structure

Feature-Sliced Design. A layer uses only the layers below it, and a slice is used only through its `index`. [`layers.test.ts`](src/app/layers.test.ts) checks both.

| Layer | Holds |
| --- | --- |
| `app` | Start, providers and routes |
| `pages` | One slice for each page, loaded when it is opened |
| `widgets` | Large parts that pages share, such as the frame with the menu |
| `features` | Something that a person does, such as signing in |
| `entities` | What Core knows, such as the session of the member |
| `shared` | The API client, settings, theme and plain interface parts |

**Colors and type** come from [`theme.ts`](src/shared/config/theme.ts), in light and dark. A component names a role of the theme, never a color:

```tsx
<Typography color="textSecondary">…</Typography>
<Box sx={{ bgcolor: 'background.paper', p: 2 }}>…</Box>
```

**A page** has a title, which is also the name of the browser tab, and shows each state of its data:

```tsx
export default function ThingsPage() {
  const api = useApi()
  const things = useQuery({ queryKey: ['things'], queryFn: ({ signal }) => api.get('things', { schema: thingsSchema, signal }) })
  return (
    <Page title="Things">
      {things.isPending ? <Loading /> : things.isError ? <Failure error={things.error} onRetry={() => void things.refetch()} /> : <ThingList things={things.data} />}
    </Page>
  )
}
```

**A list** is one [`defineList`](src/shared/list/list.tsx) outside of the component and `<EntityList list={…} />` inside. The definition names the path, the fields of a row, the columns, the filters and the sorts that Core offers.
Core filters, sorts and divides. The page holds only the rows of one page, and its address holds the question, so it can be shared and reloaded. A field that the definition does not name is dropped.
A text filter can name a `pattern` that Core accepts and the column by which Core then sorts (`sortedBy`). Personal data such as a mail address never goes into a filter, because filters are in the address bar.
[`EntityDetail`](src/shared/detail/index.tsx) and `Fields` do the same for one record. Use `Id`, `Time`, `Missing`, `ReadingValue` and `quantity` for the values. The [test page](tests/fixture/main.tsx) shows all of them together, with
made-up records. It is built only for the browser tests.

**The API client** checks each answer against its schema, stops a request that nobody waits for, and turns every failure into an [`ApiError`](src/shared/api/error.ts) with a fixed text. Only temporary failures are tried again,
at most twice, and never sooner than Core asks. The session is a cookie that scripts cannot read, so never store or pass a token.

**The session** comes only from Core's `auth/me`. The [gate](src/app/session-gate.tsx) shows the sign-in until Core confirms it, and keeps the address, so the right page opens afterwards. A 401 to any read takes the page and everything that it
held away, and a 403 leaves the member signed in. The site asks again each minute and when somebody returns to its tab, without making the session longer. `useSession()` gives the name, role, permissions and `csrf`, which every
`api.post` needs. A section names its permission in [`sections.ts`](src/shared/config/sections.ts), and the menu and the routes offer only what the role has. That is a convenience: Core decides.
A query that repeats by itself passes `background: true`.

**A command** is a [`CommandButton`](src/features/command/index.tsx). It asks for a reason, and for a new code when Core wants one, and sends the same operation ID until it has an outcome. Never send a change in another way.
