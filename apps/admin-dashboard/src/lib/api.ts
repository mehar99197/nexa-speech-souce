/** Admin/control-plane API client: try/catch + timeout on every call, so a
 * network failure returns a `NETWORK_ERROR` result instead of an unhandled
 * rejection leaving stale queues on screen. */
export const ADMIN_API_TIMEOUT_MS = 30_000;

export interface ApiResult<T = unknown> {
  ok: boolean;
  status: number;
  data?: T;
  error?: { code: string; message: string };
}

export async function adminApi<T = unknown>(
  path: string,
  token: string,
  options: { method?: string; body?: unknown; timeoutMs?: number } = {}
): Promise<ApiResult<T>> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), options.timeoutMs ?? ADMIN_API_TIMEOUT_MS);
  try {
    const resp = await fetch(path, {
      method: options.method || 'GET',
      signal: controller.signal,
      headers: {
        ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    const json = await resp.json().catch(() => ({ ok: false }));
    return { ok: Boolean(json.ok), status: resp.status, data: json.data as T | undefined, error: json.error };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return {
        ok: false,
        status: 0,
        error: { code: 'NETWORK_TIMEOUT', message: 'The control API did not respond in time. Try again.' },
      };
    }
    return {
      ok: false,
      status: 0,
      error: { code: 'NETWORK_ERROR', message: 'The control API is unreachable. Check your connection and try again.' },
    };
  } finally {
    window.clearTimeout(timeout);
  }
}
