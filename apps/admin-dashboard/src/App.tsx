import React, { useCallback, useEffect, useState } from 'react';
import { MODALITIES, PROVIDER_DRIVERS } from '@nexaspeech/shared-contract';
import { useTheme } from './lib/theme';
import { ThemeToggle } from './components/ThemeToggle';
import { EmptyState, ErrorAlert, LoadingState, SkeletonList } from './components/StateViews';
import { ConfirmDialog } from './components/ConfirmDialog';
import { adminApi } from './lib/api';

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
  const [quotaOk, setQuotaOk] = useState(true);
  const [grantMsg, setGrantMsg] = useState('');
  const [grantOk, setGrantOk] = useState(true);

  // Per-section load state: a section renders its empty state ONLY after a
  // successful load with zero rows. While loading it shows a skeleton; on
  // failure an error with retry. (Was: every section flashed "empty" on
  // every load, and failures were swallowed.)
  type SectionStatus = { state: 'loading' | 'ok' | 'error'; message?: string };
  const [sectionStatus, setSectionStatus] = useState<Record<string, SectionStatus>>({});
  const setSectionStatusEntry = (key: string, status: SectionStatus) =>
    setSectionStatus((prev) => ({ ...prev, [key]: status }));
  const sectionLoading = (key: string) => sectionStatus[key]?.state !== 'ok' && sectionStatus[key]?.state !== 'error';
  const sectionError = (key: string) => (sectionStatus[key]?.state === 'error' ? sectionStatus[key]?.message || 'Load failed' : '');

  // Confirm dialog state for destructive actions
  const [confirm, setConfirm] = useState<{
    title: string;
    body: string;
    confirmLabel: string;
    onConfirm: () => void;
  } | null>(null);

  // Per-provider priority (was: one shared `provPriority` driving every row
  // and the Add button label). Row edits are kept per provider until Saved.
  const [provPriorities, setProvPriorities] = useState<Record<string, number>>({});
  const [provSaveMsg, setProvSaveMsg] = useState<Record<string, string>>({});
  const [probeMsg, setProbeMsg] = useState<Record<string, string>>({});

  // Form feedback (was: silent fire-and-refresh)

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
  const [skillMsg, setSkillMsg] = useState('');
  const [skillOk, setSkillOk] = useState(true);
  const [releaseMsg, setReleaseMsg] = useState('');
  const [releaseOk, setReleaseOk] = useState(true);
  const [adMsg, setAdMsg] = useState('');
  const [adOk, setAdOk] = useState(true);

  // Section data loading / error (every section except Overview renders
  // its empty state only after a load finishes, never while loading).
  const [dataLoading, setDataLoading] = useState(true);
  const [dataError, setDataError] = useState('');

  const handleUpsertSkill = async () => {
    if (!skillName.trim()) {
      setSkillOk(false);
      setSkillMsg('Give the skill a name first.');
      return;
    }
    const res = await adminApi('/api/admin/skills', token, {
      method: 'POST',
      body: { id: skillId || undefined, name: skillName, description: skillDesc, manifest: {} },
    });
    if (res.ok) {
      setSkillOk(true);
      setSkillMsg(`Remote skill “${skillName}” saved.`);
      setSkillId('');
      setSkillName('');
      setSkillDesc('');
      void refreshData();
    } else {
      setSkillOk(false);
      setSkillMsg(res.error?.message || 'Could not save the remote skill.');
    }
  };

  const handleSetQuotas = async () => {
    setQuotaMsg('');
    const userId = Number(quotaUserId);
    if (!quotaUserId.trim() || !Number.isInteger(userId) || userId <= 0) {
      setQuotaOk(false);
      setQuotaMsg('Enter a numeric user ID (a whole number above 0).');
      return;
    }
    if (!(quotaSoft > 0) || !(quotaHard > 0)) {
      setQuotaOk(false);
      setQuotaMsg('Soft and hard limits must both be above 0 units.');
      return;
    }
    if (quotaSoft > quotaHard) {
      setQuotaOk(false);
      setQuotaMsg('The soft limit cannot be higher than the hard limit.');
      return;
    }
    const res = await adminApi<{ summary: unknown }>('/api/root/ai-usage/quotas', token, {
      method: 'POST',
      body: { userId, softLimitUnits: quotaSoft, hardLimitUnits: quotaHard },
    });
    setQuotaOk(res.ok);
    setQuotaMsg(res.ok ? `Quotas set for user ${quotaUserId}: soft ${quotaSoft.toLocaleString()} / hard ${quotaHard.toLocaleString()} units.` : `${res.status} ${res.error?.code}: ${res.error?.message}`);
    if (res.ok) void refreshData();
  };

  const handleGrantUnits = async () => {
    setGrantMsg('');
    const userId = Number(grantUserId);
    if (!grantUserId.trim() || !Number.isInteger(userId) || userId <= 0) {
      setGrantOk(false);
      setGrantMsg('Enter a numeric user ID (a whole number above 0).');
      return;
    }
    if (!(grantUnits > 0)) {
      setGrantOk(false);
      setGrantMsg('Grant an amount above 0 units.');
      return;
    }
    if (!window.confirm(`Grant ${grantUnits.toLocaleString()} units to user ${grantUserId}${grantNote ? ` (${grantNote})` : ''}? This writes a ledger entry immediately.`)) return;
    const res = await adminApi('/api/root/ai-usage/grant', token, {
      method: 'POST',
      body: { userId, units: grantUnits, note: grantNote },
    });
    setGrantOk(res.ok);
    setGrantMsg(res.ok ? `Granted ${grantUnits.toLocaleString()} units to user ${grantUserId}.` : `${res.status} ${res.error?.code}: ${res.error?.message}`);
    if (res.ok) void refreshData();
  };

  const confirmGrantUnits = () => {
    const userId = Number(grantUserId);
    if (!Number.isInteger(userId) || userId <= 0 || !Number.isFinite(grantUnits) || grantUnits <= 0) {
      void handleGrantUnits(); // runs validation and shows the error
      return;
    }
    setConfirm({
      title: 'Grant units?',
      body: `This grants ${grantUnits.toLocaleString()} units to user ${userId} (${grantNote || 'no note'}). The grant is recorded in the double-entry ledger and cannot be undone from here.`,
      confirmLabel: 'Grant Units',
      onConfirm: () => {
        setConfirm(null);
        void handleGrantUnits();
      },
    });
  };

  const refreshData = useCallback(async () => {
    if (!token) return;
    setDataLoading(true);
    setDataError('');
    const ov = await adminApi<{ totalUsers: number; pendingConsents: number; totalReleases: number }>(
      '/api/admin/overview',
      token
    );
    if (ov.ok && ov.data) {
      setOverview(ov.data);
      setSectionStatusEntry('overview', { state: 'ok' });
    } else {
      setSectionStatusEntry('overview', { state: 'error', message: ov.error?.message || 'Overview failed to load' });
      if (ov.error?.code === 'NETWORK_ERROR') setDataError(ov.error.message);
    }

    const endpoints: Array<{
      key: string;
      path: string;
      apply: (data: Record<string, unknown>) => void;
    }> = [
      { key: 'consents', path: '/api/admin/consents', apply: (d) => setConsents((d.consents as Array<Record<string, unknown>>) || []) },
      { key: 'jobs', path: '/api/admin/jobs', apply: (d) => setJobs((d.jobs as Array<Record<string, unknown>>) || []) },
      { key: 'releases', path: '/api/admin/releases', apply: (d) => setReleases((d.releases as Array<Record<string, unknown>>) || []) },
      { key: 'users', path: '/api/admin/users', apply: (d) => setUsers((d.users as Array<Record<string, unknown>>) || []) },
      { key: 'audit', path: '/api/admin/audit-logs', apply: (d) => setAuditLogs((d.logs as Array<Record<string, unknown>>) || []) },
      { key: 'skills', path: '/api/admin/skills', apply: (d) => setRemoteSkills((d.skills as Array<Record<string, unknown>>) || []) },
      { key: 'catalog_models', path: '/api/v1/models', apply: (d) => setCatalogModels((d.models as Array<Record<string, unknown>>) || []) },
      { key: 'catalog_voices', path: '/api/v1/voices', apply: (d) => setCatalogVoices((d.voices as Array<Record<string, unknown>>) || []) },
      { key: 'catalog_avatars', path: '/api/v1/avatars', apply: (d) => setCatalogAvatars((d.avatars as Array<Record<string, unknown>>) || []) },
    ];
    await Promise.all(
      endpoints.map(async ({ key, path, apply }) => {
        setSectionStatusEntry(key, { state: 'loading' });
        const res = await adminApi<Record<string, unknown>>(path, token);
        if (res.ok && res.data) {
          apply(res.data);
          setSectionStatusEntry(key, { state: 'ok' });
        } else {
          // The catalog endpoints 401 for admin/root tokens until the backend
          // allows control-plane tokens (P0-10) — say so, don't flash "empty".
          const hint =
            key.startsWith('catalog') && res.status === 401
              ? 'Catalog is unavailable for control-plane tokens (backend fix pending: allow admin/root tokens on /api/v1/* reads).'
              : res.error?.message || 'Load failed';
          setSectionStatusEntry(key, { state: 'error', message: hint });
        }
      })
    );

    if (realm === 'root') {
      const [pRes, lRes, sRes] = await Promise.all([
        adminApi<{ providers: Array<Record<string, unknown>> }>('/api/root/ai-providers', token),
        adminApi<{ entries: Array<Record<string, unknown>> }>('/api/root/ai-usage', token),
        adminApi<Record<string, unknown>>('/api/root/security', token),
      ]);
      if (pRes.ok && pRes.data) {
        setProviders(pRes.data.providers);
        setSectionStatusEntry('root_providers', { state: 'ok' });
        // Seed per-row priorities from the server (never the shared form state).
        setProvPriorities((prev) => {
          const next = { ...prev };
          for (const p of pRes.data!.providers) next[String(p.id)] = Number(p.priority ?? 5);
          return next;
        });
      } else {
        setSectionStatusEntry('root_providers', { state: 'error', message: pRes.error?.message || 'Providers failed to load' });
      }
      if (lRes.ok && lRes.data) {
        setLedgerEntries(lRes.data.entries);
        setSectionStatusEntry('root_usage', { state: 'ok' });
      } else {
        setSectionStatusEntry('root_usage', { state: 'error', message: lRes.error?.message || 'Ledger failed to load' });
      }
      if (sRes.ok && sRes.data) {
        setSecurityInfo(sRes.data);
        setSectionStatusEntry('root_security', { state: 'ok' });
      } else {
        setSectionStatusEntry('root_security', { state: 'error', message: sRes.error?.message || 'Security summary failed to load' });
      }
    }
    setDataLoading(false);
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
    const doIt = async () => {
      const res = await adminApi(`/api/admin/consents/${avatarId}/${decision}`, token, {
        method: 'POST',
        body: { reason: `Moderator ${decision}d via /admin queue` },
      });
      if (!res.ok) {
        setSectionStatusEntry('consents', { state: 'error', message: `${decision} failed: ${res.error?.message || 'unknown error'}` });
      }
      void refreshData();
    };
    if (decision === 'reject') {
      setConfirm({
        title: 'Reject this consent?',
        body: `Rejecting avatar ${avatarId} blocks the twin from rendering. The user will need to submit a new consent statement. This cannot be undone from here.`,
        confirmLabel: 'Reject Twin',
        onConfirm: () => {
          setConfirm(null);
          void doIt();
        },
      });
      return;
    }
    void doIt();
  };

  const handleCancelAndRefundJob = (jobId: string) => {
    setConfirm({
      title: 'Cancel job and refund unrendered scenes?',
      body: `Job ${jobId} will be cancelled and every unrendered scene refunded to the owner's quota. Completed scenes stay settled. This cannot be undone.`,
      confirmLabel: 'Cancel & Refund',
      onConfirm: () => {
        setConfirm(null);
        void (async () => {
          // /cancel is the correct endpoint — the old UI called /refund here,
          // which corrupts completed jobs (P1-01).
          const res = await adminApi(`/api/admin/jobs/${jobId}/cancel`, token, { method: 'POST' });
          if (!res.ok) {
            setSectionStatusEntry('jobs', { state: 'error', message: `Cancel failed: ${res.error?.message || 'unknown error'}` });
          }
          void refreshData();
        })();
      },
    });
  };

  const handleSaveProviderPriority = async (providerId: string) => {
    const priority = provPriorities[providerId];
    if (!Number.isFinite(priority)) {
      setProvSaveMsg((prev) => ({ ...prev, [providerId]: 'Priority must be a number.' }));
      return;
    }
    const res = await adminApi(`/api/root/ai-providers/${providerId}`, token, {
      method: 'PATCH',
      body: { priority },
    });
    if (res.ok) {
      setProvSaveMsg((prev) => ({ ...prev, [providerId]: `Priority saved (${priority}).` }));
      void refreshData();
    } else if (res.status === 404) {
      setProvSaveMsg((prev) => ({
        ...prev,
        [providerId]: 'Priority editing needs PATCH /api/root/ai-providers/:id — not in the API yet (see frontend-backend-contract.md).',
      }));
    } else {
      setProvSaveMsg((prev) => ({ ...prev, [providerId]: `Save failed: ${res.error?.message || 'unknown error'}` }));
    }
  };

  const handleProbeProvider = async (providerId: string, providerName: string) => {
    const res = await adminApi(`/api/root/ai-providers/${providerId}/test`, token, { method: 'POST' });
    setProbeMsg((prev) => ({
      ...prev,
      [providerId]: res.ok
        ? `Probe for ${providerName}: OK (health recorded by the server).`
        : `Probe for ${providerName} failed: ${res.error?.message || 'unknown error'}`,
    }));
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
    const res = await adminApi('/api/admin/releases', token, {
      method: 'POST',
      body: { version: relVersion, platform: relPlatform, downloadUrl: relUrl },
    });
    if (res.ok) {
      setReleaseOk(true);
      setReleaseMsg(`Release v${relVersion} (${relPlatform}) published.`);
      void refreshData();
    } else {
      setReleaseOk(false);
      setReleaseMsg(res.error?.message || 'Could not publish the release.');
    }
  };

  const handleCreateAd = async () => {
    if (!adTitle) {
      setAdOk(false);
      setAdMsg('Give the promo banner a title first.');
      return;
    }
    const res = await adminApi('/api/admin/ads', token, {
      method: 'POST',
      body: { title: adTitle, targetUrl: adUrl, placement: 'studio_banner' },
    });
    if (res.ok) {
      setAdOk(true);
      setAdMsg(`Promo campaign “${adTitle}” published.`);
      setAdTitle('');
      void refreshData();
    } else {
      setAdOk(false);
      setAdMsg(res.error?.message || 'Could not publish the promo campaign.');
    }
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
            <p className="text-[var(--nx-muted)]">Sign in with your control-plane account. Admin and root use separate credentials.</p>
          </div>
          <input
            data-testid="admin-login-email"
            type="email"
            aria-label="Admin or root email address"
            autoComplete="username"
            placeholder="Control-plane email"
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
            className="w-full rounded-lg bg-[var(--nx-accent)] hover:bg-[var(--nx-accent-hover)] py-2 font-bold text-white cursor-pointer"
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
          { id: 'overview', label: '/admin · Overview', rootOnly: false },
          { id: 'consents', label: '/admin · AI Consent Queue', rootOnly: false },
          { id: 'jobs', label: '/admin · Render Queue', rootOnly: false },
          { id: 'releases', label: '/admin · Signed Releases', rootOnly: false },
          { id: 'ads_skills_users', label: '/admin · Users, Ads & Skills', rootOnly: false },
          { id: 'catalog', label: '/admin · Catalog & Voices', rootOnly: false },
          { id: 'skills', label: '/admin · Remote Skills', rootOnly: false },
          { id: 'audit', label: '/admin · Audit Trail', rootOnly: false },
          { id: 'root_providers', label: '/root · AI Providers Mesh (GCM)', rootOnly: true },
          { id: 'root_usage', label: '/root · Usage Ledger & Quotas', rootOnly: true },
          { id: 'root_security', label: '/root · Security & Ed25519 Keys', rootOnly: true },
        ]
          // Root sections are hidden from admin-realm users entirely — an
          // admin used to see them and get a misleading "empty" list that
          // was really an access boundary.
          .filter((item) => realm === 'root' || !item.rootOnly)
          .map((item) => (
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

      {confirm && (
        <ConfirmDialog
          title={confirm.title}
          body={confirm.body}
          confirmLabel={confirm.confirmLabel}
          onConfirm={confirm.onConfirm}
          onCancel={() => setConfirm(null)}
        />
      )}

      <main id="main" tabIndex={-1} className="nx-main max-w-7xl p-4 sm:p-6 space-y-5">
        {dataError && <ErrorAlert message={dataError} onRetry={() => void refreshData()} />}
        {section.startsWith('root_') && realm !== 'root' && (
          <div className="rounded-xl border border-[var(--nx-warn-border)] bg-[var(--nx-panel)] p-4">
            <h2 className="text-sm font-bold text-[var(--nx-warn-text)]">Requires /root realm</h2>
            <p className="text-[var(--nx-muted)]">
              This section is only available to the creator `/root` realm. Your session is `/admin`.
            </p>
          </div>
        )}
        {section === 'overview' && sectionError('overview') && (
          <div role="alert" className="nx-alert nx-alert-error">
            {sectionError('overview')}
            <div style={{ marginTop: '0.5rem' }}>
              <button type="button" onClick={() => void refreshData()} className="nx-btn nx-btn-danger" style={{ padding: '0.25rem 0.75rem' }}>
                Try again
              </button>
            </div>
          </div>
        )}
        {section === 'overview' && !overview && !sectionError('overview') && (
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

        {!dataLoading && section === 'consents' && (
          <div className="rounded-xl border border-[var(--nx-border)] bg-[var(--nx-panel)] p-4 space-y-3">
            <h2 className="text-sm font-bold text-[var(--nx-text)]">Digital Twin AI Consent Moderation Queue</h2>
            <p className="text-[var(--nx-muted)]">
              Consent statements here are <strong>unverified</strong>: no video is recorded and no face check runs in
              this build. Review the typed statement against the required script — your approval is the only gate.
            </p>
            {sectionLoading('consents') && <SkeletonList rows={3} />}
            {sectionError('consents') && (
              <div role="alert" className="nx-alert nx-alert-error">
                {sectionError('consents')}
                <div style={{ marginTop: '0.5rem' }}>
                  <button type="button" onClick={() => void refreshData()} className="nx-btn nx-btn-danger" style={{ padding: '0.25rem 0.75rem' }}>
                    Try again
                  </button>
                </div>
              </div>
            )}
            {!sectionLoading('consents') && !sectionError('consents') && consents.length === 0 ? (
              <EmptyState
                title="Consent queue is clear"
                body="No Digital Twin consent submissions are awaiting moderation. New submissions appear here with their phrase-match score."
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
                      {c.face_match_score === null || c.face_match_score === undefined
                        ? 'not measured (unverified statement — no face check ran)'
                        : `${Number(c.face_match_score) * 100}%`}
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      data-testid={`btn-approve-consent-${String(c.avatar_id)}`}
                      onClick={() => handleApproveConsent(String(c.avatar_id), 'approve')}
                      className="rounded bg-[var(--nx-success)] px-3 py-1.5 font-bold text-white cursor-pointer"
                    >
                      Approve Twin
                    </button>
                    <button
                      type="button"
                      data-testid={`btn-reject-consent-${String(c.avatar_id)}`}
                      onClick={() => handleApproveConsent(String(c.avatar_id), 'reject')}
                      className="rounded bg-[var(--nx-danger)] px-3 py-1.5 font-bold text-white cursor-pointer"
                    >
                      Reject
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {!dataLoading && section === 'jobs' && (
          <div className="rounded-xl border border-[var(--nx-border)] bg-[var(--nx-panel)] p-4 space-y-3">
            <h2 className="text-sm font-bold text-[var(--nx-text)]">MariaDB `render_jobs` Transactional Lease Monitor</h2>
            {sectionLoading('jobs') && <SkeletonList rows={3} />}
            {sectionError('jobs') && (
              <div role="alert" className="nx-alert nx-alert-error">
                {sectionError('jobs')}
                <div style={{ marginTop: '0.5rem' }}>
                  <button type="button" onClick={() => void refreshData()} className="nx-btn nx-btn-danger" style={{ padding: '0.25rem 0.75rem' }}>
                    Try again
                  </button>
                </div>
              </div>
            )}
            {!sectionLoading('jobs') && !sectionError('jobs') && jobs.length === 0 ? (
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
                  onClick={() => handleCancelAndRefundJob(String(j.id))}
                  className="rounded bg-[var(--nx-panel-2)] px-2.5 py-1 text-[var(--nx-danger-text)] border border-[var(--nx-border-strong)] cursor-pointer"
                >
                  Cancel &amp; Refund Unrendered
                </button>
              </div>
              ))
            )}
          </div>
        )}

        {!dataLoading && section === 'releases' && (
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
                className="rounded bg-[var(--nx-success)] px-3 py-1.5 font-bold text-white cursor-pointer"
              >
                Sign &amp; Publish Release
              </button>
            </div>
            {releaseMsg && (
              <p role={releaseOk ? 'status' : 'alert'} className={releaseOk ? 'text-[var(--nx-success-text)]' : 'text-[var(--nx-danger-text)]'}>
                {releaseMsg}
              </p>
            )}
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

        {!dataLoading && section === 'ads_skills_users' && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="rounded-xl border border-[var(--nx-border)] bg-[var(--nx-panel)] p-4 space-y-2">
              <h3 className="text-sm font-bold text-[var(--nx-text)]">Accounts ({users.length})</h3>
              {sectionLoading('users') && <SkeletonList rows={3} />}
              {sectionError('users') && (
                <div role="alert" className="nx-alert nx-alert-error">
                  {sectionError('users')}
                </div>
              )}
              {!sectionLoading('users') && !sectionError('users') && users.length === 0 ? (
                <EmptyState title="No accounts found" body="No user accounts match the current control-plane view." />
              ) : (
                <>
                  <p className="text-[var(--nx-muted)]">Showing the first {Math.min(10, users.length)} of {users.length} accounts.</p>
                  {users.slice(0, 10).map((u) => (
                  <div key={String(u.id)} className="rounded bg-[var(--nx-bg-deep)] p-2">
                    {String(u.email)} — role: <strong>{String(u.role)}</strong> · plan: {String(u.plan)}
                  </div>
                  ))}
                </>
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
                className="rounded bg-[var(--nx-accent)] px-3 py-1.5 font-bold text-white cursor-pointer"
              >
                Publish Promo Campaign
              </button>
              {adMsg && (
                <p role={adOk ? 'status' : 'alert'} className={adOk ? 'text-[var(--nx-success-text)]' : 'text-[var(--nx-danger-text)]'}>
                  {adMsg}
                </p>
              )}
            </div>
          </div>
        )}

        {section === 'catalog' && (
          <div className="space-y-4">
            {(sectionError('catalog_models') || sectionError('catalog_voices') || sectionError('catalog_avatars')) && (
              <div role="alert" className="nx-alert nx-alert-error">
                {[sectionError('catalog_models'), sectionError('catalog_voices'), sectionError('catalog_avatars')]
                  .filter(Boolean)
                  .join(' ')}
                <div style={{ marginTop: '0.5rem' }}>
                  <button type="button" onClick={() => void refreshData()} className="nx-btn nx-btn-danger" style={{ padding: '0.25rem 0.75rem' }}>
                    Try again
                  </button>
                </div>
              </div>
            )}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="rounded-xl border border-[var(--nx-border)] bg-[var(--nx-panel-2)] p-4 space-y-2">
                <h3 className="text-sm font-bold text-[var(--nx-text)]">Stock Avatars ({catalogAvatars.length})</h3>
                {sectionLoading('catalog_avatars') && <SkeletonList rows={3} />}
                {!sectionLoading('catalog_avatars') && catalogAvatars.slice(0, 12).map((a) => (
                  <div key={String(a.id)} className="rounded bg-[var(--nx-bg-deep)] p-2">
                    <strong>{String(a.name)}</strong> · {String(a.kind)} · consent: {String(a.consent_status)}
                  </div>
                ))}
                {!sectionLoading('catalog_avatars') && catalogAvatars.length === 0 && !sectionError('catalog_avatars') && <p className="text-[var(--nx-muted)]">No avatars returned by /api/v1/avatars.</p>}
              </div>
              <div className="rounded-xl border border-[var(--nx-border)] bg-[var(--nx-panel-2)] p-4 space-y-2">
                <h3 className="text-sm font-bold text-[var(--nx-text)]">Voice Library ({catalogVoices.length})</h3>
                {sectionLoading('catalog_voices') && <SkeletonList rows={3} />}
                {!sectionLoading('catalog_voices') && catalogVoices.slice(0, 12).map((v) => (
                  <div key={String(v.id)} className="rounded bg-[var(--nx-bg-deep)] p-2">
                    <strong>{String(v.name)}</strong> · {String(v.category || v.model_family || '')} · {String(v.language_code || '')}
                  </div>
                ))}
                {!sectionLoading('catalog_voices') && catalogVoices.length === 0 && !sectionError('catalog_voices') && <p className="text-[var(--nx-muted)]">No voices returned by /api/v1/voices.</p>}
              </div>
              <div className="rounded-xl border border-[var(--nx-border)] bg-[var(--nx-panel-2)] p-4 space-y-2">
                <h3 className="text-sm font-bold text-[var(--nx-text)]">AI Models ({catalogModels.length})</h3>
                {sectionLoading('catalog_models') && <SkeletonList rows={3} />}
                {!sectionLoading('catalog_models') && catalogModels.slice(0, 12).map((m, i) => (
                  <div key={String((m as Record<string, unknown>).id || i)} className="rounded bg-[var(--nx-bg-deep)] p-2 font-mono">
                    {String((m as Record<string, unknown>).id || (m as Record<string, unknown>).name || JSON.stringify(m))}
                  </div>
                ))}
                {!sectionLoading('catalog_models') && catalogModels.length === 0 && !sectionError('catalog_models') && <p className="text-[var(--nx-muted)]">No models returned by /api/v1/models.</p>}
                <p className="text-[var(--nx-muted)]">Hyperframes templates (75+ captions, 63+ lower-thirds) ship in the Studio bundle; curation of the public catalog (feature/unfeature) needs a dedicated /api/admin/catalog endpoint — see frontend-backend-contract.md.</p>
              </div>
            </div>
          </div>
        )}

        {!dataLoading && section === 'skills' && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="rounded-xl border border-[var(--nx-border)] bg-[var(--nx-panel-2)] p-4 space-y-2">
              <h3 className="text-sm font-bold text-[var(--nx-text)]">Remote Studio Skills ({remoteSkills.length})</h3>
              {sectionLoading('skills') && <SkeletonList rows={3} />}
              {sectionError('skills') && (
                <div role="alert" className="nx-alert nx-alert-error">
                  {sectionError('skills')}
                </div>
              )}
              {!sectionLoading('skills') && !sectionError('skills') && remoteSkills.map((s) => (
                <div key={String(s.id)} className="rounded bg-[var(--nx-bg-deep)] p-2.5">
                  <strong>{String(s.name)}</strong> <span className="font-mono text-[var(--nx-muted)]">({String(s.id)})</span>
                  <p className="text-[var(--nx-muted)]">{String(s.description || '')}</p>
                  <p className="text-[var(--nx-muted)]">enabled: {String(s.enabled)} · updated: {String(s.updated_at)}</p>
                </div>
              ))}
              {!sectionLoading('skills') && !sectionError('skills') && remoteSkills.length === 0 && <p className="text-[var(--nx-muted)]">No remote skills registered.</p>}
            </div>
            <div className="rounded-xl border border-[var(--nx-border)] bg-[var(--nx-panel-2)] p-4 space-y-2">
              <h3 className="text-sm font-bold text-[var(--nx-text)]">Register / Update Remote Skill</h3>
              <label className="nx-field-label" htmlFor="input-skill-id">
                Skill ID (blank = auto)
              </label>
              <input
                id="input-skill-id"
                aria-label="Skill ID, blank for auto"
                placeholder="Skill ID (blank = auto)"
                value={skillId}
                onChange={(e) => setSkillId(e.target.value)}
                className="w-full rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2.5 py-1.5 text-[var(--nx-text)]"
              />
              <label className="nx-field-label" htmlFor="input-skill-name">
                Skill name
              </label>
              <input
                id="input-skill-name"
                data-testid="input-skill-name"
                aria-label="Skill name"
                placeholder="Skill Name"
                value={skillName}
                onChange={(e) => setSkillName(e.target.value)}
                className="w-full rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2.5 py-1.5 text-[var(--nx-text)]"
              />
              <label className="nx-field-label" htmlFor="input-skill-desc">
                Description
              </label>
              <input
                id="input-skill-desc"
                aria-label="Skill description"
                placeholder="Description"
                value={skillDesc}
                onChange={(e) => setSkillDesc(e.target.value)}
                className="w-full rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2.5 py-1.5 text-[var(--nx-text)]"
              />
              <button
                type="button"
                data-testid="btn-upsert-skill"
                onClick={handleUpsertSkill}
                className="rounded bg-[var(--nx-accent)] px-3 py-1.5 font-bold text-white cursor-pointer"
              >
                Upsert Remote Skill
              </button>
              {skillMsg && (
                <p role={skillOk ? 'status' : 'alert'} className={skillOk ? 'text-[var(--nx-success-text)]' : 'text-[var(--nx-danger-text)]'}>
                  {skillMsg}
                </p>
              )}
            </div>
          </div>
        )}

        {!dataLoading && section === 'audit' && (
          <div className="rounded-xl border border-[var(--nx-border)] bg-[var(--nx-panel)] p-4 space-y-2">
            <h2 className="text-sm font-bold text-[var(--nx-text)]">Immutable Control Plane Audit Trail</h2>
            {sectionLoading('audit') && <SkeletonList rows={3} />}
            {sectionError('audit') && (
              <div role="alert" className="nx-alert nx-alert-error">
                {sectionError('audit')}
              </div>
            )}
            {!sectionLoading('audit') && !sectionError('audit') && auditLogs.length === 0 ? (
              <EmptyState
                title="No audit events yet"
                body="Every admin and root action is recorded here with actor, action and target. The trail is empty until the first control-plane action happens."
              />
            ) : (
              auditLogs.map((l) => (
                <div key={String(l.id)} className="rounded bg-[var(--nx-bg-deep)] p-2 font-mono break-all">
                  [{String(l.created_at)}] ({String(l.actor_role)}) {String(l.action)} → {String(l.target_type)}:
                  {String(l.target_id)}
                </div>
              ))
            )}
          </div>
        )}

        {!dataLoading && section === 'root_providers' && (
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

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2">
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
              <label className="flex items-center gap-1.5">
                <span className="text-[var(--nx-muted)]">Priority</span>
                <input
                  type="number"
                  aria-label="Priority for the new provider"
                  value={provPriority}
                  onChange={(e) => setProvPriority(Number(e.target.value))}
                  className="w-16 rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-1.5 py-1.5 text-[var(--nx-text)]"
                />
              </label>
              <button
                type="button"
                data-testid="btn-add-provider"
                onClick={handleCreateProvider}
                className="rounded bg-[var(--nx-warn)] hover:bg-[var(--nx-warn-hover)] px-3 py-1.5 font-bold text-white cursor-pointer sm:col-span-2 lg:col-span-1"
              >
                Add Provider (Prio {provPriority})
              </button>
            </div>
            <p className="text-[var(--nx-muted)]">
              Priority applies to the new provider only. Existing providers keep the priority they were created with.
            </p>

            <div className="space-y-2">
              {sectionLoading('providers') && <SkeletonList rows={3} />}
              {sectionError('providers') && (
                <div role="alert" className="nx-alert nx-alert-error">
                  {sectionError('providers')}
                </div>
              )}
              {!sectionLoading('providers') && !sectionError('providers') && providers.length === 0 ? (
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
                  <div className="flex gap-2 items-center">
                    <button
                      type="button"
                      onClick={() => handleProbeProvider(String(p.id), String(p.name))}
                      className="rounded bg-[var(--nx-panel-2)] px-2.5 py-1 text-[var(--nx-accent-text)] cursor-pointer"
                    >
                      Probe Health
                    </button>
                    <label className="flex items-center gap-1 text-[var(--nx-muted)]">
                      Prio
                      <input
                        type="number"
                        aria-label={`Priority for ${String(p.name)}`}
                        value={provPriorities[String(p.id)] ?? Number(p.priority) ?? 0}
                        onChange={(e) =>
                          setProvPriorities((prev) => ({ ...prev, [String(p.id)]: Number(e.target.value) }))
                        }
                        className="w-16 rounded border border-[var(--nx-border)] bg-[var(--nx-panel)] px-1.5 py-0.5 text-[var(--nx-text)]"
                      />
                    </label>
                    <button
                      type="button"
                      data-testid={`btn-save-provider-priority-${String(p.name)}`}
                      onClick={() => void handleSaveProviderPriority(String(p.id))}
                      className="rounded bg-[var(--nx-panel-2)] px-2.5 py-1 text-[var(--nx-text)] border border-[var(--nx-border-strong)] cursor-pointer"
                    >
                      Save
                    </button>
                  </div>
                  {(provSaveMsg[String(p.id)] || probeMsg[String(p.id)]) && (
                    <p role="status" className="w-full text-[var(--nx-muted)]">
                      {[provSaveMsg[String(p.id)], probeMsg[String(p.id)]].filter(Boolean).join(' ')}
                    </p>
                  )}
                </div>
                ))
              )}
            </div>
          </div>
        )}

        {!dataLoading && section === 'root_usage' && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="rounded-xl border border-[var(--nx-warn-border)] bg-[var(--nx-panel)] p-4 space-y-2">
                <h3 className="text-sm font-bold text-[var(--nx-warn-text)]">Per-User Soft / Hard Quota Governors</h3>
                <label className="nx-field-label" htmlFor="input-quota-user-id">
                  User ID (numeric)
                </label>
                <input
                  id="input-quota-user-id"
                  data-testid="input-quota-user-id"
                  aria-label="Quota user ID, numeric"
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
                {quotaMsg && (
                  <p role={quotaOk ? 'status' : 'alert'} className={quotaOk ? 'text-[var(--nx-success-text)]' : 'text-[var(--nx-danger-text)]'}>
                    {quotaMsg}
                  </p>
                )}
              </div>
              <div className="rounded-xl border border-[var(--nx-warn-border)] bg-[var(--nx-panel)] p-4 space-y-2">
                <h3 className="text-sm font-bold text-[var(--nx-warn-text)]">Admin Units Grant (admin_grant ledger entry)</h3>
                <label className="nx-field-label" htmlFor="input-grant-user-id">
                  User ID (numeric)
                </label>
                <input
                  id="input-grant-user-id"
                  aria-label="Grant user ID, numeric"
                  placeholder="User ID (numeric)"
                  value={grantUserId}
                  onChange={(e) => setGrantUserId(e.target.value)}
                  className="w-full rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2.5 py-1.5 text-[var(--nx-text)]"
                />
                <label className="nx-field-label" htmlFor="input-grant-units">
                  Units to grant
                </label>
                <input
                  id="input-grant-units"
                  type="number"
                  aria-label="Grant units"
                  value={grantUnits}
                  onChange={(e) => setGrantUnits(Number(e.target.value))}
                  className="w-full rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2.5 py-1.5 text-[var(--nx-text)]"
                />
                <label className="nx-field-label" htmlFor="input-grant-note">
                  Note
                </label>
                <input
                  id="input-grant-note"
                  aria-label="Grant note"
                  placeholder="Note"
                  value={grantNote}
                  onChange={(e) => setGrantNote(e.target.value)}
                  className="w-full rounded border border-[var(--nx-border-strong)] bg-[var(--nx-bg-deep)] px-2.5 py-1.5 text-[var(--nx-text)]"
                />
                <button
                  type="button"
                  data-testid="btn-grant-units"
                  onClick={confirmGrantUnits}
                  disabled={!grantUserId || !grantUnits}
                  className="rounded bg-[var(--nx-accent)] px-3 py-1.5 font-bold text-[var(--nx-accent-on)] cursor-pointer disabled:opacity-50"
                >
                  Grant Units
                </button>
                {grantMsg && (
                  <p role={grantOk ? 'status' : 'alert'} className={grantOk ? 'text-[var(--nx-success-text)]' : 'text-[var(--nx-danger-text)]'}>
                    {grantMsg}
                  </p>
                )}
              </div>
            </div>
            <div className="rounded-xl border border-[var(--nx-warn-border)] bg-[var(--nx-panel)] p-4 space-y-2">
              <h2 className="text-sm font-bold text-[var(--nx-warn-text)]">Double-Entry `ai_usage_ledger` (Holds, Settlements &amp; Auto-Refunds)</h2>
              {sectionLoading('ledger') && <SkeletonList rows={3} />}
              {sectionError('ledger') && (
                <div role="alert" className="nx-alert nx-alert-error">
                  {sectionError('ledger')}
                </div>
              )}
              {!sectionLoading('ledger') && !sectionError('ledger') && ledgerEntries.length === 0 ? (
                <EmptyState
                  title="No ledger entries yet"
                  body="Holds, settlements, refunds and admin grants appear here as soon as usage is recorded. The ledger is the audit source for all billing."
                />
              ) : (
                <>
                  <p className="text-[var(--nx-muted)]">Showing the latest {Math.min(25, ledgerEntries.length)} of {ledgerEntries.length} entries.</p>
                  {ledgerEntries.slice(0, 25).map((e) => (
                  <div key={String(e.id)} className="rounded bg-[var(--nx-bg-deep)] p-2 font-mono break-all">
                    #{String(e.id)} user={String(e.user_id)} [{String(e.entry_type).toUpperCase()}] {String(e.units)} units ({String(e.modality)}) — {String(e.note)}
                  </div>
                  ))}
                </>
              )}
            </div>
          </div>
        )}

        {section === 'root_security' && sectionLoading('security') && (
          <div className="space-y-3">
            <LoadingState label="Loading security summary…" />
            <SkeletonList rows={3} />
          </div>
        )}
        {section === 'root_security' && sectionError('security') && (
          <div role="alert" className="nx-alert nx-alert-error">
            {sectionError('security')}
            <div style={{ marginTop: '0.5rem' }}>
              <button type="button" onClick={() => void refreshData()} className="nx-btn nx-btn-danger" style={{ padding: '0.25rem 0.75rem' }}>
                Try again
              </button>
            </div>
          </div>
        )}
        {section === 'root_security' && !sectionLoading('security') && !sectionError('security') && !securityInfo && (
          <div className="rounded-xl border border-[var(--nx-warn-border)] bg-[var(--nx-panel)] p-4 space-y-2">
            <h2 className="text-sm font-bold text-[var(--nx-warn-text)]">Ed25519 Offline License Keyring</h2>
            <EmptyState
              title="Security details unavailable"
              body="The /root security summary did not load — sign in with a /root token, or check that the control API is reachable."
            />
          </div>
        )}
        {section === 'root_security' && securityInfo && (
          <div className="rounded-xl border border-[var(--nx-warn-border)] bg-[var(--nx-panel)] p-4 space-y-4">
            <h2 className="text-sm font-bold text-[var(--nx-warn-text)]">Ed25519 Offline License Keyring &amp; IP Allowlists</h2>
            <p className="font-mono text-[var(--nx-accent-text)]">
              Active Ed25519 Public Key: {String(securityInfo.ed25519PublicKeyHex)}
            </p>
            {Array.isArray(securityInfo.ipRules) && (
              <div>
                <h3 className="text-sm font-bold text-[var(--nx-text)]">IP Rules ({securityInfo.ipRules.length})</h3>
                {securityInfo.ipRules.length === 0 ? (
                  <p className="text-[var(--nx-muted)]">No IP allowlist rules returned by the server.</p>
                ) : (
                  securityInfo.ipRules.map((r, i) => (
                    <div key={i} className="rounded bg-[var(--nx-bg-deep)] p-2 font-mono">
                      {JSON.stringify(r)}
                    </div>
                  ))
                )}
              </div>
            )}
            {Array.isArray(securityInfo.staffAdmins) && (
              <div>
                <h3 className="text-sm font-bold text-[var(--nx-text)]">Staff Admins ({securityInfo.staffAdmins.length})</h3>
                {securityInfo.staffAdmins.length === 0 ? (
                  <p className="text-[var(--nx-muted)]">No staff admins returned by the server.</p>
                ) : (
                  securityInfo.staffAdmins.map((a, i) => (
                    <div key={i} className="rounded bg-[var(--nx-bg-deep)] p-2 font-mono">
                      {JSON.stringify(a)}
                    </div>
                  ))
                )}
              </div>
            )}
            {!Array.isArray(securityInfo.ipRules) && !Array.isArray(securityInfo.staffAdmins) && (
              <p className="text-[var(--nx-muted)]">
                The security summary only returned the Ed25519 public key. IP allowlist and staff-admin management
                need a dedicated API — see frontend-backend-contract.md.
              </p>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
