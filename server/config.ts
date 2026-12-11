export interface Config {
  port: number;
  host: string;
  dbPath: string;
  /** Where pre-migration snapshots go; null disables them. */
  backupDir: string | null;
  /** Read the client IP from X-Forwarded-For when the request comes from a reverse proxy on a loopback or private address. */
  trustProxy: boolean;
  maxStreams: number;
  maxStreamsPerIp: number;
  /** Built web app to serve (static files with SPA fallback); null serves the API only. */
  staticDir: string | null;
  /** Where the app is reachable; used in emails and invite links. */
  publicUrl: string;
  googleClientId: string | null;
  /** The first Google account to sign in with `?setup=<token>` becomes the admin (only while there is none). */
  adminSetupToken: string | null;
  resendApiKey: string | null;
  mailFrom: string;
  /** Sign in without Google, only from this machine (never set in production). */
  devLogin: boolean;
  /** Run the polovniautomobili.com collector (off in tests and for UI-only development). */
  collector: boolean;
  /** Minimum pause between two requests to polovniautomobili.com. */
  paIntervalMs: number;
  /** Requests to polovniautomobili.com per UTC day; past it, everything waits for midnight. 0: no limit. */
  paDailyLimit: number;
  /** How often new listing IDs are probed. */
  probeIntervalMs: number;
}

function num(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error(`Expected a number, got "${value}"`);
  return n;
}

const text = (value: string | undefined) => (value && value.trim() ? value.trim() : null);

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = num(env.PORT, 3000);
  return {
    port,
    host: env.HOST || '127.0.0.1',
    dbPath: env.DB_PATH || 'data/polovnijiautomobili.db',
    backupDir: env.BACKUP_DIR === 'off' ? null : env.BACKUP_DIR || 'data/backups',
    trustProxy: env.TRUST_PROXY !== 'false',
    maxStreams: num(env.MAX_STREAMS, 200),
    maxStreamsPerIp: num(env.MAX_STREAMS_PER_IP, 20),
    staticDir: env.STATIC_DIR || null,
    publicUrl: (env.PUBLIC_URL || `http://localhost:${env.NODE_ENV === 'production' ? port : 5173}`).replace(/\/$/, ''),
    googleClientId: text(env.GOOGLE_CLIENT_ID),
    adminSetupToken: text(env.ADMIN_SETUP_TOKEN),
    resendApiKey: text(env.RESEND_API_KEY),
    mailFrom: text(env.MAIL_FROM) ?? 'PolovnijiAutomobili <onboarding@resend.dev>',
    devLogin: env.DEV_LOGIN === '1',
    collector: env.COLLECTOR !== 'off',
    paIntervalMs: num(env.PA_INTERVAL_MS, 4000),
    paDailyLimit: num(env.PA_DAILY_LIMIT, 20_000),
    probeIntervalMs: num(env.PROBE_INTERVAL_MS, 10 * 60_000),
  };
}
