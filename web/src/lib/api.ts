import type { ApiError } from '../../../shared/types';

export class ApiFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const signedOutListeners = new Set<() => void>();

/** Called when the server says the session is gone (signed out elsewhere, removed by the admin). */
export function onSignedOut(fn: () => void): () => void {
  signedOutListeners.add(fn);
  return () => signedOutListeners.delete(fn);
}

export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers: { accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
      credentials: 'same-origin',
    });
  } catch {
    throw new ApiFailure(0, 'network', 'Nema veze sa serverom. Proveri internet.');
  }
  let json: unknown = null;
  try {
    json = await res.json();
  } catch {
    // not JSON (e.g. a proxy error page)
  }
  if (!res.ok) {
    const err = json as Partial<ApiError> | null;
    if (res.status === 401 && err?.error === 'signed_out') signedOutListeners.forEach((fn) => fn());
    throw new ApiFailure(res.status, err?.error ?? 'internal', err?.message ?? `Greška ${res.status}`);
  }
  return json as T;
}

export const get = <T>(path: string) => api<T>('GET', path);
