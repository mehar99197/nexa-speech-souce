import React, { useCallback, useEffect, useState } from 'react';
import { MODALITIES, PROVIDER_DRIVERS } from '@nexaspeech/shared-contract';
import { useTheme } from './lib/theme';
import { ThemeToggle } from './components/ThemeToggle';
import { EmptyState, LoadingState, SkeletonList } from './components/StateViews';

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
  | 'catalog'
  | 'skills'
  | 'audit'
  | 'root_providers'
  | 'root_usage'
  | 'root_security';

export function App() {
  const { mode: themeMode, cycle: cycleTheme } = useTheme();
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
  const [catalogModels, setCatalogModels] = useState<Array<Record<string, unknown>>>([]);
  const [catalogVoices, setCatalogVoices] = useState<Array<Record<string, unknown>>>([]);
  const [catalogAvatars, setCatalogAvatars] = useState<Array<Record<string, unknown>>>([]);
  const [remoteSkills, setRemoteSkills] = useState<Array<Record<string, unknown>>>([]);

  // Root-only state
  const [providers, setProviders] = useState<Array<Record<string, unknown>>>([]);
  const [ledgerEntries, setLedgerEntries] = useState<Array<Record<string, unknown>>>([]);
  const [securityInfo, setSecurityInfo] = useState<Record<string, unknown> | null>(null);
  const [rootAccessDeniedMsg, setRootAccessDeniedMsg] = useState('');
  const [quotaMsg, setQuotaMsg] = useState('');
  const [grantMsg, setGrantMsg] = useState('');

  // Quota / grant form
  const [quotaUserId, setQuotaUserId] = useState('');
  const [quotaSoft, setQuotaSoft] = useState(250000);
  const [quotaHard, setQuotaHard] = useState(500000);
  const [grantUserId, setGrantUserId] = useState('');
  const [grantUnits, setGrantUnits] = useState(50000);
  const [grantNote, setGrantNote] = useState('Creator root grant');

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

  // Remote skill form
  const [skillId, setSkillId] = useState('');
  const [skillName, setSkillName] = useState('');
  const [skillDesc, setSkillDesc] = useState('');

  const handleUpsertSkill = async () => {
    if (!skillName.trim()) return;
    await adminApi('/api/admin/skills', token, {
      method: 'POST',
      body: { id: skillId || undefined, name: skillName, description: skillDesc, manifest: {} },
    });
    setSkillId('');
    setSkillName('');
    setSkillDesc('');
    void refreshData();
  };

  const handleSetQuotas = async () => {
    setQuotaMsg('');
    const res = await adminApi<{ summary: unknown }>('/api/root/ai-usage/quotas', token, {
      method: 'POST',
      body: { userId: Number(quotaUserId), softLimitUnits: quotaSoft, hardLimitUnits: quotaHard },
    });
    setQuotaMsg(res.ok ? `Quotas set for user ${quotaUserId}: soft ${quotaSoft.toLocaleString()} / hard ${quotaHard.toLocaleString()} units.` : `${res.status} ${res.error?.code}: ${res.error?.message}`);
    if (res.ok) void refreshData();
  };

  const handleGrantUnits = async () => {
    setGrantMsg('');
    const res = await adminApi('/api/root/ai-usage/grant', token, {
      method: 'POST',
      body: { userId: Number(grantUserId), units: grantUnits, note: grantNote },
    });
    setGrantMsg(res.ok ? `Granted ${grantUnits.toLocaleString()} units to user ${grantUserId}.` : `${res.status} ${res.error?.code}: ${res.error?.message}`);
    if (res.ok) void refreshData();
  };

  const refreshData = useCallback(async () => {
    if (!token) return;
    const ov = await adminApi<{ totalUsers: number; pendingConsents: number; totalReleases: number }>(
      '/api/admin/overview',
      token
    );
    if (ov.ok && ov.data) setOverview(ov.data);

    const [cRes, jRes, rRes, uRes, aRes, sRes, mRes, vRes, avRes] = await Promise.all([
      adminApi<{ consents: Array<Record<string, unknown>> }>('/api/admin/consents', token),
      adminApi<{ jobs: Array<Record<string, unknown>> }>('/api/admin/jobs', token),
      adminApi<{ releases: Array<Record<string, unknown>> }>('/api/admin/releases', token),
      adminApi<{ users: Array<Record<string, unknown>> }>('/api/admin/users', token),
      adminApi<{ logs: Array<Record<string, unknown>> }>('/api/admin/audit-logs', token),
      adminApi<{ skills: Array<Record<string, unknown>> }>('/api/admin/skills', token),
      adminApi<{ models: Array<Record<string, unknown>> }>('/api/v1/models', token),
      adminApi<{ voices: Array<Record<string, unknown>> }>('/api/v1/voices', token),
      adminApi<{ avatars: Array<Record<string, unknown>> }>('/api/v1/avatars', token),
    ]);
    if (cRes.ok && cRes.data) setConsents(cRes.data.consents);
    if (jRes.ok && jRes.data) setJobs(jRes.data.jobs);
    if (rRes.ok && rRes.data) setReleases(rRes.data.releases);
    if (uRes.ok && uRes.data) setUsers(uRes.data.users);
    if (aRes.ok && aRes.data) setAuditLogs(aRes.data.logs);
    if (sRes.ok && sRes.data) setRemoteSkills(sRes.data.skills);
    if (mRes.ok && mRes.data) setCatalogModels(mRes.data.models);
    if (vRes.ok && vRes.data) setCatalogVoices(vRes.data.voices);
    if (avRes.ok && avRes.data) setCatalogAvatars(avRes.data.avatars);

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
      <div className="nx-app flex items-center justify-center p-4">
        <a href="#main" className="nx-skip-link">
          Skip to sign-in
        </a>
        <main id="main" tabIndex={-1} className="w-full max-w-md">
        <form
          onSubmit={handleLogin}
          className="w-full rounded-2xl border border-[var(--nx-border)] bg-[var(--nx-panel)] p-6 space-y-4 text-xs"
        >
          <div>
            <span className="rounded bg-[var(--nx-warn-soft)] text-[var(--nx-warn-text)] px-2 py-0.5 font-bold">
              SOVEREIGN CONTROL PLANE
            </span>
            <h1 className="mt-2 text-lg font-black text-[var(--nx-text)]">NexaSpeech `/admin` &amp; `/root` Sign In</h1>
            <p className="text-[var(--nx-muted)]">Dual-realm JWT isolation (`JWT_ADMIN_SECRET` vs `JWT_ROOT_SECRET`).</p>
          </div>
          <input
            data-testid="admin-login-email"
            type="email"
            aria-label="Admin or root email address"
            autoComplete="username"
            placeholder="admin@nexaspeech.local or root@nexaspeech.local"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="w-full rounded-lg border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-3 py-2 text-[var(--nx-text)]"
          />
          <input
            data-testid="admin-login-password"
            type="password"
            aria-label="Control plane password"
            autoComplete="current-password"
            placeholder="Password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full rounded-lg border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-3 py-2 text-[var(--nx-text)]"
          />
          {loginError && (
            <p role="alert" className="text-[var(--nx-danger-text)]">
              {loginError}
            </p>
          )}
          <button
            type="submit"
            data-testid="admin-btn-submit"
            className="w-full rounded-lg bg-sky-600 hover:bg-sky-500 py-2 font-bold text-white cursor-pointer"
          >
            Enter Control Dashboard
          </button>
        </form>
        </main>
      </div>
    );
  }

  return (
    <div className="nx-app text-xs">
      <a href="#main" className="nx-skip-link">
        Skip to dashboard
      </a>
      <header className="nx-header px-6 py-3 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <span className="font-black text-sm text-[var(--nx-text)]">NEXASPEECH CONTROL</span>
          <span
            data-testid="control-realm-badge"
            className={`rounded px-2 py-0.5 font-bold uppercase ${
              realm === 'root' ? 'bg-[var(--nx-warn-soft)] text-[var(--nx-warn-text)]' : 'bg-[var(--nx-accent-soft)] text-[var(--nx-accent-text)]'
            }`}
          >
            Realm: /{realm}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <ThemeToggle mode={themeMode} onCycle={cycleTheme} />
          <button
            type="button"
            data-testid="admin-btn-logout"
            onClick={() => {
              localStorage.removeItem('nexaspeech_control_token');
              localStorage.removeItem('nexaspeech_control_realm');
              setToken('');
              setRealm(null);
            }}
            className="rounded border border-[var(--nx-border-strong)] px-3 py-1 text-[var(--nx-text-2)] cursor-pointer"
          >
            Sign Out
          </button>
        </div>
      </header>

      <nav aria-label="Control sections" className="nx-nav px-6 py-2 flex flex-wrap gap-2">
        {[
          { id: 'overview', label: '/admin · Overview' },
          { id: 'consents', label: '/admin · AI Consent Queue' },
          { id: 'jobs', label: '/admin · Render Queue' },
          { id: 'releases', label: '/admin · Signed Releases' },
          { id: 'ads_skills_users', label: '/admin · Users, Ads & Skills' },
          { id: 'catalog', label: '/admin · Catalog & Voices' },
          { id: 'skills', label: '/admin · Remote Skills' },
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
            aria-current={section === item.id ? 'page' : undefined}
            className="nx-tab"
          >
            {item.label}
          </button>
        ))}
      </nav>

      <main id="main" tabIndex={-1} className="nx-main max-w-7xl p-6 space-y-5">
        {section === 'overview' && !overview && (
          <div className="space-y-3">
            <LoadingState label="Loading control-plane overview…" />
            <SkeletonList rows={3} />
          </div>
        )}
        {section === 'overview' && overview && (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="rounded-xl border border-[var(--nx-border)] bg-[var(--nx-panel)] p-4">
              <p className="text-[var(--nx-muted)]">Registered Accounts</p>
              <p className="mt-1 text-2xl font-black text-[var(--nx-text)]">{overview.totalUsers}</p>
            </div>
            <div className="rounded-xl border border-[var(--nx-border)] bg-[var(--nx-panel)] p-4">
              <p className="text-[var(--nx-muted)]">Pending AI Consent Verifications</p>
              <p className="mt-1 text-2xl font-black text-[var(--nx-warn-text)]">{overview.pendingConsents}</p>
            </div>
            <div className="rounded-xl border border-[var(--nx-border)] bg-[var(--nx-panel)] p-4">
              <p className="text-[var(--nx-muted)]">Signed Desktop Releases</p>
              <p className="mt-1 text-2xl font-black text-[var(--nx-success-text)]">{overview.totalReleases}</p>
            </div>
          </div>
        )}

        {section === 'consents' && (
          <div className="rounded-xl border border-[var(--nx-border)] bg-[var(--nx-panel)] p-4 space-y-3">
            <h2 className="text-sm font-bold text-[var(--nx-text)]">Digital Twin AI Consent Moderation Queue</h2>
            {consents.length === 0 ? (
              <EmptyState
                title="Consent queue is clear"
                body="No Digital Twin consent submissions are awaiting moderation. New submissions appear here with their phrase-match and face-similarity scores."
              />
            ) : (
              consents.map((c) => (
                <div
                  key={String(c.avatar_id)}
                  data-testid={`consent-row-${String(c.avatar_id)}`}
                  className="rounded-lg border border-[var(--nx-border)] bg-[var(--nx-bg-deep)] p-3 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="space-y-1">
                    <p className="font-bold text-[var(--nx-text)]">
                      {String(c.avatar_name)} ({String(c.avatar_id)}) — Status:{' '}
                      <span className="text-[var(--nx-warn-text)]">{String(c.status)}</span>
                    </p>
                    <p className="text-[var(--nx-muted)]">Spoken: &ldquo;{String(c.spoken_transcript)}&rdquo;</p>
                    <p className="text-[var(--nx-accent-text)]">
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
          <div className="rounded-xl border border-[var(--nx-border)] bg-[var(--nx-panel)] p-4 space-y-3">
            <h2 className="text-sm font-bold text-[var(--nx-text)]">MariaDB `render_jobs` Transactional Lease Monitor</h2>
            {jobs.length === 0 ? (
              <EmptyState
                title="No render jobs yet"
                body="Jobs appear here as soon as a Studio render is enqueued. Queued, running and failed jobs can be cancelled with an automatic refund of unrendered scenes."
              />
            ) : (
              jobs.map((j) => (
              <div
                key={String(j.id)}
                className="rounded border border-[var(--nx-border)] bg-[var(--nx-bg-deep)] p-3 flex items-center justify-between"
              >
                <div>
                  <span className="font-mono font-bold text-[var(--nx-accent-text)]">{String(j.id)}</span> · {String(j.modality)} ·{' '}
                  <span className="uppercase text-[var(--nx-warn-text)]">{String(j.status)}</span> ({String(j.progress_pct)}%)
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    await adminApi(`/api/admin/jobs/${String(j.id)}/refund`, token, { method: 'POST' });
                    void refreshData();
                  }}
                  className="rounded bg-[var(--nx-panel-2)] px-2.5 py-1 text-[var(--nx-danger-text)] border border-[var(--nx-border-strong)] cursor-pointer"
                >
                  Cancel &amp; Refund Unrendered
                </button>
              </div>
              ))
            )}
          </div>
        )}

        {section === 'releases' && (
          <div className="rounded-xl border border-[var(--nx-border)] bg-[var(--nx-panel)] p-4 space-y-3">
            <h2 className="text-sm font-bold text-[var(--nx-text)]">Ed25519-Signed `nexaspeech` Tauri Desktop Releases</h2>
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
              <input
                aria-label="Release version"
                value={relVersion}
                onChange={(e) => setRelVersion(e.target.value)}
                placeholder="1.0.1"
                className="rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2.5 py-1.5 text-[var(--nx-text)]"
              />
              <select
                aria-label="Release platform"
                value={relPlatform}
                onChange={(e) => setRelPlatform(e.target.value)}
                className="rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2.5 py-1.5 text-[var(--nx-text)]"
              >
                <option value="linux_appimage">Linux .AppImage</option>
                <option value="linux_deb">Linux .deb</option>
                <option value="windows_exe">Windows NSIS .exe</option>
                <option value="macos_dmg">macOS .dmg</option>
              </select>
              <input
                aria-label="Release download URL"
                value={relUrl}
                onChange={(e) => setRelUrl(e.target.value)}
                className="rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2.5 py-1.5 text-[var(--nx-text)]"
              />
              <button
                type="button"
                onClick={handlePublishRelease}
                className="rounded bg-emerald-600 px-3 py-1.5 font-bold text-white cursor-pointer"
              >
                Sign &amp; Publish Release
              </button>
            </div>
            {releases.length === 0 ? (
              <EmptyState
                title="No signed releases published"
                body="Publish the first Ed25519-signed desktop release above. Releases appear here with their version, platform and signature prefix."
              />
            ) : (
              releases.map((r) => (
                <div key={String(r.id)} className="rounded border border-[var(--nx-border)] bg-[var(--nx-bg-deep)] p-2.5 font-mono">
                  v{String(r.version)} ({String(r.platform)}) · sig: {String(r.ed25519_sig).slice(0, 24)}…
                </div>
              ))
            )}
          </div>
        )}

        {section === 'ads_skills_users' && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="rounded-xl border border-[var(--nx-border)] bg-[var(--nx-panel)] p-4 space-y-2">
              <h3 className="text-sm font-bold text-[var(--nx-text)]">Accounts ({users.length})</h3>
              {users.length === 0 ? (
                <EmptyState title="No accounts found" body="No user accounts match the current control-plane view." />
              ) : (
                users.slice(0, 10).map((u) => (
                  <div key={String(u.id)} className="rounded bg-[var(--nx-bg-deep)] p-2">
                    {String(u.email)} — role: <strong>{String(u.role)}</strong> · plan: {String(u.plan)}
                  </div>
                ))
              )}
            </div>
            <div className="rounded-xl border border-[var(--nx-border)] bg-[var(--nx-panel)] p-4 space-y-2">
              <h3 className="text-sm font-bold text-[var(--nx-text)]">Promo Banners &amp; Remote Studio Skills</h3>
              <input
                aria-label="Promo banner title"
                placeholder="Banner Title"
                value={adTitle}
                onChange={(e) => setAdTitle(e.target.value)}
                className="w-full rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2.5 py-1.5 text-[var(--nx-text)]"
              />
              <input
                aria-label="Promo banner target URL"
                placeholder="https://..."
                value={adUrl}
                onChange={(e) => setAdUrl(e.target.value)}
                className="w-full rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2.5 py-1.5 text-[var(--nx-text)]"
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

        {section === 'catalog' && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 space-y-2">
              <h3 className="text-sm font-bold text-white">Stock Avatars ({catalogAvatars.length})</h3>
              {catalogAvatars.slice(0, 12).map((a) => (
                <div key={String(a.id)} className="rounded bg-slate-950 p-2">
                  <strong>{String(a.name)}</strong> · {String(a.kind)} · consent: {String(a.consent_status)}
                </div>
              ))}
              {catalogAvatars.length === 0 && <p className="text-slate-400">No avatars returned by /api/v1/avatars.</p>}
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 space-y-2">
              <h3 className="text-sm font-bold text-white">Voice Library ({catalogVoices.length})</h3>
              {catalogVoices.slice(0, 12).map((v) => (
                <div key={String(v.id)} className="rounded bg-slate-950 p-2">
                  <strong>{String(v.name)}</strong> · {String(v.category || v.model_family || '')} · {String(v.language_code || '')}
                </div>
              ))}
              {catalogVoices.length === 0 && <p className="text-slate-400">No voices returned by /api/v1/voices.</p>}
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 space-y-2">
              <h3 className="text-sm font-bold text-white">AI Models ({catalogModels.length})</h3>
              {catalogModels.slice(0, 12).map((m, i) => (
                <div key={String((m as Record<string, unknown>).id || i)} className="rounded bg-slate-950 p-2 font-mono">
                  {String((m as Record<string, unknown>).id || (m as Record<string, unknown>).name || JSON.stringify(m))}
                </div>
              ))}
              {catalogModels.length === 0 && <p className="text-slate-400">No models returned by /api/v1/models.</p>}
              <p className="text-slate-500">Hyperframes templates (75+ captions, 63+ lower-thirds) ship in the Studio bundle; curation of the public catalog (feature/unfeature) needs a dedicated /api/admin/catalog endpoint — see NOTES-FOR-OTHER-OWNERS.md.</p>
            </div>
          </div>
        )}

        {section === 'skills' && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 space-y-2">
              <h3 className="text-sm font-bold text-white">Remote Studio Skills ({remoteSkills.length})</h3>
              {remoteSkills.map((s) => (
                <div key={String(s.id)} className="rounded bg-slate-950 p-2.5">
                  <strong>{String(s.name)}</strong> <span className="font-mono text-slate-500">({String(s.id)})</span>
                  <p className="text-slate-400">{String(s.description || '')}</p>
                  <p className="text-slate-500">enabled: {String(s.enabled)} · updated: {String(s.updated_at)}</p>
                </div>
              ))}
              {remoteSkills.length === 0 && <p className="text-slate-400">No remote skills registered.</p>}
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 space-y-2">
              <h3 className="text-sm font-bold text-white">Register / Update Remote Skill</h3>
              <input
                placeholder="Skill ID (blank = auto)"
                value={skillId}
                onChange={(e) => setSkillId(e.target.value)}
                className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
              />
              <input
                data-testid="input-skill-name"
                placeholder="Skill Name"
                value={skillName}
                onChange={(e) => setSkillName(e.target.value)}
                className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
              />
              <input
                placeholder="Description"
                value={skillDesc}
                onChange={(e) => setSkillDesc(e.target.value)}
                className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
              />
              <button
                type="button"
                data-testid="btn-upsert-skill"
                onClick={handleUpsertSkill}
                className="rounded bg-sky-600 px-3 py-1.5 font-bold text-white cursor-pointer"
              >
                Upsert Remote Skill
              </button>
            </div>
          </div>
        )}

        {section === 'audit' && (
          <div className="rounded-xl border border-[var(--nx-border)] bg-[var(--nx-panel)] p-4 space-y-2">
            <h2 className="text-sm font-bold text-[var(--nx-text)]">Immutable Control Plane Audit Trail</h2>
            {auditLogs.length === 0 ? (
              <EmptyState
                title="No audit events yet"
                body="Every admin and root action is recorded here with actor, action and target. The trail is empty until the first control-plane action happens."
              />
            ) : (
              auditLogs.map((l) => (
                <div key={String(l.id)} className="rounded bg-[var(--nx-bg-deep)] p-2 font-mono">
                  [{String(l.created_at)}] ({String(l.actor_role)}) {String(l.action)} → {String(l.target_type)}:
                  {String(l.target_id)}
                </div>
              ))
            )}
          </div>
        )}

        {section === 'root_providers' && (
          <div className="rounded-xl border border-[var(--nx-warn-border)] bg-[var(--nx-panel)] p-4 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-[var(--nx-warn-text)]">
                Creator `/root/ai-providers` Mesh (AES-256-GCM Vault · 10s Hot-Swap TTL)
              </h2>
            </div>

            {rootAccessDeniedMsg && (
              <div data-testid="root-denied-alert" role="alert" className="rounded bg-[var(--nx-danger-soft)] border border-[var(--nx-danger-border)] p-3 text-[var(--nx-danger-text)]">
                {rootAccessDeniedMsg}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-6 gap-2">
              <input
                data-testid="input-provider-name"
                aria-label="Provider name"
                placeholder="Provider Name"
                value={provName}
                onChange={(e) => setProvName(e.target.value)}
                className="rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2.5 py-1.5 text-[var(--nx-text)]"
              />
              <select
                aria-label="Provider modality"
                value={provModality}
                onChange={(e) => setProvModality(e.target.value)}
                className="rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2.5 py-1.5 text-[var(--nx-text)]"
              >
                {MODALITIES.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
              <select
                aria-label="Provider driver"
                value={provDriver}
                onChange={(e) => setProvDriver(e.target.value)}
                className="rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2.5 py-1.5 text-[var(--nx-text)]"
              >
                {PROVIDER_DRIVERS.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
              <input
                aria-label="Provider base URL"
                placeholder="Base URL or http://127.0.0.1:20129/v1"
                value={provUrl}
                onChange={(e) => setProvUrl(e.target.value)}
                className="rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2.5 py-1.5 text-[var(--nx-text)]"
              />
              <input
                data-testid="input-provider-apikey"
                aria-label="Provider API key (write-only, encrypted)"
                type="password"
                placeholder="Write-Only API Key (GCM)"
                value={provApiKey}
                onChange={(e) => setProvApiKey(e.target.value)}
                className="rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2.5 py-1.5 text-[var(--nx-text)]"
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
              {providers.length === 0 ? (
                <EmptyState
                  title="No AI providers configured"
                  body="Add a provider above to route TTS, avatar, translation and agent workloads. Keys are stored AES-256-GCM encrypted and never shown in full."
                />
              ) : (
                providers.map((p) => (
                <div
                  key={String(p.id)}
                  data-testid={`provider-row-${String(p.name)}`}
                  className="rounded-lg border border-[var(--nx-border)] bg-[var(--nx-bg-deep)] p-3 flex flex-wrap items-center justify-between gap-2"
                >
                  <div>
                    <strong className="text-[var(--nx-text)]">{String(p.name)}</strong> ·{' '}
                    <span className="text-[var(--nx-accent-text)]">{String(p.modality)}</span> ({String(p.driver)}) · prio{' '}
                    {String(p.priority)} · key: <span className="font-mono text-[var(--nx-warn-text)]">{String(p.keyHint || 'none')}</span>{' '}
                    · circuit: <span className="text-[var(--nx-success-text)]">{String(p.circuitState)}</span>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={async () => {
                        await adminApi(`/api/root/ai-providers/${String(p.id)}/test`, token, { method: 'POST' });
                        void refreshData();
                      }}
                      className="rounded bg-[var(--nx-panel-2)] px-2.5 py-1 text-[var(--nx-accent-text)] cursor-pointer"
                    >
                      Probe Health
                    </button>
                    <input
                      type="number"
                      aria-label="Default Priority"
                      value={provPriority}
                      onChange={(e) => setProvPriority(Number(e.target.value))}
                      className="w-16 rounded border border-[var(--nx-border)] bg-[var(--nx-panel)] px-1.5 py-0.5 text-[var(--nx-text)]"
                    />
                  </div>
                </div>
                ))
              )}
            </div>
          </div>
        )}

        {section === 'root_usage' && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="rounded-xl border border-[var(--nx-warn-border)] bg-[var(--nx-panel)] p-4 space-y-2">
                <h3 className="text-sm font-bold text-[var(--nx-warn-text)]">Per-User Soft / Hard Quota Governors</h3>
                <input
                  data-testid="input-quota-user-id"
                  placeholder="User ID (numeric)"
                  value={quotaUserId}
                  onChange={(e) => setQuotaUserId(e.target.value)}
                  className="w-full rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2.5 py-1.5 text-[var(--nx-text)]"
                />
                <div className="grid grid-cols-2 gap-2">
                  <label className="space-y-1">
                    <span className="text-[var(--nx-muted)]">Soft limit (units)</span>
                    <input
                      type="number"
                      value={quotaSoft}
                      onChange={(e) => setQuotaSoft(Number(e.target.value))}
                      className="w-full rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2.5 py-1.5 text-[var(--nx-text)]"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[var(--nx-muted)]">Hard limit (units)</span>
                    <input
                      type="number"
                      value={quotaHard}
                      onChange={(e) => setQuotaHard(Number(e.target.value))}
                      className="w-full rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2.5 py-1.5 text-[var(--nx-text)]"
                    />
                  </label>
                </div>
                <button
                  type="button"
                  data-testid="btn-set-quotas"
                  onClick={handleSetQuotas}
                  disabled={!quotaUserId}
                  className="rounded bg-[var(--nx-accent)] px-3 py-1.5 font-bold text-[var(--nx-accent-on)] cursor-pointer disabled:opacity-50"
                >
                  Set Quotas
                </button>
                {quotaMsg && <p className="text-[var(--nx-success-text)]">{quotaMsg}</p>}
              </div>
              <div className="rounded-xl border border-[var(--nx-warn-border)] bg-[var(--nx-panel)] p-4 space-y-2">
                <h3 className="text-sm font-bold text-[var(--nx-warn-text)]">Admin Credit Grant (admin_grant ledger entry)</h3>
                <input
                  placeholder="User ID (numeric)"
                  value={grantUserId}
                  onChange={(e) => setGrantUserId(e.target.value)}
                  className="w-full rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2.5 py-1.5 text-[var(--nx-text)]"
                />
                <input
                  type="number"
                  aria-label="Grant units"
                  value={grantUnits}
                  onChange={(e) => setGrantUnits(Number(e.target.value))}
                  className="w-full rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2.5 py-1.5 text-[var(--nx-text)]"
                />
                <input
                  placeholder="Note"
                  value={grantNote}
                  onChange={(e) => setGrantNote(e.target.value)}
                  className="w-full rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2.5 py-1.5 text-[var(--nx-text)]"
                />
                <button
                  type="button"
                  onClick={handleGrantUnits}
                  disabled={!grantUserId || !grantUnits}
                  className="rounded bg-[var(--nx-accent)] px-3 py-1.5 font-bold text-[var(--nx-accent-on)] cursor-pointer disabled:opacity-50"
                >
                  Grant Units
                </button>
                {grantMsg && <p className="text-[var(--nx-success-text)]">{grantMsg}</p>}
              </div>
            </div>
            <div className="rounded-xl border border-[var(--nx-warn-border)] bg-[var(--nx-panel)] p-4 space-y-2">
              <h2 className="text-sm font-bold text-[var(--nx-warn-text)]">Double-Entry `ai_usage_ledger` (Holds, Settlements &amp; Auto-Refunds)</h2>
              {ledgerEntries.length === 0 ? (
                <EmptyState
                  title="No ledger entries yet"
                  body="Holds, settlements, refunds and admin grants appear here as soon as usage is recorded. The ledger is the audit source for all billing."
                />
              ) : (
                ledgerEntries.slice(0, 25).map((e) => (
                  <div key={String(e.id)} className="rounded bg-[var(--nx-bg-deep)] p-2 font-mono">
                    #{String(e.id)} user={String(e.user_id)} [{String(e.entry_type).toUpperCase()}] {String(e.units)} units ({String(e.modality)}) — {String(e.note)}
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {section === 'root_security' && !securityInfo && (
          <div className="rounded-xl border border-[var(--nx-warn-border)] bg-[var(--nx-panel)] p-4 space-y-2">
            <h2 className="text-sm font-bold text-[var(--nx-warn-text)]">Ed25519 Offline License Keyring &amp; IP Allowlists</h2>
            <EmptyState
              title="Security details unavailable"
              body="The /root security summary did not load — sign in with a /root token, or check that the control API is reachable."
            />
          </div>
        )}
        {section === 'root_security' && securityInfo && (
          <div className="rounded-xl border border-[var(--nx-warn-border)] bg-[var(--nx-panel)] p-4 space-y-2">
            <h2 className="text-sm font-bold text-[var(--nx-warn-text)]">Ed25519 Offline License Keyring &amp; IP Allowlists</h2>
            <p className="font-mono text-[var(--nx-accent-text)]">
              Active Ed25519 Public Key: {String(securityInfo.ed25519PublicKeyHex)}
            </p>
          </div>
        )}
      </main>
    </div>
  );
}
