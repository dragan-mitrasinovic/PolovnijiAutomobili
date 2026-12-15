export interface Config {
  port: number;
  host: string;
  dbPath: string;
  backupDir: string | null;
  /** Only trust forwarding headers from private or loopback peers. */
  trustProxy: boolean;
  maxStreams: number;
  maxStreamsPerIp: number;
  /** Null serves the API only. */
  staticDir: string | null;
  publicUrl: string;
  googleClientId: string | null;
  /** Valid only until the first admin signs in. */
  adminSetupToken: string | null;
  resendApiKey: string | null;
  mailFrom: string;
  /** Local development only. Never enable in production. */
  devLogin: boolean;
  collector: boolean;
  paIntervalMs: number;
  /** Requests per UTC day; zero means unlimited. */
  paDailyLimit: number;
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
