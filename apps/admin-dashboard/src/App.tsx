import React, { useCallback, useEffect, useState } from 'react';
import { MODALITIES, PROVIDER_DRIVERS } from '@nexaspeech/shared-contract';

async function adminApi<T = unknown>(
  path: string,
  token: string,
  options: { method?: string; body?: unknown } = {}
): Promise<{ ok: boolean; status: number; data?: T; error?: { code: string; message: string } }> {
  const resp = await fetch(path, {
    method: options.method || 'GET',
    headers: {
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const json = await resp.json().catch(() => ({ ok: false }));
  return { ok: Boolean(json.ok), status: resp.status, data: json.data, error: json.error };
}

type ControlSection =
  | 'overview'
  | 'consents'
  | 'jobs'
  | 'releases'
  | 'ads_skills_users'
  | 'audit'
  | 'root_providers'
  | 'root_usage'
  | 'root_security';

export function App() {
  const [token, setToken] = useState(() => localStorage.getItem('nexaspeech_control_token') || '');
  const [realm, setRealm] = useState<'admin' | 'root' | null>(
    () => (localStorage.getItem('nexaspeech_control_realm') as 'admin' | 'root' | null) || null
  );
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loginError, setLoginError] = useState('');
  const [section, setSection] = useState<ControlSection>('overview');

  // Shared Admin state
  const [overview, setOverview] = useState<{
    totalUsers: number;
    pendingConsents: number;
    totalReleases: number;
  } | null>(null);
  const [consents, setConsents] = useState<Array<Record<string, unknown>>>([]);
  const [jobs, setJobs] = useState<Array<Record<string, unknown>>>([]);
  const [releases, setReleases] = useState<Array<Record<string, unknown>>>([]);
  const [users, setUsers] = useState<Array<Record<string, unknown>>>([]);
  const [auditLogs, setAuditLogs] = useState<Array<Record<string, unknown>>>([]);

  // Root-only state
  const [providers, setProviders] = useState<Array<Record<string, unknown>>>([]);
  const [ledgerEntries, setLedgerEntries] = useState<Array<Record<string, unknown>>>([]);
  const [securityInfo, setSecurityInfo] = useState<Record<string, unknown> | null>(null);
  const [rootAccessDeniedMsg, setRootAccessDeniedMsg] = useState('');

  // Provider form
  const [provName, setProvName] = useState('');
  const [provModality, setProvModality] = useState<string>('tts');
  const [provDriver, setProvDriver] = useState<string>('edge_tts');
  const [provUrl, setProvUrl] = useState('local://sovereign-hot-swap');
  const [provApiKey, setProvApiKey] = useState('');
  const [provPriority, setProvPriority] = useState(5);

  // Release form
  const [relVersion, setRelVersion] = useState('1.0.1');
  const [relPlatform, setRelPlatform] = useState('linux_appimage');
  const [relUrl, setRelUrl] = useState('https://nexaspeech.com/downloads/NexaSpeech-1.0.1.AppImage');

  // Promo ad form
  const [adTitle, setAdTitle] = useState('');
  const [adUrl, setAdUrl] = useState('https://nexaspeech.com');

  const refreshData = useCallback(async () => {
    if (!token) return;
    const ov = await adminApi<{ totalUsers: number; pendingConsents: number; totalReleases: number }>(
      '/api/admin/overview',
      token
    );
    if (ov.ok && ov.data) setOverview(ov.data);

    const [cRes, jRes, rRes, uRes, aRes] = await Promise.all([
      adminApi<{ consents: Array<Record<string, unknown>> }>('/api/admin/consents', token),
      adminApi<{ jobs: Array<Record<string, unknown>> }>('/api/admin/jobs', token),
      adminApi<{ releases: Array<Record<string, unknown>> }>('/api/admin/releases', token),
      adminApi<{ users: Array<Record<string, unknown>> }>('/api/admin/users', token),
      adminApi<{ logs: Array<Record<string, unknown>> }>('/api/admin/audit-logs', token),
    ]);
    if (cRes.ok && cRes.data) setConsents(cRes.data.consents);
    if (jRes.ok && jRes.data) setJobs(jRes.data.jobs);
    if (rRes.ok && rRes.data) setReleases(rRes.data.releases);
    if (uRes.ok && uRes.data) setUsers(uRes.data.users);
    if (aRes.ok && aRes.data) setAuditLogs(aRes.data.logs);

    if (realm === 'root') {
      const [pRes, lRes, sRes] = await Promise.all([
        adminApi<{ providers: Array<Record<string, unknown>> }>('/api/root/ai-providers', token),
        adminApi<{ entries: Array<Record<string, unknown>> }>('/api/root/ai-usage', token),
        adminApi<Record<string, unknown>>('/api/root/security', token),
      ]);
      if (pRes.ok && pRes.data) setProviders(pRes.data.providers);
      if (lRes.ok && lRes.data) setLedgerEntries(lRes.data.entries);
      if (sRes.ok && sRes.data) setSecurityInfo(sRes.data);
    }
  }, [token, realm]);

  useEffect(() => {
    void refreshData();
  }, [refreshData]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError('');
    const res = await adminApi<{ token: string; realm: 'admin' | 'root' }>('/api/auth/admin-login', '', {
      method: 'POST',
      body: { email, password },
    });
    if (res.ok && res.data) {
      localStorage.setItem('nexaspeech_control_token', res.data.token);
      localStorage.setItem('nexaspeech_control_realm', res.data.realm);
      setToken(res.data.token);
      setRealm(res.data.realm);
      setSection(res.data.realm === 'root' ? 'root_providers' : 'consents');
    } else {
      setLoginError(res.error?.message || 'Control plane login failed');
    }
  };

  const handleApproveConsent = async (avatarId: string, decision: 'approve' | 'reject') => {
    await adminApi(`/api/admin/consents/${avatarId}/${decision}`, token, {
      method: 'POST',
      body: { reason: `Moderator ${decision}d via /admin queue` },
    });
    void refreshData();
  };

  const handleCreateProvider = async () => {
    setRootAccessDeniedMsg('');
    const res = await adminApi('/api/root/ai-providers', token, {
      method: 'POST',
      body: {
        name: provName,
        modality: provModality,
        driver: provDriver,
        baseUrl: provUrl,
        apiKey: provApiKey,
        priority: Number(provPriority),
        enabled: true,
        models: [{ id: 'nexa_expressive_v4', label: `${provName} v4` }],
      },
    });
    if (!res.ok) {
      setRootAccessDeniedMsg(`${res.status} ${res.error?.code}: ${res.error?.message}`);
      return;
    }
    setProvName('');
    setProvApiKey('');
    void refreshData();
  };

  const handlePublishRelease = async () => {
    await adminApi('/api/admin/releases', token, {
      method: 'POST',
      body: { version: relVersion, platform: relPlatform, downloadUrl: relUrl },
    });
    void refreshData();
  };

  const handleCreateAd = async () => {
    if (!adTitle) return;
    await adminApi('/api/admin/ads', token, {
      method: 'POST',
      body: { title: adTitle, targetUrl: adUrl, placement: 'studio_banner' },
    });
    setAdTitle('');
    void refreshData();
  };

  if (!token) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-950 p-4">
        <form
          onSubmit={handleLogin}
          className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-6 space-y-4 text-xs"
        >
          <div>
            <span className="rounded bg-amber-500/20 text-amber-300 px-2 py-0.5 font-bold">
              SOVEREIGN CONTROL PLANE
            </span>
            <h1 className="mt-2 text-lg font-black text-white">NexaSpeech `/admin` &amp; `/root` Sign In</h1>
            <p className="text-slate-400">Dual-realm JWT isolation (`JWT_ADMIN_SECRET` vs `JWT_ROOT_SECRET`).</p>
          </div>
          <input
            data-testid="admin-login-email"
            placeholder="admin@nexaspeech.local or root@nexaspeech.local"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
          />
          <input
            data-testid="admin-login-password"
            type="password"
            placeholder="Password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
          />
          {loginError && <p className="text-rose-400">{loginError}</p>}
          <button
            type="submit"
            data-testid="admin-btn-submit"
            className="w-full rounded-lg bg-sky-600 hover:bg-sky-500 py-2 font-bold text-white cursor-pointer"
          >
            Enter Control Dashboard
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 text-xs">
      <header className="border-b border-slate-800 bg-slate-900 px-6 py-3 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <span className="font-black text-sm text-white">NEXASPEECH CONTROL</span>
          <span
            data-testid="control-realm-badge"
            className={`rounded px-2 py-0.5 font-bold uppercase ${
              realm === 'root' ? 'bg-amber-500/20 text-amber-300' : 'bg-sky-500/20 text-sky-300'
            }`}
          >
            Realm: /{realm}
          </span>
        </div>
        <button
          type="button"
          data-testid="admin-btn-logout"
          onClick={() => {
            localStorage.removeItem('nexaspeech_control_token');
            localStorage.removeItem('nexaspeech_control_realm');
            setToken('');
            setRealm(null);
          }}
          className="rounded border border-slate-700 px-3 py-1 text-slate-300 cursor-pointer"
        >
          Sign Out
        </button>
      </header>

      <nav className="border-b border-slate-800 bg-slate-900/50 px-6 py-2 flex flex-wrap gap-2">
        {[
          { id: 'overview', label: '/admin · Overview' },
          { id: 'consents', label: '/admin · AI Consent Queue' },
          { id: 'jobs', label: '/admin · Render Queue' },
          { id: 'releases', label: '/admin · Signed Releases' },
          { id: 'ads_skills_users', label: '/admin · Users, Ads & Skills' },
          { id: 'audit', label: '/admin · Audit Trail' },
          { id: 'root_providers', label: '/root · AI Providers Mesh (GCM)' },
          { id: 'root_usage', label: '/root · Usage Ledger & Quotas' },
          { id: 'root_security', label: '/root · Security & Ed25519 Keys' },
        ].map((item) => (
          <button
            key={item.id}
            type="button"
            data-testid={`nav-${item.id}`}
            onClick={() => setSection(item.id as ControlSection)}
            className={`rounded-lg px-3 py-1.5 font-semibold cursor-pointer ${
              section === item.id ? 'bg-sky-600 text-white' : 'bg-slate-800 text-slate-300'
            }`}
          >
            {item.label}
          </button>
        ))}
      </nav>

      <main className="mx-auto max-w-7xl p-6 space-y-5">
        {section === 'overview' && overview && (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
              <p className="text-slate-400">Registered Accounts</p>
              <p className="mt-1 text-2xl font-black text-white">{overview.totalUsers}</p>
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
              <p className="text-slate-400">Pending AI Consent Verifications</p>
              <p className="mt-1 text-2xl font-black text-amber-400">{overview.pendingConsents}</p>
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
              <p className="text-slate-400">Signed Desktop Releases</p>
              <p className="mt-1 text-2xl font-black text-emerald-400">{overview.totalReleases}</p>
            </div>
          </div>
        )}

        {section === 'consents' && (
          <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 space-y-3">
            <h2 className="text-sm font-bold text-white">Digital Twin AI Consent Moderation Queue</h2>
            {consents.length === 0 ? (
              <p className="text-slate-400">No consent submissions awaiting moderation.</p>
            ) : (
              consents.map((c) => (
                <div
                  key={String(c.avatar_id)}
                  data-testid={`consent-row-${String(c.avatar_id)}`}
                  className="rounded-lg border border-slate-800 bg-slate-950 p-3 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="space-y-1">
                    <p className="font-bold text-white">
                      {String(c.avatar_name)} ({String(c.avatar_id)}) — Status:{' '}
                      <span className="text-amber-300">{String(c.status)}</span>
                    </p>
                    <p className="text-slate-400">Spoken: &ldquo;{String(c.spoken_transcript)}&rdquo;</p>
                    <p className="text-sky-400">
                      Phrase Score: {Number(c.phrase_match_score) * 100}% · Face Similarity:{' '}
                      {Number(c.face_match_score) * 100}%
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      data-testid={`btn-approve-consent-${String(c.avatar_id)}`}
                      onClick={() => handleApproveConsent(String(c.avatar_id), 'approve')}
                      className="rounded bg-emerald-600 px-3 py-1.5 font-bold text-white cursor-pointer"
                    >
                      Approve Twin
                    </button>
                    <button
                      type="button"
                      onClick={() => handleApproveConsent(String(c.avatar_id), 'reject')}
                      className="rounded bg-rose-600 px-3 py-1.5 font-bold text-white cursor-pointer"
                    >
                      Reject
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {section === 'jobs' && (
          <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 space-y-3">
            <h2 className="text-sm font-bold text-white">MariaDB `render_jobs` Transactional Lease Monitor</h2>
            {jobs.map((j) => (
              <div
                key={String(j.id)}
                className="rounded border border-slate-800 bg-slate-950 p-3 flex items-center justify-between"
              >
                <div>
                  <span className="font-mono font-bold text-sky-300">{String(j.id)}</span> · {String(j.modality)} ·{' '}
                  <span className="uppercase text-amber-300">{String(j.status)}</span> ({String(j.progress_pct)}%)
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    await adminApi(`/api/admin/jobs/${String(j.id)}/refund`, token, { method: 'POST' });
                    void refreshData();
                  }}
                  className="rounded bg-slate-800 px-2.5 py-1 text-rose-300 border border-slate-700 cursor-pointer"
                >
                  Cancel &amp; Refund Unrendered
                </button>
              </div>
            ))}
          </div>
        )}

        {section === 'releases' && (
          <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 space-y-3">
            <h2 className="text-sm font-bold text-white">Ed25519-Signed `nexaspeech` Tauri Desktop Releases</h2>
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
              <input
                value={relVersion}
                onChange={(e) => setRelVersion(e.target.value)}
                placeholder="1.0.1"
                className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
              />
              <select
                value={relPlatform}
                onChange={(e) => setRelPlatform(e.target.value)}
                className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
              >
                <option value="linux_appimage">Linux .AppImage</option>
                <option value="linux_deb">Linux .deb</option>
                <option value="windows_exe">Windows NSIS .exe</option>
                <option value="macos_dmg">macOS .dmg</option>
              </select>
              <input
                value={relUrl}
                onChange={(e) => setRelUrl(e.target.value)}
                className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
              />
              <button
                type="button"
                onClick={handlePublishRelease}
                className="rounded bg-emerald-600 px-3 py-1.5 font-bold text-white cursor-pointer"
              >
                Sign &amp; Publish Release
              </button>
            </div>
            {releases.map((r) => (
              <div key={String(r.id)} className="rounded border border-slate-800 bg-slate-950 p-2.5 font-mono">
                v{String(r.version)} ({String(r.platform)}) · sig: {String(r.ed25519_sig).slice(0, 24)}…
              </div>
            ))}
          </div>
        )}

        {section === 'ads_skills_users' && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 space-y-2">
              <h3 className="text-sm font-bold text-white">Accounts ({users.length})</h3>
              {users.slice(0, 10).map((u) => (
                <div key={String(u.id)} className="rounded bg-slate-950 p-2">
                  {String(u.email)} — role: <strong>{String(u.role)}</strong> · plan: {String(u.plan)}
                </div>
              ))}
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 space-y-2">
              <h3 className="text-sm font-bold text-white">Promo Banners &amp; Remote Studio Skills</h3>
              <input
                placeholder="Banner Title"
                value={adTitle}
                onChange={(e) => setAdTitle(e.target.value)}
                className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
              />
              <input
                placeholder="https://..."
                value={adUrl}
                onChange={(e) => setAdUrl(e.target.value)}
                className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
              />
              <button
                type="button"
                onClick={handleCreateAd}
                className="rounded bg-sky-600 px-3 py-1.5 font-bold text-white cursor-pointer"
              >
                Publish Promo Campaign
              </button>
            </div>
          </div>
        )}

        {section === 'audit' && (
          <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 space-y-2">
            <h2 className="text-sm font-bold text-white">Immutable Control Plane Audit Trail</h2>
            {auditLogs.map((l) => (
              <div key={String(l.id)} className="rounded bg-slate-950 p-2 font-mono">
                [{String(l.created_at)}] ({String(l.actor_role)}) {String(l.action)} → {String(l.target_type)}:
                {String(l.target_id)}
              </div>
            ))}
          </div>
        )}

        {section === 'root_providers' && (
          <div className="rounded-xl border border-amber-500/30 bg-slate-900 p-4 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-amber-300">
                Creator `/root/ai-providers` Mesh (AES-256-GCM Vault · 10s Hot-Swap TTL)
              </h2>
            </div>

            {rootAccessDeniedMsg && (
              <div data-testid="root-denied-alert" className="rounded bg-rose-950 border border-rose-600 p-3 text-rose-200">
                {rootAccessDeniedMsg}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-6 gap-2">
              <input
                data-testid="input-provider-name"
                placeholder="Provider Name"
                value={provName}
                onChange={(e) => setProvName(e.target.value)}
                className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
              />
              <select
                value={provModality}
                onChange={(e) => setProvModality(e.target.value)}
                className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
              >
                {MODALITIES.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
              <select
                value={provDriver}
                onChange={(e) => setProvDriver(e.target.value)}
                className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
              >
                {PROVIDER_DRIVERS.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
              <input
                placeholder="Base URL or http://127.0.0.1:20129/v1"
                value={provUrl}
                onChange={(e) => setProvUrl(e.target.value)}
                className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
              />
              <input
                data-testid="input-provider-apikey"
                type="password"
                placeholder="Write-Only API Key (GCM)"
                value={provApiKey}
                onChange={(e) => setProvApiKey(e.target.value)}
                className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
              />
              <button
                type="button"
                data-testid="btn-add-provider"
                onClick={handleCreateProvider}
                className="rounded bg-amber-600 hover:bg-amber-500 px-3 py-1.5 font-bold text-white cursor-pointer"
              >
                Hot-Swap Add (Prio {provPriority})
              </button>
            </div>

            <div className="space-y-2">
              {providers.map((p) => (
                <div
                  key={String(p.id)}
                  data-testid={`provider-row-${String(p.name)}`}
                  className="rounded-lg border border-slate-800 bg-slate-950 p-3 flex flex-wrap items-center justify-between gap-2"
                >
                  <div>
                    <strong className="text-white">{String(p.name)}</strong> ·{' '}
                    <span className="text-sky-400">{String(p.modality)}</span> ({String(p.driver)}) · prio{' '}
                    {String(p.priority)} · key: <span className="font-mono text-amber-300">{String(p.keyHint || 'none')}</span>{' '}
                    · circuit: <span className="text-emerald-400">{String(p.circuitState)}</span>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={async () => {
                        await adminApi(`/api/root/ai-providers/${String(p.id)}/test`, token, { method: 'POST' });
                        void refreshData();
                      }}
                      className="rounded bg-slate-800 px-2.5 py-1 text-sky-300 cursor-pointer"
                    >
                      Probe Health
                    </button>
                    <input
                      type="number"
                      aria-label="Default Priority"
                      value={provPriority}
                      onChange={(e) => setProvPriority(Number(e.target.value))}
                      className="w-16 rounded border border-slate-800 bg-slate-900 px-1.5 py-0.5 text-white"
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {section === 'root_usage' && (
          <div className="rounded-xl border border-amber-500/30 bg-slate-900 p-4 space-y-2">
            <h2 className="text-sm font-bold text-amber-300">Double-Entry `ai_usage_ledger` (Holds, Settlements &amp; Auto-Refunds)</h2>
            {ledgerEntries.slice(0, 25).map((e) => (
              <div key={String(e.id)} className="rounded bg-slate-950 p-2 font-mono">
                #{String(e.id)} user={String(e.user_id)} [{String(e.entry_type).toUpperCase()}] {String(e.units)} units ({String(e.modality)}) — {String(e.note)}
              </div>
            ))}
          </div>
        )}

        {section === 'root_security' && securityInfo && (
          <div className="rounded-xl border border-amber-500/30 bg-slate-900 p-4 space-y-2">
            <h2 className="text-sm font-bold text-amber-300">Ed25519 Offline License Keyring &amp; IP Allowlists</h2>
            <p className="font-mono text-sky-300">
              Active Ed25519 Public Key: {String(securityInfo.ed25519PublicKeyHex)}
            </p>
          </div>
        )}
      </main>
    </div>
  );
}
