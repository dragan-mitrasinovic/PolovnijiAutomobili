# PolovnijiAutomobili: technical documentation

How the app works in detail: the collector, the rules, alerts, the API, development and operations. For an overview
with screenshots, see the [README](../README.md).

A private web app for a few friends that keeps track of every car listing on
[polovniautomobili.com](https://www.polovniautomobili.com) (PA) and makes it usable:

- **Honest search.** PA puts every paid ("istaknut") ad before any regular ad in every sort order; for a VW Golf that
  was the first ~900 results, and with no filters you never reach a regular ad at all. Here only your filters and your
  sort count, and "Najnoviji" means actually published last.
- **History.** Every price change, removal and return of every car, and cars that are deleted and posted again
  merged into one car with their first price and first-seen date.
- **Market view.** For the whole market or any filters a search can use (brand and model, gearbox, fuel, year,
  mileage…): price against year or mileage, median price per year, how fast those cars sell, a weekly trend, the
  biggest price drops, and on every listing where its price sits among similar cars. A search or a saved search opens
  it with its filters ("Analiziraj tržište"). On a listing, quick toggles (same gearbox, fuel, body, exact year,
  similar mileage or power) or "Prilagodi" (every filter that makes sense for a price comparison) change which cars
  count as similar, for that car only, and "Otvori u tržištu" opens the market view with them.
- **Alerts that work.** Unlimited saved searches. An email within about 10 minutes of a matching car being posted (or
  getting cheaper, or reposted), linking straight to that listing, not to a page of recommendations.
- **A feed.** One endless list of the cars for sale that match any of your saved searches (all of them unless you
  leave some out), newest first, each car once with the searches it matches, what's new since your last
  visit marked, and a count on its tab.

The app is in Serbian (Latin script). It's a personal project for a handful of people; the deployed instance is
private and invite-only. The code is public as a portfolio piece; see the [disclaimer](#disclaimer).

## How it works

### Where the data comes from

| What | Source |
|---|---|
| A listing's full details | `GET core.polovniautomobili.com/api/v1/classifieds/car/{id}` (JSON, no login) |
| Search results (25 per page) | Next.js data route `www.polovniautomobili.com/_next/data/{buildId}/auto-oglasi/pretraga.json?brand=…&yearFrom=…` |
| The newest car ids | PA's car sitemap (`/sitemap/ads/car/{n}.xml`, the last file, updated about hourly) |
| Photos | PA's CDN, linked directly in fixed sizes (`…/hash-800x600.jpg`), never downloaded |

The collector uses its own small `node:https` client (`server/collector/http.ts`) for control over the request
headers and decompression. The data route's build id changes with every PA deploy; the client reads the current one
from PA's home page when the old one stops working.

### The collector (`server/collector/`)

One throttle lets a single request through at a time, most urgent first. `PA_INTERVAL_MS` defaults to 4 s
(0.25 requests/s). In the admin panel, set **Brzina slanja zahteva** to 0.05–5 requests/s in steps of 0.05
and select **Sačuvaj**. The saved rate applies to queued requests and overrides `PA_INTERVAL_MS` across restarts.
Backoff still applies. The collector normally makes about 15k requests a day after the initial fill, with a hard
limit of `PA_DAILY_LIMIT` (default 20,000) per UTC day, after which everything waits for midnight. Work is spread
over short runs so the load on PA stays low and even.

- **Probe** (every 10 min, `PROBE_INTERVAL_MS`): PA's listing ids come from one counter for the whole site (cars,
  parts, tires…), about 3–4 a minute. The probe asks about each id after the last one it saw, first as an auto part
  (most ids are, so that's one request instead of two), then as a car: a car is stored and goes to the alerts right
  away; a car still being written or waiting for approval (PA answers 403 with its status) is parked as a draft and
  rechecked with backoff for 48 hours. An id that is neither tells "another category" from "not allocated yet" only by
  position: six of them in a row past the highest known id is the counter's frontier. New cars are found within about
  10 minutes.
- **Sitemap** (hourly): PA's newest car sitemap, as a safety net for cars the probe missed.
- **Watched** (hourly, at most 600 requests): favorites and matches of saved searches with alerts on, by brand and
  year, through whichever is cheaper: their detail pages one by one, or that brand-and-year's search pages (25 cars
  each). This is what notices price drops and removals within the hour.
- **Sweep** (every night at 03:00 Belgrade time, and on first start or when overdue): a third of the brands, so every
  car is seen every three nights (all brands on the first fill). Brands are spread over the three parts by their number
  of active cars and keep their part (`sweep.parts` in `kv`; a new brand joins the lightest part). PA pages through at
  most 7,500 results per search, so brands with more are split by year range (halved until each part fits). Updates
  prices (a change is an event; a paid bump is not) and fills in what probing doesn't know (a dealer's city and name).
  An active car that didn't show up is noted (`missed_at`) without a request; missed again on a later night it counts
  as removed, as of the first miss (a car bumped between two pages is missed once, not twice). About 1,100 requests,
  1.5 hours. The first sweep is the baseline: nothing found by it alerts. Cars nobody watches therefore get price
  updates every three days and removals within about a week, which only affects the archive and market stats.
- **Details** (continuous): removal checks and changed listings first, then the backfill of full details for cars
  only seen in search results (newest first; paused while a sweep runs). A listing PA took down answers 403 like a
  draft, but with status `deleted` or `inactive` (a draft's is e.g. `submitInProgress`); that counts as removed. A
  listing counts as changed when its title, mileage or photo count differs; search results add " (može zamena)" to
  the title of a car offered for trade, which is dropped before comparing.
- **Backoff**: a refusal (403, 429, 503) or network error pauses all requests for 1 min, doubling up to
  30 min, and each call is retried up to 4 times. After 30 minutes of trouble the admins get an email (and another
  when it works again); the admin page shows the state.
- **Telemetry** (`server/telemetry.ts`, kept 90 days): every request's outcome (answered, refused, 5xx, no answer) and
  response time, summed per hour with new cars and the minutes in backoff or paused, and a timeline of events (start
  with version, request interval and daily limit, stop, pause, backoff, recovery, alarm, failed jobs, daily limit
  reached). A refusal (a 403 without a listing's status, a 429, or a `cf-mitigated` challenge) is recorded with its
  status, `server`, `cf-ray`, `cf-mitigated`, `retry-after` and page title, which tells rate limiting in front of PA
  from PA itself saying no.
  The admin page charts it ("Istorija kolektora") and the alarm email quotes it.
- **Paused**: while the admin has the collector paused, everyone sees a banner at the top of the app saying that
  collecting is paused and new cars and price changes aren't coming in (live, through the stream).

### Rules

- **A car vs. a listing.** A listing that appears with the same VIN as an earlier one, or (without a VIN) the same
  brand, model, year, engine, power, fuel, seller kind, dealer and city with mileage within about 3% of one removed
  in the last 60 days, is a **repost**: same car. Search shows only the car's newest listing, labelled "ponovo
  oglašen · prvi put pre N d", sorted by its repost date. Favorites, notes and hiding follow the car.
- **New**: a car published in the last 48 hours that the collector found by probing, the sitemap, or (after the
  baseline) a sweep. A saved search only alerts about cars first seen after it was saved, or after its filters were
  last edited ("Izmeni filtere" opens it on the search screen; saving keeps its name, alerts and history).
- **Removed**: PA's detail API no longer has it (404) or no longer says `active`. Removed cars stay in the archive
  (filter "Arhiva") and in the market stats forever. A removed car that shows up again is active again.
- **No price** ("Po dogovoru"): shown, sorted last by price, left out of statistics.
- **Distance**: straight line from the user's home city to the listing's place. Places come from PA's own city list
  and every populated place in Serbia and Kosovo from GeoNames (`server/places.json`); cars whose place is unknown
  are left out of distance filters (the result count says how many).
- **Time**: all schedules, quiet hours and dates are Europe/Belgrade; PA's timestamps are Belgrade wall time.

### Alerts

| Trigger | Who |
|---|---|
| New car matching a saved search (alerts on) | the search's owner |
| Repost of a car matching a saved search | the search's owner, labelled with the old price |
| Price drop (any amount) on a matching car | the search's owner |
| Any price change, removal or repost of a favorite | everyone who favorited the car |
| A friend sends a car or a saved search | the friend (a shared search arrives as their own copy, alerts off) |

Every alert has a unique key, so the same news never reaches anyone twice. Alerts land in the in-app inbox at once
and go out by email through the outbox (`server/mail/`): **at most one combined email per person every 15 minutes**
(everything in between goes into the next one), held during the person's quiet hours, never for people who paused
emails (one-click link in every email and `List-Unsubscribe`), and only for alerts younger than 24 hours. Each email
is stored before it's sent and sent with a stored idempotency key, retried with backoff on errors; when Resend's
daily quota (100/day on the free plan, shared with other side projects) runs out, sending pauses until midnight UTC
and the waiting alerts go out combined.

**Feedback**: the form at the bottom of the profile ("Predlozi i komentari") emails whatever someone writes to the
admins right away (through the same outbox, with the sender's name, the time and the app version), with `Reply-To`
set to the sender, so replying goes straight to them. At most 5 messages per person per hour.

### Privacy

- Sellers: the `owner` block of PA's data is dropped on arrival; private sellers' names are never stored (only
  dealers' business names); phone numbers and emails are removed from descriptions (`[telefon na PA]`); the seller
  email in PA's draft responses is never read.
- Users: Google id, email (for alerts) and name. Sessions are random tokens stored as SHA-256 hashes.
- The site is `noindex`, `robots.txt` disallows everything, and photos are loaded with `referrerpolicy=no-referrer`.

### Access

- **Admin**: the first Google account to open `/?setup=<ADMIN_SETUP_TOKEN>` (only while there is no admin).
- **Friends**: the admin types a friend's email on the admin page; the invite link goes to that address by email
  right away (through the outbox, not held by the 15-minute gap or quiet hours; without email configured the link
  is copied to send by hand) and the admin page shows whether it went out. Only that Google account can use it
  (Gmail dots and `+tags` don't matter), once, within 7 days. The admin can revoke invites (an email not yet sent
  is cancelled) and remove people (signed out at once, no more emails).
- **Sessions** last a year and renew on use. Sign-in uses Google Identity Services: the browser gets an ID token
  from Google, the server checks its signature against Google's keys, the audience (our client id), issuer, expiry
  and verified email. Only the client id is needed, no client secret.

## Disclaimer

- This is a personal, non-commercial project, published as a code sample. It is not affiliated with, endorsed by or
  connected to polovniautomobili.com. Listing data, photos and trademarks belong to PA and its sellers.
- The deployed instance is private (Google sign-in, invites only, `noindex`), republishes nothing, keeps nothing about
  sellers and links every car back to PA.
- The collector is built to be light: one request at a time, 4 s apart by default, a daily cap, and it backs off whenever PA
  refuses a request. Changes should keep or lower that load.
- If you run this code, you are responsible for complying with polovniautomobili.com's terms of use. Don't run the
  collector against the site without their permission.

## Architecture

```
server/
  index.ts          wiring: store, collector, alerts, mailer, app; graceful shutdown
  app.ts            Hono API + live stream + static web app
  auth.ts           Google ID tokens, accounts, invites, sessions
  search.ts         filters → SQL (search and alert matching share it)
  alerts.ts         who hears about what (exactly once)
  market.ts         market overview and a listing's market position
  mail/             outbox + Resend, email templates
  telemetry.ts      requests to PA per hour, the collector's event timeline
  collector/        PA client, throttle, jobs, normalize, ingest
  db.ts             node:sqlite store, numbered migrations
  places.ts/.json   place → coordinates (GeoNames)
shared/             filters, Belgrade time, geo, stats, formatting, wire types (server and UI)
web/                React + Vite + Tailwind + Motion UI
```

- **One container, one port (3000)**: the Node server runs the collector, the API, the live stream (SSE) and serves
  the built web app. Everything persistent is in `/data` (SQLite in WAL mode + `backups/` for pre-migration snapshots).
- **Stack**: TypeScript, Node 26, Hono, `node:sqlite` (FTS5 for keywords), zod; React 19, Vite, Tailwind 4, Motion;
  Vitest. esbuild bundles the server into one dependency-free file.
- **Database**: `listings` (one row per PA listing, `vehicle_id` links reposts, `superseded` marks older ones),
  `listing_events` (price, removed, back, reposted), `listings_fts`, `drafts`, `kv` (collector state), `users`,
  `sessions`, `invites`, `saved_searches`, `favorites`/`notes`/`hidden` (per user and car), `notifications`,
  `emails`, `pa_hourly` and `collector_events` (telemetry). Migrations are append-only (`PRAGMA user_version`); the server refuses a database newer than its code.
  Schema v7 indexes newest-first browsing by listing ID, brand/model counts and the collector's detail backlog.
  The first startup after upgrading builds these indexes and refreshes SQLite's query statistics for `listings`.

## API

All JSON. Everything except the public routes needs the session cookie (`pa_session`, HttpOnly, SameSite=Lax).
Writes: POST must be `application/json`, a foreign `Origin` is refused, 120 writes/min per client IP.

| Public | |
|---|---|
| `GET /api/health` | `{ ok, version, now }` |
| `GET /api/config` | version, Google client id, whether email is on |
| `GET /api/session` | `{ me }` (null when signed out) |
| `GET /api/invite/:token` | the email an invite is for |
| `POST /api/auth/google` | `{ credential, invite?, setup? }` → sets the session |
| `POST /api/auth/logout` | |
| `GET /api/stream` | SSE: `hello` (with whether collecting is paused), `ping`, `collector` (paused or resumed); signed in also `inbox` (unread count) and `listings` (new cars) |
| `GET/POST /api/unsubscribe?u=&t=` | pause all alert emails (signed link from emails) |

| Signed in | |
|---|---|
| `GET/PATCH /api/me` | profile: name, home city, quiet hours, alerts paused |
| `GET /api/friends` | other people in the app |
| `GET /api/listings?f=<filters json>&sort=&offset=&limit=` | search |
| `GET /api/facets` | brands and models with counts |
| `GET /api/listings/:id` | details, history, earlier listings, market position |
| `GET /api/listings/:id/market?f=<filters json>` | market position among the cars matching the filters (active, with a price; price, colour, posting date and price drops ignored) |
| `POST /api/listings/:id/favorite` · `/hide` `{ on }`, `PUT /note` `{ text }`, `POST /share` `{ to, note }` | |
| `GET /api/favorites` · `/api/hidden` · `/api/compare?ids=` | |
| `GET /api/market?f=<filters json>` · `/api/market/drops?days=&f=` | market stats for the filters (all brands without any; status, posting date and price drops ignored), kept 5 min |
| `GET/POST /api/searches`, `PATCH/DELETE /api/searches/:id`, `POST /api/searches/:id/share` | saved searches |
| `GET /api/notifications?before=`, `POST /api/notifications/seen` `{ upTo }` | inbox |
| `GET /api/feed?offset=&limit=`, `GET /api/feed/count`, `POST /api/feed/seen` | feed; `PATCH /api/searches/:id` `{ inFeed }` leaves a search out |
| `POST /api/feedback` `{ text }` | email a comment or idea to the admins (reply goes to the sender) |
| `GET /api/admin/users`, `DELETE /api/admin/users/:id` | admin |
| `GET/POST /api/admin/invites`, `DELETE /api/admin/invites/:id` | admin |
| `GET/POST /api/admin/collector` `{ paused?, run? }` | admin: status (`running` for live jobs, `jobs` for last results), pause, run a job now (409 if disabled, paused or already running) |
| `GET /api/admin/telemetry?days=2\|7\|30` | admin: requests to PA per hour (6 hours for 30 days) by outcome, totals, events |

In **Admin → Kolektor**, active scans refresh every five seconds. Sweep progress counts completed brands
within the current part, not elapsed time: large brands can take longer. The page count is for the current
brand or year range. The probe has no fixed total, so it shows checks instead of a percentage.

## Development

```bash
npm install
npm run dev          # API on :3000 (tsx watch, collector on!) + Vite on :5173
npm test             # Vitest (rules, collector with a fake PA, search, alerts, mail, auth, API)
npm run typecheck
npm run build        # dist/web + dist/server/index.mjs
npm run check        # all three
npm run smoke [url]  # read-only checks against a deployment (default: http://127.0.0.1:3000)
npm run icons        # regenerate icons into web/public
node scripts/gen-places.mjs RS.txt XK.txt   # regenerate server/places.json from GeoNames dumps
```

For UI work without hitting PA, run the API with `COLLECTOR=off DEV_LOGIN=1 npx tsx watch server/index.ts` against a
copy of a filled database (`DB_PATH=…`); the login screen then offers a local sign-in by name (only from this machine,
never behind a proxy).

| Variable | Default | |
|---|---|---|
| `PORT`, `HOST` | `3000`, `127.0.0.1` | the image uses `0.0.0.0` |
| `DB_PATH` | `data/polovnijiautomobili.db` | image: `/data/polovnijiautomobili.db` |
| `BACKUP_DIR` | `data/backups` | pre-migration snapshots; `off` disables them |
| `STATIC_DIR` | unset | serve the built web app (image: `/app/web`) |
| `PUBLIC_URL` | local | links in emails and invites; set it to the deployed URL |
| `GOOGLE_CLIENT_ID` | unset | Google sign-in; unset: nobody can sign in yet |
| `ADMIN_SETUP_TOKEN` | unset | secret for `/?setup=…` |
| `RESEND_API_KEY`, `MAIL_FROM` | unset, `PolovnijiAutomobili <onboarding@resend.dev>` | unset key: alerts only in the app; `MAIL_FROM` must use a domain verified in Resend |
| `COLLECTOR` | on | `off` for UI-only work and tests |
| `PA_INTERVAL_MS`, `PROBE_INTERVAL_MS` | `4000`, `600000` | request pacing, probe cadence |
| `PA_DAILY_LIMIT` | `20000` | requests to PA per UTC day; `0`: no limit |
| `DEV_LOGIN` | off | `1`: local sign-in by name (loopback only) |

## Container

One image from the [`Dockerfile`](../Dockerfile): the build stage (`node:26.14.0`) runs `npm ci`, typecheck, tests and
the build, so a failing check fails the image; the runtime stage (`node:26.14.0-slim`, user `node`) holds only the
server bundle and the web build, no `node_modules`. It listens on 3000, keeps everything in `/data`, has a
`HEALTHCHECK` on `/api/health`, and shuts down cleanly on SIGTERM (collector stopped, streams closed, database closed).

```bash
docker build -t polovnijiautomobili .
docker run --rm -p 3000:3000 -v polovnijiautomobili-data:/data -e COLLECTOR=off polovnijiautomobili
npm run smoke -- http://127.0.0.1:3000
```

Backups: the host backs up the server's disk, so the app keeps no daily copies. It only takes a consistent
snapshot (`VACUUM INTO`) right before a schema migration, for an instant rollback of a bad upgrade without restoring
the whole disk; the newest 2 are kept. The listing data itself can always be collected again; what matters are users,
searches, favorites and notes.

## Deploy & operations

**Push to `main` → Coolify redeploys automatically.** The build runs typecheck and tests, so a failing check fails
the deploy and the running version stays up. A redeploy restarts the single container (a few seconds of downtime;
rolling updates are off because the SQLite file and the collector must only ever run once).

- **Coolify**: project *PolovnijiAutomobili*, application `polovnijiautomobili`, Dockerfile build pack, port 3000,
  persistent volume `polovnijiautomobili-data` at `/data`,
  gzip off (it would delay the live stream), HTTPS forced, memory limit 512 MB, the image's own health check.
- **Configuration** (Coolify environment variables, never in the repo): `PUBLIC_URL`, `MAIL_FROM`, and the secrets
  `ADMIN_SETUP_TOKEN`, `GOOGLE_CLIENT_ID`, `RESEND_API_KEY`.
- **Google sign-in setup** (once): Google Cloud console → APIs & Services → OAuth consent screen (External, app name,
  support email; **Publish app**, otherwise only listed test users can sign in) → Credentials → Create OAuth client
  ID → Web application, authorized JavaScript origin: the deployed URL (and
  `http://localhost:5173` for development). Put the client id in `GOOGLE_CLIENT_ID`. Only the basic scopes (email,
  profile) are used, so no verification is needed.
- **Email**: a send-only Resend API key for a domain verified in Resend in `RESEND_API_KEY`, and a sender on that
  domain in `MAIL_FROM`. The free plan allows 100 emails/day.
- **Monitoring**: the admin page (Profil → Admin) shows the collector's state, last runs, counts, requests today and
  email status; jobs can be paused or run by hand. Its "Istorija kolektora" charts requests to PA by outcome over the
  last 48 hours, 7 or 30 days, with the event timeline. Logs: timestamped `[polovnijiautomobili]` lines in Coolify
  (gone after a redeploy; the telemetry stays), with an hourly status line.
- **If PA starts refusing the server**: the collector backs off and emails the admins after 30 minutes, with the
  numbers and the last refusal's details. Check the chart for what led up to it (request rate, PA's own 5xx), then
  pause the collector or lengthen `PA_INTERVAL_MS`.
- **If PA changes its site**: the build id is picked up by itself; a renamed field shows up as missing data, a
  changed API as errors on the admin page.

### Dependency updates

Dependabot (`.github/dependabot.yml`) opens PRs every Saturday: one grouped PR for npm minor/patch updates, separate
PRs for majors, and one for the `node` base image. Node.js majors (the image and `@types/node`) are done by hand. New
releases wait out a cooldown first (3 days for patches, 7 for minors, 30 for majors, 7 for the image); security fixes
come at once. Merging one deploys it, and a failing check fails the build so the running version stays up.
Minor/patch PRs merge themselves once [CI](../.github/workflows/ci.yml) passes (checks, image build, container health
check), which deploys them; majors and failing PRs stay open for review. `.npmrc`
gives manual installs the same protection: `min-release-age=3` skips versions younger than 3 days and
`ignore-scripts=true` skips install scripts. Dependabot only bumps direct dependencies, so refresh the rest about once
a month with `npm update && npm run check` and commit the lockfile.

## Credits

- Car data: polovniautomobili.com, for personal use; nothing is republished.
- Places: [GeoNames](https://www.geonames.org) (CC BY 4.0) and PA's own city list.
- Font: Inter (SIL OFL).

## License

[MIT](../LICENSE) for the code. It grants no rights to polovniautomobili.com's data, photos or trademarks.
