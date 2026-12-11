import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify as verifySignature, type KeyObject, type webcrypto } from 'node:crypto';

type JsonWebKey = webcrypto.JsonWebKey;
import { DAY } from '../shared/time';
import type { MeDTO, Role } from '../shared/types';
import type { Store } from './db';

export const SESSION_COOKIE = 'pa_session';
export const SESSION_TTL = 365 * DAY;
/** Sessions are extended at most once a day (sliding expiry). */
const RENEW_AFTER = DAY;
export const INVITE_TTL = 7 * DAY;

export interface UserRow {
  id: number;
  google_sub: string | null;
  email: string;
  name: string;
  role: Role;
  home_city: string;
  quiet_start: number | null;
  quiet_end: number | null;
  alerts_paused: number;
  last_email_at: number | null;
  created_at: number;
  last_seen_at: number | null;
  removed_at: number | null;
}

export function toMe(u: UserRow): MeDTO {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    role: u.role,
    homeCity: u.home_city,
    quietStart: u.quiet_start,
    quietEnd: u.quiet_end,
    alertsPaused: u.alerts_paused === 1,
  };
}

// --- Google ID tokens ------------------------------------------------------------------------------

export interface GoogleIdentity {
  sub: string;
  email: string;
  name: string;
}

export class AuthError extends Error {}

const GOOGLE_ISSUERS = new Set(['accounts.google.com', 'https://accounts.google.com']);
const JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';

export type JwksFetch = () => Promise<{ keys: (JsonWebKey & { kid?: string })[]; maxAgeMs: number }>;

const fetchGoogleJwks: JwksFetch = async () => {
  const res = await fetch(JWKS_URL, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`Google JWKS: HTTP ${res.status}`);
  const maxAge = /max-age=(\d+)/.exec(res.headers.get('cache-control') ?? '')?.[1];
  return { keys: ((await res.json()) as { keys: (JsonWebKey & { kid?: string })[] }).keys, maxAgeMs: (Number(maxAge) || 3600) * 1000 };
};

const b64json = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<string, unknown>;

/**
 * Verifies a "Sign in with Google" ID token (a JWT signed by Google): signature against Google's published keys,
 * issuer, audience (our client ID), expiry, and a verified email. Only the client ID is needed, no secret.
 */
export class GoogleVerifier {
  private keys = new Map<string, KeyObject>();
  private expiresAt = 0;

  constructor(
    private readonly clientId: string,
    private readonly clock: () => number = Date.now,
    private readonly fetchJwks: JwksFetch = fetchGoogleJwks,
  ) {}

  private async key(kid: string): Promise<KeyObject> {
    if (this.clock() >= this.expiresAt || !this.keys.has(kid)) {
      const { keys, maxAgeMs } = await this.fetchJwks();
      this.keys = new Map(keys.filter((k) => k.kid).map((k) => [k.kid!, createPublicKey({ key: k, format: 'jwk' })]));
      this.expiresAt = this.clock() + maxAgeMs;
    }
    const key = this.keys.get(kid);
    if (!key) throw new AuthError('Unknown signing key.');
    return key;
  }

  async verify(token: string): Promise<GoogleIdentity> {
    const parts = token.split('.');
    if (parts.length !== 3) throw new AuthError('Malformed token.');
    let header: Record<string, unknown>;
    let claims: Record<string, unknown>;
    try {
      header = b64json(parts[0]!);
      claims = b64json(parts[1]!);
    } catch {
      throw new AuthError('Malformed token.');
    }
    if (header.alg !== 'RS256' || typeof header.kid !== 'string') throw new AuthError('Unsupported token.');
    const key = await this.key(header.kid);
    const ok = verifySignature('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2]!, 'base64url'));
    if (!ok) throw new AuthError('Bad signature.');
    const now = Math.floor(this.clock() / 1000);
    if (!GOOGLE_ISSUERS.has(String(claims.iss))) throw new AuthError('Wrong issuer.');
    if (claims.aud !== this.clientId) throw new AuthError('Wrong audience.');
    if (typeof claims.exp !== 'number' || claims.exp < now - 60) throw new AuthError('Expired token.');
    if (typeof claims.iat === 'number' && claims.iat > now + 300) throw new AuthError('Token from the future.');
    if (typeof claims.sub !== 'string' || typeof claims.email !== 'string') throw new AuthError('Incomplete token.');
    if (claims.email_verified !== true && claims.email_verified !== 'true') throw new AuthError('Email not verified.');
    const name = typeof claims.name === 'string' && claims.name.trim() ? claims.name.trim() : claims.email.split('@')[0]!;
    return { sub: claims.sub, email: claims.email.toLowerCase(), name: name.slice(0, 60) };
  }
}

// --- accounts, invites, sessions -------------------------------------------------------------------

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
export const newToken = () => randomBytes(32).toString('base64url');

/** Google ignores dots and "+tags" in Gmail addresses, so a friend's invite matches however they type it. */
export function canonicalEmail(email: string): string {
  const [local = '', domain = ''] = email.trim().toLowerCase().split('@');
  if (domain === 'gmail.com' || domain === 'googlemail.com') return `${local.split('+')[0]!.replace(/\./g, '')}@gmail.com`;
  return `${local}@${domain}`;
}

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export interface InviteRow {
  id: number;
  token: string;
  email: string;
  created_by: number | null;
  created_at: number;
  expires_at: number;
  used_at: number | null;
  used_by: number | null;
  revoked_at: number | null;
}

export type SignInResult = { ok: true; user: UserRow; created: boolean } | { ok: false; reason: 'no_invite' | 'invite_invalid' | 'invite_email' };

export class Accounts {
  constructor(
    private readonly store: Store,
    private readonly clock: () => number,
    private readonly adminSetupToken: string | null,
  ) {}

  user(id: number): UserRow | undefined {
    return this.store.get<UserRow>('SELECT * FROM users WHERE id = ? AND removed_at IS NULL', id);
  }

  hasAdmin(): boolean {
    return this.store.get("SELECT 1 FROM users WHERE role = 'admin' AND removed_at IS NULL") !== undefined;
  }

  invite(token: string): InviteRow | undefined {
    return this.store.get<InviteRow>('SELECT * FROM invites WHERE token = ?', token);
  }

  inviteUsable(inv: InviteRow | undefined): inv is InviteRow {
    return !!inv && inv.used_at === null && inv.revoked_at === null && inv.expires_at > this.clock();
  }

  createInvite(email: string, by: number): InviteRow {
    const now = this.clock();
    const { id } = this.store.run(
      'INSERT INTO invites (token, email, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?)',
      newToken(),
      email.trim().toLowerCase(),
      by,
      now,
      now + INVITE_TTL,
    );
    return this.store.get<InviteRow>('SELECT * FROM invites WHERE id = ?', id)!;
  }

  /**
   * A verified Google identity signs in: an existing account by its Google id; otherwise a new account through an
   * invite for exactly this email, or as the admin through the setup token while there is no admin yet.
   */
  signIn(id: GoogleIdentity, opts: { invite?: string | null; setup?: string | null }): SignInResult {
    const now = this.clock();
    return this.store.transaction(() => {
      const existing = this.store.get<UserRow>('SELECT * FROM users WHERE google_sub = ?', id.sub);
      if (existing && existing.removed_at === null) {
        this.store.run('UPDATE users SET email = ?, last_seen_at = ? WHERE id = ?', id.email, now, existing.id);
        return { ok: true, user: this.user(existing.id)!, created: false };
      }
      if (opts.setup && this.adminSetupToken && safeEqual(opts.setup, this.adminSetupToken) && !this.hasAdmin()) {
        return { ok: true, user: this.createUser(id, 'admin', existing), created: true };
      }
      if (opts.invite) {
        const inv = this.invite(opts.invite);
        if (!this.inviteUsable(inv)) return { ok: false, reason: 'invite_invalid' };
        if (canonicalEmail(inv.email) !== canonicalEmail(id.email)) return { ok: false, reason: 'invite_email' };
        const user = this.createUser(id, 'member', existing);
        this.store.run('UPDATE invites SET used_at = ?, used_by = ? WHERE id = ?', now, user.id, inv.id);
        return { ok: true, user, created: true };
      }
      return { ok: false, reason: 'no_invite' };
    });
  }

  /** Development only: sign in as a named local user (the first one becomes admin). */
  devSignIn(name: string): UserRow {
    const sub = `dev:${name.toLowerCase()}`;
    const existing = this.store.get<UserRow>('SELECT * FROM users WHERE google_sub = ?', sub);
    if (existing && existing.removed_at === null) return existing;
    return this.createUser({ sub, email: `${name.toLowerCase().replace(/\W+/g, '')}@example.com`, name }, this.hasAdmin() ? 'member' : 'admin', existing);
  }

  /** A removed person who's invited again gets a fresh account (their old data stays with the old one). */
  private createUser(id: GoogleIdentity, role: Role, previous: UserRow | undefined): UserRow {
    if (previous) this.store.run('UPDATE users SET google_sub = NULL WHERE id = ?', previous.id);
    const now = this.clock();
    const { id: userId } = this.store.run(
      'INSERT INTO users (google_sub, email, name, role, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)',
      id.sub,
      id.email,
      id.name,
      role,
      now,
      now,
    );
    return this.user(userId)!;
  }

  createSession(userId: number): string {
    const token = newToken();
    const now = this.clock();
    this.store.run(
      'INSERT INTO sessions (token_hash, user_id, created_at, renewed_at, expires_at) VALUES (?, ?, ?, ?, ?)',
      sha256(token),
      userId,
      now,
      now,
      now + SESSION_TTL,
    );
    return token;
  }

  /** The signed-in user for a session token; `renewed` when the cookie should be sent again with a new expiry. */
  session(token: string | undefined): { user: UserRow; renewed: boolean } | null {
    if (!token || token.length > 100) return null;
    const now = this.clock();
    const row = this.store.get<{ token_hash: string; user_id: number; renewed_at: number; expires_at: number }>(
      'SELECT token_hash, user_id, renewed_at, expires_at FROM sessions WHERE token_hash = ?',
      sha256(token),
    );
    if (!row || row.expires_at <= now) return null;
    const user = this.user(row.user_id);
    if (!user) return null;
    if (now - row.renewed_at < RENEW_AFTER) return { user, renewed: false };
    this.store.run('UPDATE sessions SET renewed_at = ?, expires_at = ? WHERE token_hash = ?', now, now + SESSION_TTL, row.token_hash);
    this.store.run('UPDATE users SET last_seen_at = ? WHERE id = ?', now, user.id);
    return { user, renewed: true };
  }

  endSession(token: string | undefined): void {
    if (token) this.store.run('DELETE FROM sessions WHERE token_hash = ?', sha256(token));
  }

  /** Removes someone: signed out everywhere, no more alerts. Their saved data stays (soft delete). */
  removeUser(id: number): boolean {
    return this.store.transaction(() => {
      const { changes } = this.store.run("UPDATE users SET removed_at = ? WHERE id = ? AND removed_at IS NULL AND role <> 'admin'", this.clock(), id);
      if (changes) this.store.run('DELETE FROM sessions WHERE user_id = ?', id);
      return changes > 0;
    });
  }

  pruneSessions(): void {
    this.store.run('DELETE FROM sessions WHERE expires_at <= ?', this.clock());
  }
}
