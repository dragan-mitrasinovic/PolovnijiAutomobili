// Read-only checks against a running deployment:   npm run smoke [baseUrl]
// Default target: a local production run or container on port 3000.
import { readFileSync } from 'node:fs';

const BASE = (process.argv[2] || process.env.BASE_URL || 'http://127.0.0.1:3000').replace(/\/$/, '');
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

let failures = 0;
async function check(name, fn) {
  try {
    const detail = await fn();
    console.log(`  \x1b[32m✔\x1b[0m ${name}${detail ? ` — ${detail}` : ''}`);
  } catch (err) {
    failures++;
    console.log(`  \x1b[31m✘ ${name}\x1b[0m — ${err instanceof Error ? err.message : err}`);
  }
}
function expect(cond, msg) {
  if (!cond) throw new Error(msg);
}
const get = (path, init) => fetch(BASE + path, { redirect: 'manual', ...init });
const SECURITY = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'strict-transport-security': 'max-age=31536000',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
};

console.log(`Smoke test ${BASE} (expecting v${version})`);

let html = '';
await check('home page', async () => {
  const res = await get('/');
  html = await res.text();
  expect(res.status === 200, `status ${res.status}`);
  expect(html.includes('<title>PolovnijiAutomobili</title>'), 'unexpected HTML');
  expect(html.includes('name="robots" content="noindex'), 'missing noindex');
  expect(res.headers.get('cache-control') === 'no-cache', `cache-control ${res.headers.get('cache-control')}`);
  for (const [name, value] of Object.entries(SECURITY)) expect(res.headers.get(name) === value, `${name}: ${res.headers.get(name)}`);
});

await check('client-side routes fall back to the app', async () => {
  for (const path of ['/oglas/31000000', '/trziste', '/alarmi/pretrage', '/admin']) {
    const res = await get(path);
    expect(res.status === 200 && (await res.text()).includes('id="root"'), `${path} → ${res.status}`);
    expect(res.headers.get('cache-control') === 'no-cache', `${path} cache-control ${res.headers.get('cache-control')}`);
  }
});

if (BASE.startsWith('https://')) {
  await check('HTTP redirects to HTTPS', async () => {
    const res = await fetch(BASE.replace('https://', 'http://') + '/', { redirect: 'manual' });
    expect([301, 302, 307, 308].includes(res.status), `status ${res.status}`);
    expect(res.headers.get('location')?.startsWith('https://'), `location ${res.headers.get('location')}`);
  });
} else console.log('  - HTTP redirects to HTTPS — skipped, not an HTTPS address');

await check('fingerprinted assets are cached forever and compressed', async () => {
  const assets = [...html.matchAll(/\/assets\/[^"']+\.(?:js|css)/g)].map((m) => m[0]);
  expect(assets.length >= 2, 'no script/stylesheet in the HTML');
  for (const asset of assets) {
    const res = await get(asset, { headers: { 'accept-encoding': 'gzip' } });
    expect(res.status === 200, `${asset} → ${res.status}`);
    expect(res.headers.get('cache-control') === 'public, max-age=31536000, immutable', `${asset} cache-control ${res.headers.get('cache-control')}`);
    expect(['gzip', 'br', 'deflate'].includes(res.headers.get('content-encoding') ?? ''), `${asset} not compressed`);
    await res.arrayBuffer();
  }
  return `${assets.length} assets`;
});

await check('theme script, manifest, icons and robots.txt', async () => {
  for (const path of ['/theme.js', '/manifest.webmanifest', '/icon-192.png', '/favicon.svg', '/og.png', '/robots.txt']) {
    const res = await get(path);
    expect(res.status === 200, `${path} → ${res.status}`);
    expect(res.headers.get('cache-control') === 'no-cache', `${path} cache-control ${res.headers.get('cache-control')}`);
    await res.arrayBuffer();
  }
  const robots = await (await get('/robots.txt')).text();
  expect(robots.includes('Disallow: /'), 'robots.txt allows crawling');
});

await check('API health reports this version', async () => {
  const res = await get('/api/health');
  const body = await res.json();
  expect(res.status === 200 && body.ok, `status ${res.status}`);
  expect(body.version === version, `running v${body.version}`);
  expect(res.headers.get('cache-control') === 'no-store', 'API must not be cached');
  return `v${body.version}`;
});

await check('API config and session', async () => {
  const cfg = await (await get('/api/config')).json();
  expect(cfg.version === version, `config says v${cfg.version}`);
  const session = await (await get('/api/session')).json();
  expect(session.me === null, 'signed in without a cookie?');
  return `Google sign-in ${cfg.googleClientId ? 'on' : 'not configured'}, email ${cfg.mailConfigured ? 'on' : 'not configured'}`;
});

await check('private data and writes are refused without signing in', async () => {
  for (const path of ['/api/listings', '/api/facets', '/api/listings/1', '/api/feed', '/api/admin/collector']) {
    const res = await get(path);
    expect(res.status === 401, `${path} → ${res.status}`);
    await res.arrayBuffer();
  }
  const h = { 'content-type': 'application/json' };
  const write = await get('/api/searches', { method: 'POST', headers: h, body: JSON.stringify({ filters: {} }) });
  expect(write.status === 401, `save search → ${write.status}`);
  const form = await get('/api/searches', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' });
  expect(form.status === 415, `non-JSON write → ${form.status}`);
  const google = await get('/api/auth/google', { method: 'POST', headers: h, body: JSON.stringify({ credential: 'x'.repeat(40) }) });
  expect([401, 503].includes(google.status), `forged Google token → ${google.status}`);
  const dev = await get('/api/auth/dev', { method: 'POST', headers: h, body: JSON.stringify({ name: 'smoke' }) });
  expect(dev.status === 404, `dev login → ${dev.status}`);
  const api404 = await get('/api/does-not-exist');
  expect(api404.status === 404 && (api404.headers.get('content-type') ?? '').includes('application/json'), `unknown API path → ${api404.status}`);
});

await check('live stream delivers its first message, uncompressed', async () => {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch(BASE + '/api/stream', { signal: ctrl.signal, headers: { 'accept-encoding': 'gzip' } });
    expect(res.headers.get('content-type')?.includes('text/event-stream'), 'not an event stream');
    expect(!res.headers.get('content-encoding'), `stream is ${res.headers.get('content-encoding')}-encoded`);
    const reader = res.body.getReader();
    let text = '';
    while (!text.includes('"type":"hello"')) {
      const { value, done } = await reader.read();
      if (done) throw new Error('stream ended');
      text += new TextDecoder().decode(value);
    }
    const hello = JSON.parse(text.split('\n').find((l) => l.includes('"hello"')).slice(6));
    expect(hello.version === version, `stream says v${hello.version}`);
  } finally {
    clearTimeout(timer);
    ctrl.abort();
  }
});

if (failures) {
  console.log(`\n\x1b[31m${failures} check(s) failed\x1b[0m`);
  process.exit(1);
}
console.log('\n\x1b[32mAll good.\x1b[0m');
