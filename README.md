<div align="center">

# PolovnijiAutomobili 🚗📉

**A better way to browse Serbia's biggest used-car marketplace.**<br>
Honest search, full price history, market analysis and alerts that arrive within minutes.

[![CI](https://github.com/dragan-mitrasinovic/PolovnijiAutomobili/actions/workflows/ci.yml/badge.svg)](https://github.com/dragan-mitrasinovic/PolovnijiAutomobili/actions/workflows/ci.yml)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6?logo=typescript&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-26-5fa04e?logo=nodedotjs&logoColor=white)
![React](https://img.shields.io/badge/React-19-61dafb?logo=react&logoColor=black)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

<img src="docs/screenshots/search-desktop.webp" alt="Search with the filter sidebar on a wide screen" width="900">

</div>

## Why

On [polovniautomobili.com](https://www.polovniautomobili.com), every paid ad comes before every regular one, whatever
you sort by. For a VW Golf that's the first ~900 results; without filters you never reach a regular ad at all. Price
changes aren't shown, a car that's deleted and posted again looks brand new, and saved-search emails arrive late and
link to a page of recommendations.

PolovnijiAutomobili keeps its own continuously updated index of every car listing and builds what's missing on top
of it. It's a private, invite-only app I built for myself and a few friends; this repository is the full source.

## Screenshots

<table>
  <tr>
    <td align="center"><img src="docs/screenshots/listing-top.webp" width="180" alt="Listing"><br><sub>Listing with a price drop and repost history</sub></td>
    <td align="center"><img src="docs/screenshots/listing-market.webp" width="180" alt="Market position"><br><sub>Where its price sits among similar cars</sub></td>
    <td align="center"><img src="docs/screenshots/market.webp" width="180" alt="Market view"><br><sub>Market view for any search</sub></td>
    <td align="center"><img src="docs/screenshots/feed.webp" width="180" alt="Feed"><br><sub>One feed for all saved searches</sub></td>
    <td align="center"><img src="docs/screenshots/search-dark.webp" width="180" alt="Dark theme"><br><sub>Phone layout, dark theme</sub></td>
  </tr>
</table>

<sub>The app's UI is in Serbian. Listing data and photos shown belong to polovniautomobili.com and its sellers.</sub>

## Features

- **Honest search.** Only your filters and your sort count, with no paid placement. More than 20 filters, plus
  keyword search over titles and descriptions.
- **Price history.** Every price change, removal and return of every car. Reposts are detected by VIN, or by a
  fingerprint of the car when there's no VIN, and merged into one car with its original price and first-seen date.
- **Market analysis.** For the whole market or any search: price against year or mileage, the median price per year,
  how fast those cars sell, weekly trends and the biggest price drops. Each listing shows where its price sits among
  similar cars, and you can choose what counts as similar.
- **Fast alerts.** Unlimited saved searches. An email within about 10 minutes of a matching car being posted, getting
  cheaper or reposted, with quiet hours and batching.
- **Feed, favorites, notes, comparison** of up to 4 cars side by side, and sharing cars and searches with friends.
- **Live updates** over Server-Sent Events, installable to the home screen, and light and dark themes.

## Engineering highlights

- **A light, polite collector.** A single priority-queued throttle sends one request at a time, 4 s apart, with a
  daily cap. It backs off exponentially on any refusal, emails the admins if trouble lasts, and records per-hour
  telemetry that's charted on the admin page.
- **New cars in minutes, not hours.** The collector follows the site-wide listing ID counter. It probes new IDs and
  detects the counter's frontier, falls back to the sitemap, and rechecks watched cars hourly. A nightly sweep
  covers a third of all brands, so every car is seen every three nights.
- **Each alert exactly once.** Every alert has a unique key. A transactional email outbox stores each email before
  sending it, with idempotency keys, retries with backoff, per-person rate limits, quiet hours and quota awareness.
- **One small container.** The server bundles to a single dependency-free file on Node's built-in `node:sqlite`
  (WAL, FTS5, append-only migrations). One process serves the API, the collector, the SSE stream and the static app.
- **Security.** Google ID tokens are verified server-side (signature, audience, issuer, expiry). Sessions are stored
  as SHA-256 hashes, invites are tied to one email address, and writes are checked for their origin and rate limited.
  No personal data about sellers is ever stored.
- **Tested and automated.** 106 Vitest tests cover the rules, the collector against a fake upstream, search, alerts,
  mail, auth and the API. CI typechecks, tests, builds the Docker image and waits for its health check. Dependabot
  updates wait out a cooldown, and installs skip lifecycle scripts.

## Tech stack

| Layer | Tools |
|---|---|
| Frontend | React 19, Vite, Tailwind CSS 4, Motion, custom SVG charts |
| Backend | Node.js 26, Hono, zod, `node:sqlite` with FTS5, Server-Sent Events |
| Auth & email | Google Identity Services, Resend |
| Tooling | TypeScript (strict), Vitest, esbuild |
| Delivery | Docker (multi-stage, non-root, health check), GitHub Actions, Dependabot, Coolify |

## Architecture

```mermaid
flowchart TB
  PA[(polovniautomobili.com)] -->|"throttled HTTPS · 1 request / 4 s · daily cap"| C[Collector<br>probe · sitemap · watched · sweep · details]
  C --> I[Ingest<br>normalize · detect reposts · record events]
  I --> DB[(SQLite + FTS5)]
  I --> AL[Alerts<br>exactly once]
  AL --> OB[Email outbox] --> RS[Resend]
  AL --> HUB[SSE hub]
  DB <--> API[Hono API]
  API <-->|JSON| WEB[React web app]
  HUB -->|live updates| WEB
```

```
server/
  index.ts          wiring: store, collector, alerts, mailer, app; graceful shutdown
  app.ts            Hono API, live stream, static web app
  collector/        upstream client, throttle, jobs (probe, sitemap, sweep…), normalize, ingest
  search.ts         filters → SQL (search and alert matching share it)
  alerts.ts         who hears about what, exactly once
  market.ts         market overview and a listing's market position
  mail/             outbox, Resend client, email templates
  auth.ts           Google ID tokens, accounts, invites, sessions
  telemetry.ts      upstream requests per hour, the collector's event timeline
  db.ts             node:sqlite store, numbered migrations
shared/             filters, time, geo, statistics, wire types (used by server and UI)
web/src/
  screens/          search, listing, feed, market, favorites, compare, alerts, profile, admin
  components/       charts, gallery, filter sheet, listing card, UI kit
  lib/              API client, live stream, router, state, theme
scripts/            server build, smoke test, icon and place-data generators
```

## Getting started

Requires Node.js 26.

```bash
npm install
npm test                 # 106 tests, no network needed
npm run check            # typecheck + tests + build

# API on :3000 and the web app on :5173, without contacting the upstream site,
# with a local sign-in by name (loopback only):
COLLECTOR=off DEV_LOGIN=1 npm run dev
```

Configuration, the full API, the collector's schedules and deployment are described in
**[docs/DOCUMENTATION.md](docs/DOCUMENTATION.md)**. Release history is in [CHANGELOG.md](CHANGELOG.md).

## Disclaimer

This is a personal, non-commercial project shared as a code sample. It is not affiliated with or endorsed by
polovniautomobili.com. The deployed instance is private and republishes nothing. If you run this code, you are
responsible for complying with polovniautomobili.com's terms of use; don't run the collector against the site
without their permission.

## License

[MIT](LICENSE) for the code. It grants no rights to polovniautomobili.com's data, photos or trademarks.
