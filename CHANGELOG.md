# Changelog

All notable changes to PolovnijiAutomobili. The in-app "Šta je novo" (`web/src/lib/changelog.ts`) mirrors this file.

## [1.0.16] - 2026-12-11

### Changed

- The collector is gentler on polovniautomobili.com, with shorter runs instead of a 9-hour full sweep at the 2.5 s
  pace:
  - Requests are at least 4 s apart (`PA_INTERVAL_MS` default 4000), at most 900 an hour.
  - A daily limit of 20,000 requests per UTC day (`PA_DAILY_LIMIT`, 0 turns it off). Past it, everything waits for
    midnight; the admin timeline gets a `daily_limit` event.
  - The sweep runs every night over a third of the brands (by number of active cars, each brand keeping its part)
    instead of every brand every second night: about 1.5 hours a night, and each car is seen every three nights. The
    first fill still covers every brand.
  - An active car missing from the sweep no longer gets a detail request each. The first miss is noted (schema v6:
    `listings.missed_at`); missed again on its next night (three nights later), the car counts as removed as of the
    first miss. Showing up in between starts over. Favorites and saved-search matches are still rechecked hourly.

## [1.0.15] - 2026-12-09

### Added

- A banner at the top of the app while the admin has the collector paused: collecting is paused for now, and new cars
  and price changes aren't coming in. It appears and goes away live: the stream's `hello` carries `collectorPaused`,
  and pausing or resuming broadcasts a new `collector` message.

## [1.0.14] - 2026-12-09

### Added

- Collector telemetry, kept in the database for 90 days (schema v5: `pa_hourly`, `collector_events`), so what
  happened survives restarts and redeploys: requests to PA per hour by outcome (answered; refused, meaning a 403
  without a listing's status, a 429 or a Cloudflare challenge; 5xx; no answer), the mean response time, new cars, and
  the minutes spent in backoff or paused. Also a timeline of events: server start (with the version and the request
  interval), stop, pause and resume, backoff, recovery, alarm, failed jobs, and refusals with what they looked like
  (status, `server`, `cf-ray`, `cf-mitigated`, `retry-after`, page title).
- Admin page: "Istorija kolektora", with a chart of the last 48 hours, 7 or 30 days, totals and the event timeline.
  New `GET /api/admin/telemetry?days=2|7|30`.

### Changed

- The "PA is refusing us" email now has the numbers since the previous full hour, the last refusal's details, the
  request interval and today's requests. The recovery email says how long the trouble lasted.
- Log lines start with a UTC timestamp. The hourly status line adds the requests and errors since the previous full
  hour, and whether the collector is paused.

## [1.0.13] - 2026-12-07

### Added

- Wide screens (1024px and up): the search filters are always visible in a sidebar next to the results and apply as
  you change them (text fields after a short pause), and the results come two per row. Phones are unchanged.

### Changed

- A listing's photos go round: after the last one comes the first and before the first the last (arrows, swipes,
  keys, trackpad), on the listing and full screen.
- The feed has no time limit any more: every car for sale that matches the searches in it, newest first, loaded as
  you scroll (it used to stop at 14 days). `FeedDTO.days` is gone.

## [1.0.12] - 2026-12-02

### Added

- "Predlozi i komentari" at the bottom of the profile: a form for ideas, improvements, problems or any comment. Each
  message is emailed to the admins right away with the sender's name, the time and the app version, and replying to
  that email goes straight to the sender (`Reply-To`). At most 5 per person per hour. New `POST /api/feedback`;
  schema v4 adds `emails.reply_to`.

## [1.0.11] - 2026-12-01

### Added

- A listing's "Cena u odnosu na tržište" can be adjusted: quick toggles for exact year, same gearbox, fuel or body,
  similar mileage (±25%) or power (±15%), and "Prilagodi" for every filter that makes sense in a price comparison
  (brands and models, year, mileage, power, engine size, fuel, gearbox, body, drive, emission class, distance,
  seller, damage, condition tags, registration, keywords). Price, colour, posting date and price-drop filters are
  left out. The choice applies to that car only and isn't remembered; with fewer than 5 similar cars a note says so.
  "Otvori u tržištu" opens the market view with the same filters. New `GET /api/listings/:id/market?f=<filters json>`.

## [1.0.10] - 2026-12-01

### Fixed

- Editing a saved search's filters renames it when it still has its automatic name (e.g. "Opel" becomes
  "do 8.000 €"). A name you picked yourself stays.

## [1.0.9] - 2026-12-01

### Added

- The market view takes any of the search filters, not just a brand and model: e.g. only automatics, diesels or cars
  under 150,000 km, across several brands or the whole market. Status, posting date and price-drop filters are left
  out (the stats always cover active and removed cars), hidden cars still count, and a note warns when fewer than 10
  cars are for sale. "Analiziraj tržište" on the search screen and in a saved search's menu opens it with those
  filters. `/api/market` and `/api/market/drops` take `?f=<filters json>` instead of `brand`/`model`.

### Changed

- Market stats for broad filters stay fast: price histories for the weekly median come from at most 5,000 cars,
  spread evenly (the weekly counts still include every car), and results are kept for 5 minutes.

## [1.0.8] - 2026-12-01

### Fixed

- Sold and deleted cars are marked as removed. PA answers a taken-down listing the way it answers a draft (403 with a
  status), so removal checks left them active and every sweep checked them again; the count of active cars kept
  growing past PA's. Status `deleted` or `inactive` now means removed.
- Cars offered for trade are no longer fetched again on every sweep and hourly recheck: search results add
  " (može zamena)" to their title, which made them look edited each time. The note is dropped from the title.

## [1.0.7] - 2026-11-30

### Added

- A **Feed** tab: the cars published in the last 14 days that match any of your saved searches, newest first, each
  car once with the searches it matches. All saved searches are in it unless left out (in the feed's "Pretrage" sheet
  or a search's menu; alerts stay as they are). What's new since your last visit is marked "Novo" with a line where
  it ends, and the tab shows how many new cars are waiting (schema v3: `saved_searches.in_feed`, `users.feed_seen_at`).
- Inviting a friend emails them the invite right away, with what the app does and a button to sign in; the admin
  page shows whether the email went out. Revoking an invite cancels an email that hasn't gone out yet.
- Saved searches can be edited: "Izmeni filtere" opens one on the search screen, where the filters and sort can be
  changed with the results updating live, then saved (or cancelled) with its name, alerts and history kept. After
  new filters, alerts are about cars that appear from then on (schema v2: `saved_searches.alerts_since`).

### Fixed

- A swipe on the photos, however hard, moves exactly one photo without flying past and being pulled back; the photo
  follows the finger, and quick swipes in a row each move one photo. A sideways trackpad swipe moves one photo too.
- The theme switch changes everything at once, including the Google sign-in button (it kept the old theme until a
  reload), and a theme picked in another tab applies here too.

## [1.0.6] - 2026-11-29

### Fixed

- The photo counter follows the photo being looked at, on the listing and in full screen.
- One swipe moves exactly one photo, however hard (scroll-snap-stop, plus a guard for browsers that ignore it).
- Full screen on a computer: arrow keys and Escape work at once (no click needed first), arrow buttons on the photos,
  and the page behind no longer scrolls or shows its scrollbar. Closing it returns to the same photo on the listing.

### Added

- An hourly status line in the server log (listings, details backlog, removed, new in 24 h, PA health, requests
  today, last probe and sweep), so the sync can be followed in Coolify's logs.

## [1.0.5] - 2026-11-29

### Changed

- The sort order is picked from a bottom sheet in the app's style instead of the system dropdown.

## [1.0.4] - 2026-11-29

### Added

- A search field for models in the brand and model picker (accents don't matter).

### Changed

- The "new listings, refresh" hint, which counts new cars across the whole site, shows only for the unfiltered list.
- A plain, factual message when a search has no results.

## [1.0.3] - 2026-11-29

### Changed

- Lighter on polovniautomobili.com (about 7–10k requests a day instead of 15–25k): the probe asks about each new id as
  an auto part first (most are), runs every 10 minutes instead of 5, the full sweep runs every second night, and
  requests are 2.5 s apart instead of 1.2 s. The hourly recheck of favorites and alert matches is capped at 600
  requests. New cars now arrive within about 10 minutes.

## [1.0.2] - 2026-11-29

### Changed

- No more daily database copies (the host backs up the server's disk); the existing ones are deleted on start.
  A snapshot is still taken right before a schema migration, and the newest 2 of those are kept.

## [1.0.1] - 2026-11-29

### Fixed

- The "Sign in with Google" button is in Serbian Latin script (Google's own locale option gave Cyrillic).

## [1.0.0] - 2026-11-28

### Added

- Every car listing on polovniautomobili.com, kept in sync by a collector: new listings within
  minutes (probing PA's listing id counter), an hourly safety net from PA's newest sitemap, an hourly recheck of
  favorites and saved-search matches, and a nightly sweep of every car (split by brand and year around PA's
  7,500-result cap). Full details (description, equipment, photos) for every car, with phone numbers and emails
  removed from the text and nothing kept about private sellers.
- Honest search: every PA filter plus distance from home, keywords in the description, days since posting, price
  drops and the archive of removed cars; sorting by real publish order, price, mileage, year, power or biggest drop.
  Paid placement plays no part.
- History per car: every price change, removal and return, and reposts (same VIN, or the same car by its
  fingerprint within 60 days) merged into one car with its first price and first-seen date.
- Market view per brand and model: price against year or mileage, median price per year, time on market, weekly
  trend and the biggest price drops; each listing shows where its price sits among similar cars.
- Alerts by email: unlimited saved searches; new matches, price drops and reposts, plus every price change, removal
  and repost of favorites. At most one combined email per person every 15 minutes, optional quiet hours, one-click
  pause, links straight to the listing. Everything also lands in the in-app inbox.
- Favorites, private notes, hiding cars (reposts stay hidden too), side-by-side comparison of up to 4 cars, and
  sending cars or saved searches to friends.
- Private access: Google sign-in, admin setup link, email-bound invites, one-year sessions; admin page with the
  collector's health, people and invites.
- Light and dark themes, phone-first layout, live "new cars" hint, update prompt and a little Yugo.
