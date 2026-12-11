import https from 'node:https';
import { brotliDecompressSync, gunzipSync, inflateSync } from 'node:zlib';

const agent = new https.Agent({ keepAlive: true, maxSockets: 2 });

/**
 * A GET over node:https with the headers in the order given, Host first (fetch/undici and plain http.request put it
 * last), and the response decompressed.
 */
export function browserGet(url: string, headers: Record<string, string>, timeoutMs: number): Promise<Response> {
  const u = new URL(url);
  return new Promise((resolve, reject) => {
    const req = https.request(
      u,
      { agent, method: 'GET', headers: { Host: u.host, ...headers, 'Accept-Encoding': 'gzip, deflate, br' }, timeout: timeoutMs },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('error', reject);
        res.on('end', () => {
          try {
            let body = Buffer.concat(chunks);
            const enc = res.headers['content-encoding'];
            if (enc === 'gzip') body = gunzipSync(body);
            else if (enc === 'br') body = brotliDecompressSync(body);
            else if (enc === 'deflate') body = inflateSync(body);
            const out = new Headers();
            for (const [k, v] of Object.entries(res.headers)) {
              if (v === undefined || k === 'content-encoding' || k === 'content-length') continue;
              for (const value of Array.isArray(v) ? v : [v]) out.append(k, value);
            }
            const status = res.statusCode ?? 500;
            resolve(new Response(status === 204 || status === 304 ? null : body, { status, headers: out }));
          } catch (err) {
            reject(err instanceof Error ? err : new Error(String(err)));
          }
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error(`timeout after ${timeoutMs} ms`)));
    req.on('error', reject);
    req.end();
  });
}
