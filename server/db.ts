import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';
import { distanceKm } from '../shared/geo';

// Migrations are append-only: production databases run every one they haven't seen yet, in order.
export const MIGRATIONS: readonly string[] = [
  // v1 (1.0.0)
  `CREATE TABLE listings (
     id               INTEGER PRIMARY KEY,
     -- One car across reposts: the id of its first listing. Favorites, notes and hiding follow the car.
     vehicle_id       INTEGER NOT NULL,
     repost_of        INTEGER,
     -- 1 once a newer listing of the same car exists; search shows only the newest one.
     superseded       INTEGER NOT NULL DEFAULT 0,
     reposts          INTEGER NOT NULL DEFAULT 0,
     vehicle_since    INTEGER,
     first_price      INTEGER,
     status           TEXT    NOT NULL DEFAULT 'active',
     brand            TEXT    NOT NULL,
     model            TEXT    NOT NULL,
     title            TEXT    NOT NULL,
     year             INTEGER,
     price            INTEGER,
     currency         TEXT    NOT NULL DEFAULT '€',
     mileage          INTEGER,
     fuel             TEXT,
     gearbox          TEXT,
     chassis          TEXT,
     power_kw         INTEGER,
     power_hp         INTEGER,
     engine_cc        INTEGER,
     drive            TEXT,
     doors            TEXT,
     seats            TEXT,
     emission         INTEGER,
     color            TEXT,
     damaged          TEXT,
     origin           TEXT,
     registration     TEXT,
     registered_until INTEGER,
     conditions       TEXT    NOT NULL DEFAULT '[]',
     city             TEXT,
     lat              REAL,
     lon              REAL,
     seller_type      TEXT,
     dealer_name      TEXT,
     vin              TEXT,
     image            TEXT,
     images           TEXT    NOT NULL DEFAULT '[]',
     images_count     INTEGER NOT NULL DEFAULT 0,
     description      TEXT,
     equipment        TEXT    NOT NULL DEFAULT '[]',
     safety           TEXT    NOT NULL DEFAULT '[]',
     extra            TEXT    NOT NULL DEFAULT '{}',
     published_at     INTEGER,
     pa_updated_at    INTEGER,
     first_seen_at    INTEGER NOT NULL,
     last_seen_at     INTEGER NOT NULL,
     removed_at       INTEGER,
     details_at       INTEGER,
     details_stale    INTEGER NOT NULL DEFAULT 0,
     check_removed    INTEGER NOT NULL DEFAULT 0,
     source           TEXT    NOT NULL
   );
   CREATE INDEX listings_browse ON listings (status, superseded, published_at DESC);
   CREATE INDEX listings_model ON listings (brand, model, year);
   CREATE INDEX listings_vehicle ON listings (vehicle_id);
   CREATE INDEX listings_vin ON listings (vin) WHERE vin IS NOT NULL;
   CREATE INDEX listings_no_details ON listings (id) WHERE details_at IS NULL;
   CREATE INDEX listings_todo ON listings (id) WHERE details_stale = 1 OR check_removed = 1;
   CREATE TABLE listing_events (
     id         INTEGER PRIMARY KEY AUTOINCREMENT,
     listing_id INTEGER NOT NULL,
     at         INTEGER NOT NULL,
     kind       TEXT    NOT NULL,
     old_value  INTEGER,
     new_value  INTEGER
   );
   CREATE INDEX listing_events_listing ON listing_events (listing_id, at);
   CREATE INDEX listing_events_kind ON listing_events (kind, at);
   CREATE VIRTUAL TABLE listings_fts USING fts5 (body, content = '', contentless_delete = 1, tokenize = 'unicode61 remove_diacritics 2');
   CREATE TABLE drafts (
     id         INTEGER PRIMARY KEY,
     first_at   INTEGER NOT NULL,
     next_at    INTEGER NOT NULL,
     attempts   INTEGER NOT NULL DEFAULT 0
   );
   CREATE TABLE kv (
     key   TEXT PRIMARY KEY,
     value TEXT NOT NULL
   );
   CREATE TABLE users (
     id            INTEGER PRIMARY KEY AUTOINCREMENT,
     google_sub    TEXT    UNIQUE,
     email         TEXT    NOT NULL,
     name          TEXT    NOT NULL,
     role          TEXT    NOT NULL,
     home_city     TEXT    NOT NULL DEFAULT 'Beograd',
     quiet_start   INTEGER,
     quiet_end     INTEGER,
     alerts_paused INTEGER NOT NULL DEFAULT 0,
     last_email_at INTEGER,
     created_at    INTEGER NOT NULL,
     last_seen_at  INTEGER,
     removed_at    INTEGER
   );
   CREATE TABLE sessions (
     token_hash TEXT    PRIMARY KEY,
     user_id    INTEGER NOT NULL REFERENCES users (id),
     created_at INTEGER NOT NULL,
     renewed_at INTEGER NOT NULL,
     expires_at INTEGER NOT NULL
   );
   CREATE INDEX sessions_user ON sessions (user_id);
   CREATE TABLE invites (
     id         INTEGER PRIMARY KEY AUTOINCREMENT,
     token      TEXT    NOT NULL UNIQUE,
     email      TEXT    NOT NULL,
     created_by INTEGER REFERENCES users (id),
     created_at INTEGER NOT NULL,
     expires_at INTEGER NOT NULL,
     used_at    INTEGER,
     used_by    INTEGER REFERENCES users (id),
     revoked_at INTEGER
   );
   CREATE TABLE saved_searches (
     id         INTEGER PRIMARY KEY AUTOINCREMENT,
     user_id    INTEGER NOT NULL REFERENCES users (id),
     name       TEXT    NOT NULL,
     filters    TEXT    NOT NULL,
     sort       TEXT    NOT NULL,
     alerts     INTEGER NOT NULL DEFAULT 1,
     shared_by  INTEGER REFERENCES users (id),
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL,
     deleted_at INTEGER
   );
   CREATE INDEX saved_searches_user ON saved_searches (user_id);
   CREATE TABLE favorites (
     user_id      INTEGER NOT NULL REFERENCES users (id),
     vehicle_id   INTEGER NOT NULL,
     created_at   INTEGER NOT NULL,
     price_at_add INTEGER,
     PRIMARY KEY (user_id, vehicle_id)
   );
   CREATE INDEX favorites_vehicle ON favorites (vehicle_id);
   CREATE TABLE notes (
     user_id    INTEGER NOT NULL REFERENCES users (id),
     vehicle_id INTEGER NOT NULL,
     text       TEXT    NOT NULL,
     updated_at INTEGER NOT NULL,
     PRIMARY KEY (user_id, vehicle_id)
   );
   CREATE TABLE hidden (
     user_id    INTEGER NOT NULL REFERENCES users (id),
     vehicle_id INTEGER NOT NULL,
     created_at INTEGER NOT NULL,
     PRIMARY KEY (user_id, vehicle_id)
   );
   CREATE TABLE emails (
     id              INTEGER PRIMARY KEY AUTOINCREMENT,
     user_id         INTEGER REFERENCES users (id),
     kind            TEXT    NOT NULL,
     to_addr         TEXT    NOT NULL,
     subject         TEXT    NOT NULL,
     html            TEXT    NOT NULL,
     text            TEXT    NOT NULL,
     idem_key        TEXT    NOT NULL UNIQUE,
     status          TEXT    NOT NULL DEFAULT 'pending',
     attempts        INTEGER NOT NULL DEFAULT 0,
     next_attempt_at INTEGER NOT NULL,
     created_at      INTEGER NOT NULL,
     sent_at         INTEGER,
     error           TEXT
   );
   CREATE INDEX emails_pending ON emails (next_attempt_at) WHERE status = 'pending';
   CREATE TABLE notifications (
     id         INTEGER PRIMARY KEY AUTOINCREMENT,
     user_id    INTEGER NOT NULL REFERENCES users (id),
     key        TEXT    NOT NULL UNIQUE,
     kind       TEXT    NOT NULL,
     listing_id INTEGER,
     search_id  INTEGER,
     from_user  INTEGER,
     old_value  INTEGER,
     new_value  INTEGER,
     note       TEXT,
     created_at INTEGER NOT NULL,
     seen_at    INTEGER,
     email_id   INTEGER REFERENCES emails (id),
     -- 1: never emailed (alerts paused, too old by the time mail could go out).
     email_skip INTEGER NOT NULL DEFAULT 0
   );
   CREATE INDEX notifications_user ON notifications (user_id, id);
   CREATE INDEX notifications_unsent ON notifications (user_id) WHERE email_id IS NULL AND email_skip = 0;`,
  // v2 (1.0.7): new-car alerts of a saved search whose filters were edited count from the edit (null: from creation).
  `ALTER TABLE saved_searches ADD COLUMN alerts_since INTEGER;`,
  // v3 (1.0.7): the feed. Saved searches are in it unless left out; when each person last looked at it.
  `ALTER TABLE saved_searches ADD COLUMN in_feed INTEGER NOT NULL DEFAULT 1;
   ALTER TABLE users ADD COLUMN feed_seen_at INTEGER;`,
  // v4 (1.0.12): feedback emails to the admin carry the sender's address, so replying goes straight to them.
  `ALTER TABLE emails ADD COLUMN reply_to TEXT;`,
  // v5 (1.0.14): telemetry. Requests to PA per hour by outcome, and a timeline of the collector's events.
  `CREATE TABLE pa_hourly (
     hour           INTEGER PRIMARY KEY,
     requests       INTEGER NOT NULL DEFAULT 0,
     refused        INTEGER NOT NULL DEFAULT 0,
     server_errors  INTEGER NOT NULL DEFAULT 0,
     network_errors INTEGER NOT NULL DEFAULT 0,
     latency_ms     INTEGER NOT NULL DEFAULT 0,
     new_cars       INTEGER NOT NULL DEFAULT 0,
     backoff_min    INTEGER NOT NULL DEFAULT 0,
     paused_min     INTEGER NOT NULL DEFAULT 0
   );
   CREATE TABLE collector_events (
     id     INTEGER PRIMARY KEY AUTOINCREMENT,
     at     INTEGER NOT NULL,
     kind   TEXT    NOT NULL,
     detail TEXT    NOT NULL
   );
   CREATE INDEX collector_events_at ON collector_events (at);`,
  // v6 (1.0.16): when a nightly sweep first missed an active car; missed again on a later night, it counts as removed.
  `ALTER TABLE listings ADD COLUMN missed_at INTEGER;`,
  // v7: newest sorts by listing id, not published_at. Include vehicle_id for the count that excludes hidden cars.
  `CREATE INDEX listings_newest ON listings (status, superseded, id DESC, vehicle_id);
   CREATE INDEX listings_facets ON listings (status, superseded, brand, model);
   CREATE INDEX listings_backfill ON listings (status, id DESC) WHERE details_at IS NULL;
   ANALYZE listings;`,
];

export const SCHEMA_VERSION = MIGRATIONS.length;

export type Row = Record<string, SQLInputValue>;

export class Store {
  readonly db: DatabaseSync;
  private readonly cache = new Map<string, StatementSync>();
  /** Writes read their row ids as BigInt: an FTS delete can report a row id beyond Number's safe range. */
  private readonly writes = new Map<string, StatementSync>();
  private depth = 0;

  constructor(path: string, opts: { beforeMigrate?: (store: Store, from: number, to: number) => void } = {}) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
    if (path !== ':memory:') this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
    this.db.function('dist_km', { deterministic: true }, (lat1, lon1, lat2, lon2) =>
      typeof lat1 === 'number' && typeof lon1 === 'number' && typeof lat2 === 'number' && typeof lon2 === 'number'
        ? distanceKm(lat1, lon1, lat2, lon2)
        : null,
    );
    this.migrate(opts.beforeMigrate);
  }

  private migrate(before?: (store: Store, from: number, to: number) => void): void {
    const { user_version: version } = this.db.prepare('PRAGMA user_version').get() as { user_version: number };
    if (version > MIGRATIONS.length) {
      this.db.close();
      throw new Error(
        `The database is at schema v${version}, but this code only knows v${MIGRATIONS.length}. Refusing to start: run a newer version.`,
      );
    }
    if (version > 0 && version < MIGRATIONS.length && before) {
      try {
        before(this, version, MIGRATIONS.length);
      } catch (err) {
        this.db.close();
        throw err;
      }
    }
    this.db.exec('PRAGMA foreign_keys = OFF');
    try {
      for (let v = version; v < MIGRATIONS.length; v++) {
        this.db.exec('BEGIN IMMEDIATE');
        try {
          this.db.exec(MIGRATIONS[v]!);
          if (this.db.prepare('PRAGMA foreign_key_check').all().length > 0) throw new Error(`Migration v${v + 1} broke foreign keys.`);
          this.db.exec(`PRAGMA user_version = ${v + 1}`);
          this.db.exec('COMMIT');
        } catch (err) {
          this.db.exec('ROLLBACK');
          throw err;
        }
      }
    } finally {
      this.db.exec('PRAGMA foreign_keys = ON');
    }
  }

  /** A prepared statement, cached by its SQL text. */
  q(sql: string): StatementSync {
    let s = this.cache.get(sql);
    if (!s) this.cache.set(sql, (s = this.db.prepare(sql)));
    return s;
  }

  get<T>(sql: string, ...params: SQLInputValue[]): T | undefined {
    return this.q(sql).get(...params) as T | undefined;
  }

  all<T>(sql: string, ...params: SQLInputValue[]): T[] {
    return this.q(sql).all(...params) as T[];
  }

  /** Runs a statement; returns the number of changed rows and the last inserted row id. */
  run(sql: string, ...params: SQLInputValue[]): { changes: number; id: number } {
    let s = this.writes.get(sql);
    if (!s) {
      s = this.db.prepare(sql);
      s.setReadBigInts(true);
      this.writes.set(sql, s);
    }
    const r = s.run(...params);
    return { changes: Number(r.changes), id: Number(r.lastInsertRowid) };
  }

  /** Runs `fn` in one transaction (all or nothing). Nested calls join the outer transaction. */
  transaction<T>(fn: () => T): T {
    if (this.depth > 0) return fn();
    this.db.exec('BEGIN IMMEDIATE');
    this.depth++;
    try {
      const out = fn();
      this.db.exec('COMMIT');
      return out;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    } finally {
      this.depth--;
    }
  }

  kvGet<T>(key: string): T | null {
    const row = this.get<{ value: string }>('SELECT value FROM kv WHERE key = ?', key);
    return row ? (JSON.parse(row.value) as T) : null;
  }

  kvSet(key: string, value: unknown): void {
    this.run('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value));
  }

  /** Consistent snapshot of the live database (safe while it is in use). */
  backupTo(file: string): void {
    this.db.prepare('VACUUM INTO ?').run(file);
  }

  close(): void {
    if (this.db.isOpen) this.db.close();
  }
}
