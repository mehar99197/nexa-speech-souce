const API_BASE = import.meta.env.VITE_API_BASE_URL || '';

/** Default network timeout for Studio API calls (P1-30: no unbounded fetch). */
export const STUDIO_API_TIMEOUT_MS = 30_000;

export function getStoredToken(): string {
  return localStorage.getItem('nexaspeech_token') || '';
}

export function setStoredToken(token: string): void {
  if (token) localStorage.setItem('nexaspeech_token', token);
  else localStorage.removeItem('nexaspeech_token');
}

export interface ApiResult<T = unknown> {
  ok: boolean;
  status: number;
  data?: T;
  error?: { code: string; message: string };
}

function networkError(status = 0): ApiResult<never> {
  return {
    ok: false,
    status,
    error: {
      code: 'NETWORK_ERROR',
      message: 'The Studio API is unreachable. Check your connection and try again.',
    },
  };
}

/**
 * Studio API client. Every call is wrapped in try/catch with an
 * AbortController timeout, so a network failure or a hung upstream returns a
 * `{ ok: false, error: { code: 'NETWORK_ERROR' } }` result instead of an
 * unhandled promise rejection. Callers must render the error — never assume
 * `ok`.
 */
export async function studioApi<T = unknown>(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    headers?: Record<string, string>;
    keepalive?: boolean;
    timeoutMs?: number;
  } = {}
): Promise<ApiResult<T>> {
  const token = getStoredToken();
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), options.timeoutMs ?? STUDIO_API_TIMEOUT_MS);
  try {
    const resp = await fetch(`${API_BASE}${path}`, {
      method: options.method || 'GET',
      keepalive: options.keepalive,
      signal: controller.signal,
      headers: {
        ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(options.headers || {}),
      },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    const json = await resp
      .json()
      .catch(() => ({ ok: false, error: { code: 'NETWORK_ERROR', message: 'Invalid JSON response' } }));
    return { ok: Boolean(json.ok), status: resp.status, data: json.data as T | undefined, error: json.error };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return {
        ok: false,
        status: 0,
        error: { code: 'NETWORK_TIMEOUT', message: 'The Studio API did not respond in time. Try again.' },
      };
    }
    return networkError();
  } finally {
    window.clearTimeout(timeout);
  }
}
