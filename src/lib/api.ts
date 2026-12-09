// Bearer token kept strictly in JS memory; primary browser persistence relies on HttpOnly cookie
let authToken: string | null = null;
let unauthorizedHandler: (() => void) | null = null;

const inFlightGets = new Map<string, Promise<unknown>>();
const getResponseCache = new Map<string, { ts: number; data: unknown }>();
const DEFAULT_GET_CACHE_TTL_MS = 4000;

export function invalidateApiCache(prefix?: string): void {
  if (!prefix) {
    getResponseCache.clear();
    return;
  }
  for (const key of Array.from(getResponseCache.keys())) {
    if (key.startsWith(prefix)) {
      getResponseCache.delete(key);
    }
  }
}

export function setAuthToken(token: string | null): void {
  authToken = token;
}

export function getAuthToken(): string | null {
  return authToken;
}

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export interface ApiFetchOptions extends RequestInit {
  cacheTtlMs?: number;
  bypassCache?: boolean;
}

export async function apiFetch<T>(path: string, options: ApiFetchOptions = {}): Promise<T> {
  const method = (options.method || 'GET').toUpperCase();
  const isGet = method === 'GET' && !options.body;
  const cacheTtl = options.cacheTtlMs ?? DEFAULT_GET_CACHE_TTL_MS;
  const shouldCache = isGet && cacheTtl > 0 && !path.startsWith('/api/auth/');

  if (shouldCache && !options.bypassCache) {
    const cached = getResponseCache.get(path);
    if (cached && Date.now() - cached.ts < cacheTtl) {
      return cached.data as T;
    }
  }

  if (isGet && !options.bypassCache) {
    const existing = inFlightGets.get(path);
    if (existing) {
      return (await existing) as T;
    }
  }

  const execute = async (): Promise<T> => {
    const headers = new Headers(options.headers || {});
    if (!headers.has('Content-Type') && options.body && typeof options.body === 'string') {
      headers.set('Content-Type', 'application/json');
    }
    if (!headers.has('X-Requested-With')) {
      headers.set('X-Requested-With', 'XMLHttpRequest');
    }
    if (authToken) {
      headers.set('Authorization', `Bearer ${authToken}`);
    }

    const { cacheTtlMs: _ttl, bypassCache: _bypass, ...fetchOpts } = options;
    const res = await fetch(path, {
      ...fetchOpts,
      credentials: 'include',
      headers,
    });

    const data = (await res.json().catch(() => ({}))) as { error?: string } & T;
    if (!res.ok) {
      if (
        res.status === 401 &&
        unauthorizedHandler &&
        !path.startsWith('/api/auth/login') &&
        !path.startsWith('/api/auth/setup') &&
        !path.startsWith('/api/auth/me')
      ) {
        unauthorizedHandler();
      }
      throw new ApiError(data.error || `Request failed (${res.status})`, res.status);
    }

    if (!isGet) {
      // Any state-changing request invalidates cached GET views cleanly
      getResponseCache.clear();
    } else if (shouldCache) {
      getResponseCache.set(path, { ts: Date.now(), data });
    }
    return data;
  };

  if (isGet && !options.bypassCache) {
    const promise = execute().finally(() => {
      inFlightGets.delete(path);
    });
    inFlightGets.set(path, promise);
    return promise;
  }

  return execute();
}
