import { serve } from '@hono/node-server';
import { randomBytes } from 'node:crypto';
import { Alerts } from './alerts';
import { createApp } from './app';
import { Accounts, GoogleVerifier } from './auth';
import { backupBeforeMigration, removeDailyBackups } from './backup';
import { Collector } from './collector/collector';
import { Ingest } from './collector/ingest';
import { PaClient } from './collector/pa';
import { Throttle } from './collector/throttle';
import { loadConfig } from './config';
import { Store } from './db';
import { Hub } from './hub';
import { Mailer } from './mail/mailer';
import { RateLimiter } from './ratelimit';
import { Telemetry } from './telemetry';
import { VERSION } from './version';
import { HOUR, MINUTE, localParts } from '../shared/time';

/** UTC, to the second: Coolify's log view has no timestamps of its own. */
const stamp = () => new Date().toISOString().replace(/\.\d+Z$/, 'Z');
const log = (...args: unknown[]) => console.log(stamp(), '[polovnijiautomobili]', ...args);
const logError = (...args: unknown[]) => console.error(stamp(), '[polovnijiautomobili]', ...args);

const config = loadConfig();
const clock = () => Date.now();
const store = new Store(config.dbPath, {
  beforeMigrate: (opened, from, to) => {
    if (config.backupDir) log('backup before migrating the schema written to', backupBeforeMigration(opened, config.backupDir, from, to));
  },
});

// Signs unsubscribe links; generated once and kept in the database.
let secret = store.kvGet<string>('secret');
if (!secret) {
  secret = randomBytes(32).toString('base64url');
  store.kvSet('secret', secret);
}

const telemetry = new Telemetry(store, clock);
const hub = new Hub();
const limiter = new RateLimiter(clock);
const accounts = new Accounts(store, clock, config.adminSetupToken);
const mailer = new Mailer(store, clock, { apiKey: config.resendApiKey, from: config.mailFrom, publicUrl: config.publicUrl }, secret, undefined, log);
const alerts = new Alerts(store, clock, {
  inbox: (userId) => {
    const unseen = store.get<{ n: number }>('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND seen_at IS NULL', userId)!.n;
    hub.sendToUser(userId, { type: 'inbox', unseen });
    mailer.kick();
  },
  listingsAdded: (n) => {
    hub.listingsAdded(n);
    telemetry.newCars(n);
  },
});
const ingest = new Ingest(store, clock, alerts);
const throttle = new Throttle(config.paIntervalMs, clock);
const pa = new PaClient(throttle, undefined, {
  clock,
  observer: (r) => telemetry.request(r.outcome, r.ms, r.refusal),
  dailyLimit: config.paDailyLimit,
  onDailyLimit: (until) => {
    log(`daily limit of ${config.paDailyLimit} requests to PA reached, waiting until ${new Date(until).toISOString()}`);
    telemetry.event('daily_limit', `${config.paDailyLimit} zahteva danas (UTC), čeka do ${hhmm(until)}`);
  },
});

/** "14:00" in Belgrade. */
const hhmm = (ms: number) => {
  const p = localParts(ms);
  return `${String(p.h).padStart(2, '0')}:${String(p.mi).padStart(2, '0')}`;
};

/** What the admins need to judge a refusal: the last error, the numbers since the previous full hour, the last refusal. */
function blockedReport(lastError: string): string {
  const start = Math.floor((clock() - HOUR) / HOUR) * HOUR;
  const t = telemetry.since(start);
  const refusal = telemetry.lastEvent('refused');
  return [
    'Kolektor već pola sata ne može da preuzme podatke sa polovniautomobili.com i čeka sve duže između pokušaja (do 30 min).',
    '',
    `Poslednja greška: ${lastError}`,
    `Od ${hhmm(start)}: ${t.requests} zahteva, ${t.refused} odbijenih (403/429), ${t.serverErrors} grešaka servera (5xx), ${t.networkErrors} bez odgovora (timeout/mreža), prosečan odgovor ${t.avgMs ?? '–'} ms.`,
    refusal ? `Poslednje odbijanje (${hhmm(refusal.at)}): ${refusal.detail}` : 'Odbijanja nije bilo (samo greške servera ili mreže).',
    `Razmak između zahteva: ${config.paIntervalMs} ms. Zahteva danas (UTC): ${pa.requestsToday} od najviše ${config.paDailyLimit || '∞'}.`,
    '',
    'Istorija po satima i svi događaji su na admin strani.',
  ].join('\n');
}

const collector = config.collector
  ? new Collector({
      store,
      ingest,
      pa,
      throttle,
      clock,
      log,
      watched: () => alerts.watched(),
      probeIntervalMs: config.probeIntervalMs,
      event: (kind, detail) => telemetry.event(kind, detail),
      onAlarm: (kind, detail) => {
        const at = new Date(clock()).toISOString().slice(0, 13);
        if (kind === 'blocked') {
          mailer.notifyAdmins('⚠️ PolovnijiAutomobili: polovniautomobili.com nas odbija', blockedReport(detail), `alarm:blocked:${at}`);
        } else mailer.notifyAdmins('✅ PolovnijiAutomobili: kolektor ponovo radi', `${detail}\nIstorija po satima i svi događaji su na admin strani.`, `alarm:recovered:${at}`);
      },
    })
  : null;

const app = createApp({
  store,
  hub,
  limiter,
  clock,
  accounts,
  alerts,
  mailer,
  google: config.googleClientId ? new GoogleVerifier(config.googleClientId, clock) : null,
  collector,
  telemetry,
  requestsToday: () => pa.requestsToday,
  secret,
  config,
  logError: (err) => logError(err),
});

const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
  const web = config.staticDir ? `web app from ${config.staticDir}` : 'API only';
  const commit = process.env.SOURCE_COMMIT ? ` (commit ${process.env.SOURCE_COMMIT.slice(0, 7)})` : '';
  log(`v${VERSION}${commit} listening on http://${info.address}:${info.port} — ${web}, db ${config.dbPath}`);
  log(
    `collector ${collector ? 'on' : 'off'}, Google sign-in ${config.googleClientId ? 'on' : 'not configured'}, email ${config.resendApiKey ? 'on' : 'not configured'}${config.devLogin ? ', DEV LOGIN ON (local requests only)' : ''}`,
  );
  if (config.adminSetupToken && !accounts.hasAdmin()) log(`admin setup link: ${config.publicUrl}/?setup=<ADMIN_SETUP_TOKEN>`);
  telemetry.event(
    'start',
    `v${VERSION}${commit}, razmak između zahteva ${config.paIntervalMs} ms, najviše ${config.paDailyLimit || '∞'} dnevno, kolektor ${collector ? (collector.paused ? 'pauziran' : 'uključen') : 'isključen'}`,
  );
});

collector?.start();
mailer.start();

/** An hourly summary in the log, so the sync's progress can be followed without signing in (e.g. in Coolify). */
function logStatus(): void {
  if (!collector) return;
  const n = (sql: string) => store.get<{ n: number }>(sql)!.n;
  const start = Math.floor((clock() - HOUR) / HOUR) * HOUR;
  const t = telemetry.since(start);
  const job = (name: string) => {
    const r = store.kvGet<{ at: number; ok: boolean }>(`job.${name}`);
    return r ? `${new Date(r.at).toISOString().slice(5, 16)}${r.ok ? '' : ' FAILED'}` : 'never';
  };
  log(
    `status: ${n("SELECT COUNT(*) AS n FROM listings WHERE status = 'active' AND superseded = 0")} active ` +
      `(PA said ${store.kvGet<number>('collector.lastSweepTotal') ?? '?'} at the last sweep), ` +
      `${n('SELECT COUNT(*) AS n FROM listings WHERE details_at > 0')} with details, ` +
      `${n("SELECT COUNT(*) AS n FROM listings WHERE (details_at IS NULL AND status = 'active') OR details_stale = 1 OR check_removed = 1")} waiting for details, ` +
      `${n("SELECT COUNT(*) AS n FROM listings WHERE status = 'removed'")} removed, ` +
      `${n(`SELECT COUNT(*) AS n FROM listings WHERE first_seen_at > ${clock() - 24 * HOUR}`)} new in 24 h; ` +
      `PA ${collector.healthState.state}, ${pa.requestsToday} requests today` +
      `${collector.paused ? ', PAUSED' : ''}; since ${new Date(start).toISOString().slice(11, 16)}: ${t.requests} requests, ` +
      `${t.refused} refused, ${t.serverErrors} 5xx, ${t.networkErrors} network, avg ${t.avgMs ?? '-'} ms; ` +
      `last probe ${job('probe')}, sweep ${job('sweep')} (UTC)`,
  );
}
setTimeout(logStatus, 60_000).unref();
setInterval(logStatus, HOUR).unref();

// Minutes in backoff or paused, for the admin page's history.
setInterval(() => {
  if (collector) telemetry.sample(collector.paused ? 'paused' : collector.healthState.state === 'backoff' ? 'backoff' : 'running');
}, MINUTE).unref();

function housekeeping(): void {
  accounts.pruneSessions();
  mailer.prune();
  telemetry.prune();
  store.run('DELETE FROM notifications WHERE created_at < ?', clock() - 365 * 24 * HOUR);
}

// The host backs up the disk; the app only snapshots right before a schema migration (see backup.ts).
if (config.backupDir) {
  const removed = removeDailyBackups(config.backupDir);
  if (removed) log(`removed ${removed} daily backup(s) from older versions`);
}
setInterval(housekeeping, 24 * HOUR).unref();

let shuttingDown = false;
function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  log(`${signal} received, shutting down`);
  telemetry.event('stop', signal);
  collector?.stop();
  mailer.stop();
  hub.close();
  server.close(() => {
    store.close();
    process.exit(0);
  });
  if ('closeIdleConnections' in server) server.closeIdleConnections();
  setTimeout(() => {
    store.close();
    process.exit(0);
  }, 3000).unref();
}
// A bug in a background job must not take the web app down with it.
process.on('unhandledRejection', (err) => logError('unhandled rejection', err));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
