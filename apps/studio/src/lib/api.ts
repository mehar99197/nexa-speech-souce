const API_BASE = import.meta.env.VITE_API_BASE_URL || '';

export function getStoredToken(): string {
  return localStorage.getItem('nexaspeech_token') || '';
}

export function setStoredToken(token: string): void {
  if (token) localStorage.setItem('nexaspeech_token', token);
  else localStorage.removeItem('nexaspeech_token');
}

export async function studioApi<T = unknown>(
  path: string,
  options: { method?: string; body?: unknown; headers?: Record<string, string>; keepalive?: boolean } = {}
): Promise<{ ok: boolean; status: number; data?: T; error?: { code: string; message: string } }> {
  const token = getStoredToken();
  const resp = await fetch(`${API_BASE}${path}`, {
    method: options.method || 'GET',
    keepalive: options.keepalive,
    headers: {
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers || {}),
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const json = await resp.json().catch(() => ({ ok: false, error: { code: 'NETWORK_ERROR', message: 'Invalid JSON response' } }));
  return { ok: Boolean(json.ok), status: resp.status, data: json.data, error: json.error };
}
