import { DAY } from '../../shared/time';
import { browserGet } from './http';
import type { Throttle } from './throttle';

export const WWW = 'https://www.polovniautomobili.com';
export const CORE = 'https://core.polovniautomobili.com';
export const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

export type Raw = Record<string, unknown>;

export class PaError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly blocked: boolean,
  ) {
    super(message);
  }
}

export type DetailResult = { kind: 'listing'; raw: Raw } | { kind: 'draft' } | { kind: 'removed' } | { kind: 'gone' };

// PA returns 403 for both removed listings and unpublished drafts.
const REMOVED_STATUSES = new Set(['deleted', 'inactive']);

export interface SearchPage {
  total: number;
  pageCount: number;
  items: Raw[];
  brands: string[];
}

export type Category = 'car' | 'auto-part';

export type FetchLike = (url: string, headers: Record<string, string>, timeoutMs: number) => Promise<Response>;

export type PaOutcome = 'ok' | 'refused' | 'server_error' | 'network_error';

export interface PaRefusal {
  status: number;
  url: string;
  server: string | null;
  cfRay: string | null;
  cfMitigated: string | null;
  retryAfter: string | null;
  contentType: string | null;
  body: string;
}

export type PaObserver = (r: { outcome: PaOutcome; ms: number; refusal?: PaRefusal }) => void;

const EMAIL = /[^\s"'<>@]+@[^\s"'<>@]+\.[a-z]{2,}/gi;

export function bodyGist(text: string): string {
  const title = /<title[^>]*>([^<]*)<\/title>/i.exec(text)?.[1];
  return (title ?? text).replace(EMAIL, '[email]').replace(/\s+/g, ' ').trim().slice(0, 160);
}

// A 403 with a listing status is a valid answer, not a provider failure.
async function refusalOf(res: Response, url: string): Promise<PaRefusal | undefined> {
  const h = res.headers;
  if (res.status !== 403 && res.status !== 429 && !h.get('cf-mitigated')) return undefined;
  const text = await res.clone().text();
  if (res.status === 403 && (h.get('content-type') ?? '').includes('json')) {
    try {
      const body = JSON.parse(text) as Raw | null;
      if (body && typeof body.status === 'string') return undefined;
    } catch {
      // not a listing's answer
    }
  }
  return {
    status: res.status,
    url,
    server: h.get('server'),
    cfRay: h.get('cf-ray'),
    cfMitigated: h.get('cf-mitigated'),
    retryAfter: h.get('retry-after'),
    contentType: h.get('content-type'),
    body: bodyGist(text),
  };
}

export class PaClient {
  private buildId: string | null = null;
  private counter = { day: '', n: 0 };
  private readonly clock: () => number;
  private readonly observer: PaObserver | null;
  private readonly dailyLimit: number;
  private readonly onDailyLimit: ((until: number) => void) | null;
  private limitedDay = '';

  constructor(
    private readonly throttle: Throttle,
    private readonly fetchFn: FetchLike = browserGet,
    opts: { clock?: () => number; observer?: PaObserver; dailyLimit?: number; onDailyLimit?: (until: number) => void } = {},
  ) {
    this.clock = opts.clock ?? Date.now;
    this.observer = opts.observer ?? null;
    this.dailyLimit = opts.dailyLimit ?? 0;
    this.onDailyLimit = opts.onDailyLimit ?? null;
  }

  private dayOf(): string {
    return new Date(this.clock()).toISOString().slice(0, 10);
  }

  get requestsToday(): number {
    return this.counter.day === this.dayOf() ? this.counter.n : 0;
  }

  private async request(url: string, prio: number): Promise<Response> {
    await this.throttle.acquire(prio);
    // The daily budget resets at midnight UTC, not local midnight.
    while (this.dailyLimit > 0 && this.requestsToday >= this.dailyLimit) {
      const until = (Math.floor(this.clock() / DAY) + 1) * DAY;
      if (this.limitedDay !== this.dayOf()) {
        this.limitedDay = this.dayOf();
        this.onDailyLimit?.(until);
      }
      this.throttle.pause(until);
      await this.throttle.acquire(prio);
    }
    const day = this.dayOf();
    if (this.counter.day !== day) this.counter = { day, n: 0 };
    this.counter.n++;
    const started = performance.now();
    const ms = () => Math.round(performance.now() - started);
    let res: Response;
    try {
      res = await this.fetchFn(
        url,
        { 'User-Agent': USER_AGENT, Accept: 'application/json, text/plain, */*', 'Accept-Language': 'sr-RS,sr;q=0.9,en;q=0.8' },
        25_000,
      );
    } catch (err) {
      this.observe({ outcome: 'network_error', ms: ms() });
      throw new PaError(`network: ${err instanceof Error ? err.message : String(err)}`, null, false);
    }
    if (this.observer) {
      const took = ms();
      const refusal = await refusalOf(res, url).catch(() => undefined);
      this.observe({ outcome: refusal ? 'refused' : res.status >= 500 ? 'server_error' : 'ok', ms: took, refusal });
    }
    return res;
  }

  private observe(r: Parameters<PaObserver>[0]): void {
    try {
      this.observer?.(r);
    } catch {
      // Telemetry must not interrupt collection.
    }
  }

  private static async json(res: Response): Promise<Raw | null> {
    if (!(res.headers.get('content-type') ?? '').includes('json')) {
      await res.body?.cancel();
      return null;
    }
    try {
      return (await res.json()) as Raw;
    } catch {
      return null;
    }
  }

  private static fail(res: Response, what: string): never {
    throw new PaError(`${what}: HTTP ${res.status}`, res.status, res.status === 403 || res.status === 429 || res.status === 503);
  }

  async detail(id: number, prio: number, category: Category = 'car'): Promise<DetailResult> {
    const res = await this.request(`${CORE}/api/v1/classifieds/${category}/${id}`, prio);
    const body = await PaClient.json(res);
    if (res.status === 200 && body && body.id !== undefined) return { kind: 'listing', raw: body };
    if (res.status === 404 || res.status === 410) return { kind: 'gone' };
    if (res.status === 403 && body && typeof body.status === 'string') return { kind: REMOVED_STATUSES.has(body.status) ? 'removed' : 'draft' };
    return PaClient.fail(res, `detail ${category}/${id}`);
  }

  async search(params: Record<string, string | number>, page: number, prio: number): Promise<SearchPage> {
    if (!this.buildId) await this.refreshBuildId(prio);
    for (let attempt = 0; ; attempt++) {
      const qs = new URLSearchParams({ ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])), sort: 'renew_date_desc', page: String(page) });
      const res = await this.request(`${WWW}/_next/data/${this.buildId}/auto-oglasi/pretraga.json?${qs}`, prio);
      if (res.status === 404 && attempt === 0) {
        await res.body?.cancel();
        await this.refreshBuildId(prio);
        continue;
      }
      const body = await PaClient.json(res);
      if (res.status !== 200 || !body) return PaClient.fail(res, 'search');
      const props = (body.pageProps ?? {}) as Raw;
      if (props.__N_REDIRECT) throw new PaError(`search redirected (unknown filter?): ${String(props.__N_REDIRECT)}`, 200, false);
      const results = (props.searchResults ?? null) as Raw | null;
      const brands = Array.isArray(props.brandsList) ? (props.brandsList as Raw[]).map((b) => String(b.value ?? '')).filter(Boolean) : [];
      if (!results) return { total: 0, pageCount: 0, items: [], brands };
      return {
        total: Number(results.totalItems) || 0,
        pageCount: Number(results.pageCount) || 0,
        items: Array.isArray(results.results) ? (results.results as Raw[]) : [],
        brands,
      };
    }
  }

  // A PA deploy invalidates the cached Next.js data URL.
  async refreshBuildId(prio: number): Promise<string> {
    const res = await this.request(`${WWW}/`, prio);
    if (res.status !== 200) return PaClient.fail(res, 'home page');
    const html = await res.text();
    const id = /"buildId":"([^"]+)"/.exec(html)?.[1];
    if (!id) throw new PaError('no buildId on the home page', 200, false);
    this.buildId = id;
    return id;
  }

  async latestCarSitemapIds(prio: number): Promise<number[]> {
    const index = await this.request(`${WWW}/sitemap/sitemapindex.xml`, prio);
    if (index.status !== 200) return PaClient.fail(index, 'sitemap index');
    const files = [...(await index.text()).matchAll(/<loc>([^<]*\/sitemap\/ads\/car\/(\d+)\.xml)<\/loc>/g)]
      .map((m) => ({ url: m[1]!, n: Number(m[2]) }))
      .sort((a, b) => b.n - a.n);
    if (!files.length) throw new PaError('no car sitemap in the index', 200, false);
    // The last file has the newest IDs. Sweeps cover older gaps.
    const res = await this.request(files[0]!.url, prio);
    if (res.status !== 200) return PaClient.fail(res, 'car sitemap');
    return [...(await res.text()).matchAll(/\/auto-oglasi\/(\d+)\//g)].map((m) => Number(m[1]));
  }
}
