import { generateKeyPairSync, sign } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { DAY } from '../shared/time';
import { Accounts, AuthError, GoogleVerifier, canonicalEmail } from './auth';
import { Store } from './db';
import { T0 } from './testkit';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' };
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');

function token(claims: Record<string, unknown>, opts: { kid?: string; key?: typeof privateKey } = {}): string {
  const head = b64({ alg: 'RS256', kid: opts.kid ?? 'k1', typ: 'JWT' });
  const body = b64({
    iss: 'https://accounts.google.com',
    aud: 'client-123',
    sub: 'g-1',
    email: 'Ana.Anic@gmail.com',
    email_verified: true,
    name: 'Ana Anić',
    iat: T0 / 1000,
    exp: T0 / 1000 + 3600,
    ...claims,
  });
  const sig = sign('RSA-SHA256', Buffer.from(`${head}.${body}`), opts.key ?? privateKey).toString('base64url');
  return `${head}.${body}.${sig}`;
}

describe('Google ID tokens', () => {
  let fetches = 0;
  const verifier = new GoogleVerifier('client-123', () => T0, async () => {
    fetches++;
    return { keys: [jwk], maxAgeMs: 3600_000 };
  });

  it('accepts a valid token and caches Google’s keys', async () => {
    expect(await verifier.verify(token({}))).toEqual({ sub: 'g-1', email: 'ana.anic@gmail.com', name: 'Ana Anić' });
    await verifier.verify(token({}));
    expect(fetches).toBe(1);
  });

  it('rejects wrong audience, issuer, expiry, unverified email and forged signatures', async () => {
    const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
    for (const bad of [
      token({ aud: 'someone-else' }),
      token({ iss: 'https://evil.example' }),
      token({ exp: T0 / 1000 - 3600 }),
      token({ email_verified: false }),
      token({}, { key: other }),
      token({}, { kid: 'nope' }),
      'not.a.token',
    ]) {
      await expect(verifier.verify(bad)).rejects.toBeInstanceOf(AuthError);
    }
  });
});

describe('accounts', () => {
  let store: Store;
  let accounts: Accounts;
  const now = { t: T0 };
  const ana = { sub: 'g-ana', email: 'ana.anic@gmail.com', name: 'Ana' };
  beforeEach(() => {
    store = new Store(':memory:');
    now.t = T0;
    accounts = new Accounts(store, () => now.t, 'setup-secret');
  });

  it('makes the first person with the setup link the admin, once', () => {
    expect(accounts.signIn(ana, {})).toEqual({ ok: false, reason: 'no_invite' });
    const r = accounts.signIn(ana, { setup: 'setup-secret' });
    expect(r).toMatchObject({ ok: true, created: true, user: { role: 'admin', email: 'ana.anic@gmail.com' } });
    expect(accounts.signIn({ ...ana, sub: 'g-other', email: 'x@gmail.com' }, { setup: 'setup-secret' })).toEqual({ ok: false, reason: 'no_invite' });
    expect(accounts.signIn(ana, {})).toMatchObject({ ok: true, created: false });
  });

  it('lets an invite in only with the invited Google account (dots and +tags ignored), once, within 7 days', () => {
    accounts.signIn(ana, { setup: 'setup-secret' });
    const inv = accounts.createInvite('Bora.Boric@gmail.com', 1);
    const bora = { sub: 'g-bora', email: 'boraboric+cars@gmail.com', name: 'Bora' };
    expect(accounts.signIn({ ...bora, sub: 'g-x', email: 'neko@gmail.com' }, { invite: inv.token })).toEqual({ ok: false, reason: 'invite_email' });
    expect(accounts.signIn(bora, { invite: inv.token })).toMatchObject({ ok: true, user: { role: 'member' } });
    expect(accounts.signIn({ ...bora, sub: 'g-y' }, { invite: inv.token })).toEqual({ ok: false, reason: 'invite_invalid' });
    const late = accounts.createInvite('c@example.com', 1);
    now.t += 8 * DAY;
    expect(accounts.signIn({ sub: 'g-c', email: 'c@example.com', name: 'C' }, { invite: late.token })).toEqual({ ok: false, reason: 'invite_invalid' });
    expect(canonicalEmail('A.B+x@GoogleMail.com')).toBe('ab@gmail.com');
    expect(canonicalEmail('a.b@firma.rs')).toBe('a.b@firma.rs');
  });

  it('keeps sessions for a year, renewing at most daily; removing someone signs them out', () => {
    const admin = accounts.signIn(ana, { setup: 'setup-secret' });
    if (!admin.ok) throw new Error();
    const inv = accounts.createInvite('b@example.com', admin.user.id);
    const b = accounts.signIn({ sub: 'g-b', email: 'b@example.com', name: 'B' }, { invite: inv.token });
    if (!b.ok) throw new Error();
    const tok = accounts.createSession(b.user.id);
    expect(accounts.session(tok)).toMatchObject({ renewed: false });
    now.t += 2 * DAY;
    expect(accounts.session(tok)).toMatchObject({ renewed: true });
    now.t += 360 * DAY;
    expect(accounts.session(tok)).not.toBeNull();
    expect(accounts.session('forged')).toBeNull();
    expect(accounts.removeUser(admin.user.id)).toBe(false);
    expect(accounts.removeUser(b.user.id)).toBe(true);
    expect(accounts.session(tok)).toBeNull();
  });
});
