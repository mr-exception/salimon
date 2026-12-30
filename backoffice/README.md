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

## Check

```sh
npm run build
npm test
npm run test:browser
```

`test:browser` builds the site and opens it in Chromium in a desktop and a narrow window. Set `CHROMIUM_PATH` to use a browser that is already installed, or run `npx playwright install chromium` once.
Screenshots go to `test-results/`, which Git ignores. Answers of Core that a test makes up live only in the tests. The site never falls back to them.

## Structure

Feature-Sliced Design. A layer uses only the layers below it, and a slice is used only through its `index`. [`layers.test.ts`](src/app/layers.test.ts) checks both.

| Layer | Holds |
| --- | --- |
| `app` | Start, providers and routes |
| `pages` | One slice for each page, loaded when it is opened |
| `widgets` | Large parts that pages share, such as the frame with the menu |
| `features` | Something that a person does, such as signing in. Added with the first one |
| `entities` | What Core knows, such as an account. Added with the first one |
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

**The API client** checks each answer against its schema, stops a request that nobody waits for, and turns every failure into an [`ApiError`](src/shared/api/error.ts) with a fixed text. Only temporary failures are tried again,
at most twice, and never sooner than Core asks. The session is a cookie that scripts cannot read, so never store or pass a token.
