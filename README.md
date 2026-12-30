# docgen-service

A small document-generation service in the spirit of OmniStudio DocGen: upload a Word
template with `{{tokens}}`, define how input JSON maps onto those tokens, then request
DOCX or PDF output. Rendering runs in a background worker fed by a Postgres job queue.

```
 client ──► api (Fastify) ──► Postgres ◄── worker ──► Gotenberg (LibreOffice)
              │  202 + id      templates      claims jobs     docx → pdf
              └─ poll / download  generations (FOR UPDATE SKIP LOCKED, LISTEN/NOTIFY)
```

## Run it

Needs Docker Desktop running.

```powershell
docker compose up -d --build
npm install
npm run demo
```

`npm run demo` uploads a sample template, saves its mappings, generates a DOCX and a
PDF, and writes them to `out/`. Logs: `docker compose logs -f api worker`.
Reset everything (including the database volume): `docker compose down -v`.

| Container | Job |
|---|---|
| `db` | Postgres 17, published on `localhost:5433` (connect with any SQL client: docgen/docgen) |
| `migrate` | Runs `db/migrations/*.sql` once, then exits; `api` and `worker` wait for it |
| `api` | HTTP API on `localhost:8080` |
| `worker` | Renders queued generations; scale it with `docker compose up -d --scale worker=3` |
| `gotenberg` | Headless LibreOffice behind HTTP, only reachable inside the compose network |

## Run against Supabase

The database can live in Supabase while the API, worker and Gotenberg still run in Docker:

```powershell
docker compose down
docker compose -f docker-compose.supabase.yml up -d --build
npm run demo
```

This reads `SUPABASE_DATABASE_URL` from `.env`. How it's set up:

- **Session pooler, not transaction pooler.** The connection goes through
  `aws-0-<region>.pooler.supabase.com:5432` (IPv4, works from Docker on any network). The
  transaction pooler on port 6543 would break the worker, which needs `LISTEN/NOTIFY`.
- **Least-privilege login.** The app connects as `docgen_app`, which can read and write the three
  DocGen tables and nothing else: it can't change the schema or read `schema_migrations`.
  Its password is only in `.env`; Supabase got only the SCRAM hash.
  [002_app_role_and_rls.sql](db/migrations/002_app_role_and_rls.sql) creates the role.
- **Row Level Security.** Supabase exposes every `public` table through its Data API as the
  `anon` / `authenticated` roles. RLS is on, with policies only for `docgen_app`, and those
  roles' grants are revoked, so the Data API returns nothing even with your project's anon key.
- **TLS.** `DATABASE_SSL=require` encrypts the connection. To also verify the server, download
  the CA certificate from Supabase (Project Settings → Database → SSL), set
  `DATABASE_SSL=verify` and `DATABASE_CA_CERT=/path/in/container.crt` (mount it as a volume).
- **Migrations.** The app role can't run them. Apply new files in `db/migrations/` as the
  owner: through the Supabase connector or SQL editor (then insert the file name into
  `schema_migrations`), or `npm run migrate` with `MIGRATE_DATABASE_URL` set to the
  `postgres` session-pooler URL.
- **Free plan:** projects pause after a week without activity; resume from the dashboard.

To rotate the app password, run `alter role docgen_app password '<new>'` as the owner and update `.env`.

## Deployed on Fly.io

Live at **https://jbaka-docgen-api.fly.dev** (send `x-api-key`; the key is `FLY_API_KEY` in `.env`).

**CI/CD:** [.github/workflows/ci.yml](.github/workflows/ci.yml) runs `npm test` on every push and
pull request, and a push to `main` that passes deploys the API with `flyctl deploy`. It uses a
Fly deploy token scoped to this one app (repository secret `FLY_API_TOKEN`). Migrations and the
Gotenberg app are still deployed by hand, as below.

```
 internet ──► jbaka-docgen-api  (API + job queue in one process) ──► Supabase (session pooler)
                     │
                     └──► jbaka-docgen-gotenberg.flycast  (private, no public IP)
```

| Fly app | Config | Machines |
|---|---|---|
| `jbaka-docgen-api` | [fly.toml](fly.toml) | One 256 MB Machine: the API with `RUN_WORKER=true`, stops when idle |
| `jbaka-docgen-gotenberg` | [fly.gotenberg.toml](fly.gotenberg.toml) | Gotenberg, 1 GB, reachable only over Flycast; stops when idle |

All in `sjc` (San Jose), next to the Supabase project in us-west-1. The first PDF after a quiet
period takes ~15-20 s while Gotenberg starts; the API's first request after idle takes ~6 s.

Both Machines stop when idle, so at a few visits a month the bill is mostly stopped-disk
storage (well under $1/month, inside Fly's $5 monthly allowance when a card is on file).
The job queue runs inside the API process: a job only runs while a client is polling for its
result, so Fly sees traffic until it's done, and on shutdown the API finishes in-flight jobs
(`kill_timeout = 30`). If a Machine dies mid-job anyway, the job is reclaimed after
`STALE_LOCK_MINUTES` the next time the API is awake. To scale rendering on its own later, add a
`worker` process group running `src/worker.js` and drop `RUN_WORKER`.

Redeploy after code changes:

```powershell
fly deploy --ha=false
```

Secrets live in Fly, not in `fly.toml`: `DATABASE_URL` (the Supabase app-role URL) and `API_KEY`.
Change one with `fly secrets set API_KEY=... -a jbaka-docgen-api` (restarts the machines).
Add Sentry with `fly secrets set SENTRY_DSN=... -a jbaka-docgen-api`.

Useful commands: `fly logs -a jbaka-docgen-api`, `fly status -a jbaka-docgen-api`,
`fly machines list -a jbaka-docgen-api`.

First-time setup, for reference:

```powershell
fly apps create jbaka-docgen-gotenberg
fly apps create jbaka-docgen-api
fly deploy -c fly.gotenberg.toml --flycast --no-public-ips --ha=false
fly secrets set DATABASE_URL=... API_KEY=... -a jbaka-docgen-api --stage
fly deploy --ha=false
```

## API

| Method & path | What it does |
|---|---|
| `GET /health` | Checks the database connection |
| `POST /templates` | Multipart: `name` (optional) then `file` (.docx). Validates tags and lists tokens |
| `GET /templates` · `GET /templates/:id` | List / detail (detail includes mappings) |
| `GET /templates/:id/file` | Download the original .docx |
| `PUT /templates/:id/mappings` | Replace mappings (JSON array, see below) |
| `DELETE /templates/:id` | Delete a template and its generations |
| `POST /generations` | `{ templateId \| templateName, format: "pdf" \| "docx", data }` → `202` |
| `GET /generations/:id` | Status: `queued`, `processing`, `succeeded`, `failed` |
| `GET /generations/:id/file` | Download the result (`409` until it succeeds) |

```powershell
curl.exe -F name=my-letter -F file=@letter.docx http://localhost:8080/templates
```

### Public demo endpoints (no API key)

For the portfolio site, which can't keep a secret ([src/routes/demo.js](src/routes/demo.js)):

| Method & path | What it does |
|---|---|
| `POST /demo/generations` | `{ format, data }` → `202`. Always renders the `DEMO_TEMPLATE_NAME` template |
| `GET /demo/generations/:id` | Status, only for demo generations |
| `GET /demo/generations/:id/file` | Download. `?wait=45` holds the request until the file is ready |

What fences them in: one fixed template (uploading and editing templates still needs the key),
192 KB request bodies (one PNG/JPEG image token up to ~110 KB, other values up to 2,000 characters), `DEMO_RATE_PER_MINUTE` creates per visitor IP (`Fly-Client-IP`),
a global `DEMO_DAILY_LIMIT`, and demo output deleted after `DEMO_RETENTION_HOURS`.
Status responses never include internal error text.

Install or refresh the template behind it (built in code by
[scripts/portfolio-template.js](scripts/portfolio-template.js), same token names as the
portfolio demo):

```powershell
$env:API_URL = "https://jbaka-docgen-api.fly.dev"; $env:API_KEY = "<FLY_API_KEY from .env>"
node scripts/setup-demo.js
```

### Image tokens

A token whose value is `{ src, width, height }` with a base64 PNG or JPEG data URL as `src`
renders as a picture, fitted inside `width` x `height` pixels with its aspect ratio kept
([src/lib/images.js](src/lib/images.js)). Sections still work as tests:

```
{{#IMG_Client}}{{IMG_Client}}{{/IMG_Client}}{{^IMG_Client}}Awaiting signature{{/IMG_Client}}
```

This is done without docxtemplater's paid image module: the tag prints a marker while
rendering, then the marker is swapped for a `<w:drawing>` and the bytes, relationship and
content type are added to the package. A `src` that isn't a data URL (such as a Salesforce
ContentDocument id) renders nothing.

### Template syntax

Same Mustache-style tags as OmniStudio DocGen:

- `{{ClientName}}`: a value
- `{{#Services}} … {{Name}} … {{/Services}}`: repeats once per list item; alone on its own line, it repeats the whole paragraph
- `{{#IF_Active}}☑{{/IF_Active}}{{^IF_Active}}☐{{/IF_Active}}`: conditional and inverted (checkbox pattern)

### Mappings

A mapping reads an OmniStudio-style path from the input (`:` between levels, `|n` for
the nth list item, 1-based) and writes one token:

```json
[
  { "sourcePath": "Enrollment:Account:Name", "token": "ClientName" },
  { "sourcePath": "Enrollment:StartDate", "token": "EnrollmentDate", "format": "Date(MM/dd/yyyy)" },
  { "sourcePath": "Enrollment:MonthlyFee", "token": "MonthlyFee", "format": "Currency" },
  { "sourcePath": "Enrollment:Status", "token": "IF_Active", "format": "Boolean",
    "valueMap": { "Active": "true", "Inactive": "false" } },
  { "sourcePath": "Enrollment:Services", "token": "Services" },
  { "sourcePath": "Enrollment:Notes", "token": "Notes", "defaultValue": "None" }
]
```

Formats: `String`, `Boolean`, `Integer`, `Currency`, `Date(<pattern>)` (`yyyy MM dd HH mm ss`).
Lists pass through untouched, so tokens inside a loop read the list items' own keys.
A template with **no** mappings receives the input JSON as-is.

### Property search (PostGIS)

The portfolio's property map searches sample rental listings stored in a `properties`
table with a `geography(Point)` column and a GiST index
([db/migrations/003_properties_postgis.sql](db/migrations/003_properties_postgis.sql),
[src/routes/properties.js](src/routes/properties.js)):

| Method & path | What it does |
|---|---|
| `GET /demo/properties/near?lat&lon&radiusMi&windowDays` | `ST_DWithin` radius search, nearest first with `<->`. Returns `available`, `openingSoon`, and `nearest` (closest metro) when nothing is in range |
| `GET /demo/properties/in-view?west&south&east&north` | Everything in the map view (`&&` box test), up to 300 |
| `PUT /properties` (API key) | Replace all listings in one transaction |

Both public routes allow 60 requests a minute per visitor IP and report `queryMs`.
Listings store `available_offset_days` rather than a date, so the demo never goes stale.

On Supabase, PostGIS lives in the `extensions` schema. The app role needs
`grant usage on schema extensions` (Supabase only grants it to its own roles), and the pool
sets `search_path = public, extensions` on each connection.

Load the listings (generated around the 50 largest US metros; points on water are dropped
by reading the map-tile pixel under each one):

```powershell
$env:LOCATIONIQ_KEY = "<the portfolio's key>"; $env:API_URL = "https://jbaka-docgen-api.fly.dev"; $env:API_KEY = "<FLY_API_KEY from .env>"
node scripts/seed-properties.js --upload
```

The portfolio's LocationIQ key only answers requests whose Referer is the portfolio or
localhost, so the script sends that header (`TILE_REFERER` to change it). Tiles are cached
in `out/tile-cache`, so re-runs are quick and free.

### Agentforce chat proxy

The portfolio's chat box talks to an Agentforce agent (`Portfolio_Guide`, built in Agent Script)
through these routes, because a static site can't hold Salesforce credentials. The service uses
the [Agent API](https://developer.salesforce.com/docs/ai/agentforce/guide/agent-api-get-started.html)
with an External Client App and the client credentials flow.

| Route | What it does |
|---|---|
| `POST /demo/agent/chats` | Starts an Agent API session → `201 { chatId, welcome, maxMessages, maxChars }` |
| `POST /demo/agent/chats/:id/messages` | `{ text }` (up to 500 characters) → `{ reply, actions, remaining }` |
| `POST /demo/agent/chats/:id/messages/stream` | Same request, answered as server-sent events: `progress`, `text`, `reset`, `action`, then `done` or `error` |
| `POST /demo/agent/chats/:id/end` | Ends the session. POST so the page can send it with `navigator.sendBeacon` |

Fenced in like the other demo routes: 5 new chats per visitor IP per 10 minutes, 20 messages
a minute, 20 messages per chat, `AGENT_DAILY_CHAT_LIMIT` chats a day in total, and chats expire
after 30 minutes. The browser only ever sees this service's chat ID, never the Salesforce
session ID, so the proxy can't be pointed at other sessions.

Setup notes, learned the hard way:
- The External Client App must issue **JWT-based access tokens** (*Issue JSON Web Token (JWT)-based
  access tokens for named users*, metadata `isNamedUserJwtEnabled`). With ordinary opaque tokens,
  the token request works but `api.salesforce.com` answers every session request with an empty `404`.
- *Enable Client Credentials Flow* has to be on in two places: the app's OAuth settings
  (`ExtlClntAppGlobalOauthSettings.isClientCredentialsFlowEnabled`) and its Policies tab, which
  also picks the Run As user (`ExtlClntAppOauthConfigurablePolicies`, stored as
  `<App>_defaultPolicy`). Redeploying the OAuth settings from an old copy turns the first one off.
- The agent ID is the `BotDefinition` Id, and the agent must be published and active.

### Agent actions

The agent can also act. Salesforce calls these routes, described by
[openapi/agent-actions.json](openapi/agent-actions.json), with the header `x-api-key: <AGENT_ACTIONS_KEY>`:

| Route | What it does |
|---|---|
| `POST /agent-actions/listings/search` | `{ place, radiusMi, minBedrooms, maxRent }` → the 5 nearest sample listings and the total |
| `POST /agent-actions/documents` | `{ clientName, program, status, format }` → a sample enrollment summary and its download link |

```
 visitor ──► /demo/agent/…/stream ──► Agent API ──► Portfolio_Guide (Agent Script)
    ▲                │                                    │ apex:// action
    │ action card    │ chat reference                     ▼
    └──────── this service ◄── Named Credential ◄── External Service ◄── Apex
```

- **Own key.** `AGENT_ACTIONS_KEY` opens only these routes. `API_KEY` can also delete templates and
  replace listings, so it stays out of Salesforce.
- **Cards.** Agentforce redacts links in replies (`URL_Redacted`), so results don't travel through the
  agent's text. Each chat gets a random reference, sent to the agent as the session variable named by
  `SF_AGENT_CHAT_VARIABLE`. The actions send it back, and the result goes straight into that chat's
  stream. The response's `cardShown` tells the agent whether the visitor can see it.
- **Places.** The 50 metros the listings cover are matched by name. For neighborhoods and landmarks,
  set `LOCATIONIQ_SERVER_KEY` to a separate LocationIQ token.
- **Limits.** Documents count toward `DEMO_DAILY_LIMIT` like any other demo document.

Turn it on in this order: deploy this service with `AGENT_ACTIONS_KEY` set; deploy the Salesforce
metadata and publish the agent; then set `SF_AGENT_CHAT_VARIABLE=chat_ref`. The variable goes last
because the published agent has to declare it before sessions can set it. After changing the spec,
re-import it in Salesforce (Setup → External Services).

## How the job queue works

`generations` is both the record of each request and the queue
([worker.js](src/worker.js)):

1. `POST /generations` inserts a `queued` row; a trigger sends `NOTIFY generation_queued`.
2. Each worker loop claims one row with `UPDATE … WHERE id = (SELECT … FOR UPDATE SKIP LOCKED LIMIT 1)`,
   so two workers never take the same job. Idle loops wake on the NOTIFY, or poll every 10s.
3. Template or data errors fail immediately. Other errors (e.g. Gotenberg down) retry with
   backoff (5s, 10s, 20s) up to `max_attempts`.
4. A row stuck in `processing` longer than `STALE_LOCK_MINUTES` (worker crashed) is reclaimed.

## Configuration

Copy `.env.example` to `.env`; compose reads it.

| Variable | Default | Purpose |
|---|---|---|
| `API_KEY` | empty (off) | When set, requests need header `x-api-key` |
| `CORS_ORIGIN` | `http://localhost:5173` | Comma-separated browser origins allowed to call the API |
| `SENTRY_DSN` | empty (off) | Error and performance monitoring for api and worker |
| `RUN_WORKER` | `false` | `true` = the API process also runs the job queue (no separate worker needed) |
| `WORKER_CONCURRENCY` | `2` | Jobs each worker (or API with `RUN_WORKER`) runs at once |
| `MAX_UPLOAD_BYTES` | 10 MB | Template upload limit |
| `DEMO_TEMPLATE_NAME` | `portfolio-enrollment-summary` | The only template `/demo/*` renders |
| `DEMO_RATE_PER_MINUTE` | `5` | Demo creates per visitor IP per minute |
| `DEMO_DAILY_LIMIT` | `200` | Demo generations allowed per rolling 24 h, all visitors together |
| `DEMO_RETENTION_HOURS` | `24` | Demo output older than this is deleted |
| `SF_MY_DOMAIN` | none | Org My Domain URL for the chat proxy. Leave the four `SF_*` values unset to turn the chat off (503) |
| `SF_CLIENT_ID` / `SF_CLIENT_SECRET` | none | External Client App consumer key and secret |
| `SF_AGENT_ID` | none | The agent's `BotDefinition` Id |
| `SF_AGENT_CHAT_VARIABLE` | none | API-settable agent variable that carries the chat reference (`chat_ref`). Unset = no result cards |
| `AGENT_ACTIONS_KEY` | none | Key Salesforce sends to `/agent-actions/*`. Unset turns those routes off (503) |
| `LOCATIONIQ_SERVER_KEY` | none | Optional geocoder for places outside the 50 metros. Not the portfolio's browser key |
| `PUBLIC_URL` | `http://localhost:<PORT>` | Base of the download links the document action returns |
| `AGENT_DAILY_CHAT_LIMIT` | `150` | New chats allowed per UTC day, all visitors together |
| `SUPABASE_DATABASE_URL` | none | Database URL for `docker-compose.supabase.yml` |
| `DATABASE_SSL` | `off` locally, `require` for Supabase | `off`, `require` or `verify` |
| `DATABASE_CA_CERT` | none | CA file for `DATABASE_SSL=verify` |
| `MIGRATE_DATABASE_URL` | `DATABASE_URL` | Owner connection used by `npm run migrate` |

## Develop without rebuilding images

Run only the infrastructure in Docker and the Node processes on your machine:

```powershell
docker compose up -d db gotenberg
docker compose run --rm migrate
$env:GOTENBERG_URL = "http://localhost:3000"   # also add  ports: ["127.0.0.1:3000:3000"]  to gotenberg
npm start        # terminal 1
npm run worker   # terminal 2
```

`DATABASE_URL` defaults to `postgres://docgen:docgen@localhost:5433/docgen`.

`npm test` runs the unit tests (mapper, token extraction, rendering) with no Docker needed.

## Next steps

- **Storage:** move file bytes from `bytea` to Supabase Storage once files get big.
- **Ideas:** formula mappings (like DataMapper formulas), a template
  editor UI, webhooks when a generation finishes, cleanup of old outputs.
