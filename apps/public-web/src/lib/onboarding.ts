/**
 * Onboarding completion.
 *
 * The funnel's "Done — take me in" path must mark onboarding complete on the
 * server so the next login skips the wizard. The dedicated endpoint
 * `POST /api/auth/onboarding/complete` does not exist yet (requested in
 * frontend-backend-contract.md); until it lands, this helper degrades
 * honestly to `POST /api/auth/onboarding/skip`, which calls the same
 * `User.completeOnboarding` server-side and is therefore a correct
 * completion — not a silent no-op. Any other failure is surfaced to the
 * caller so the UI can show an error and a retry instead of pretending the
 * step worked.
 */
export interface OnboardingApi {
  (path: string, token: string, options?: { method?: string; body?: unknown }): Promise<{
    ok: boolean;
    status: number;
    data?: { user?: { onboardingCompleted?: boolean } };
    error?: { code: string; message: string };
  }>;
}

export async function completeOnboarding(
  api: OnboardingApi,
  token: string
): Promise<{ ok: boolean; usedFallback: boolean; message: string }> {
  const complete = await api('/api/auth/onboarding/complete', token, { method: 'POST' });
  if (complete.ok) return { ok: true, usedFallback: false, message: 'Onboarding complete.' };
  if (complete.status === 404) {
    const skip = await api('/api/auth/onboarding/skip', token, { method: 'POST' });
    if (skip.ok) {
      return {
        ok: true,
        usedFallback: true,
        message: 'Onboarding complete (via the skip endpoint — the dedicated complete endpoint is not in the API yet).',
      };
    }
    return { ok: false, usedFallback: true, message: skip.error?.message || 'Could not complete onboarding.' };
  }
  return { ok: false, usedFallback: false, message: complete.error?.message || 'Could not complete onboarding.' };
}
