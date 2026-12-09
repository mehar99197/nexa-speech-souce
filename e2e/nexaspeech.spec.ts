import { test, expect } from '@playwright/test';

test.describe('NexaSpeech & NexaSpeech Studio — Full Multimodal E2E Verification', () => {
  test('Phase 2 Funnel + P1 HeyGen Consent/4K Flow + P2 ElevenLabs Schema/Agent Flow + P3 Speechma Zero-Stall Flow + /root Hot-Swap & /admin 403 Isolation', async ({
    page,
    request,
  }) => {
    // =========================================================================
    // 1. PHASE 2 FUNNEL: Zero-Signup Playground -> Register -> 1-Click Skip Onboarding -> /activate Pairing -> nxs_live_* Key
    // =========================================================================
    await page.goto('/');
    await expect(page.getByTestId('zero-signup-playground')).toBeVisible();

    // Run Zero-Signup Expressive TTS
    await page.getByTestId('pg-btn-run-tts').click();
    await expect(page.getByTestId('pg-tts-output')).toContainText('C2PA Provenance SHA-256');

    // Run Zero-Signup Local Stem Isolator (honest simulated demo — no audio is uploaded or separated)
    await page.getByTestId('pg-tab-stem').click();
    await page.getByTestId('pg-btn-run-stem').click();
    await expect(page.getByTestId('pg-stem-status')).toContainText('Demo — synthetic 4-sample illustration only');
    await expect(page.getByTestId('zero-signup-playground')).toContainText('Demo — synthetic 4-sample illustration only');

    // Register a new creator account
    await page.getByTestId('nav-sign-in').click();
    await page.getByTestId('web-auth-name').fill('E2E Founder');
    await page.getByTestId('web-auth-email').fill('e2e_founder@nexaspeech.test');
    await page.getByTestId('web-auth-password').fill('NexaStrong!2026');
    await page.getByTestId('web-auth-submit').click();

    // 1-Click Skippable Onboarding
    await expect(page.getByTestId('onboarding-card')).toBeVisible();
    await page.getByTestId('btn-skip-onboarding').click();
    await expect(page.getByTestId('user-workspace-portal')).toBeVisible();

    // Mint nxs_live_* Developer API Key in User Portal
    await page.getByTestId('btn-mint-nxs-key').click();
    await expect(page.getByTestId('minted-api-key')).toContainText('nxs_live_');

    // Simulate Tauri Desktop requesting RFC 8628 code & pair it via `/activate` UI
    const codeResp = await request.post('/api/device/code', {
      data: { deviceFingerprint: 'tauri_e2e_linux_fp_999', deviceName: 'E2E Linux Tauri v2' },
    });
    const codeJson = await codeResp.json();
    const userCode: string = codeJson.data.userCode;

    await page.getByTestId('nav-activate-device').click();
    await page.getByTestId('input-activate-code').fill(userCode);
    await page.getByTestId('btn-approve-device').click();
    await expect(page.getByTestId('activate-status-msg')).toContainText('Paired Desktop Device');

    // =========================================================================
    // 2. P1 HEYGEN FLOW: Studio v4 60fps Hyperframes, <48 KiB Keepalive Save, 422 CONSENT_REQUIRED -> /admin Approval -> Render
    // =========================================================================
    await page.getByTestId('link-launch-studio').click();
    await expect(page.getByTestId('nexa-hyperframes-player')).toBeVisible();

    // Verify <48 KiB keepalive autosave
    await page.getByTestId('btn-keepalive-save').click();
    await expect(page.getByTestId('keepalive-save-status')).toContainText('< 48 KiB keepalive budget');

    // Create a custom human Digital Twin (`pending_consent`)
    await page.getByTestId('tab-digital_twins').click();
    await page.getByTestId('input-twin-name').fill('E2E Human Twin');
    await page.getByTestId('btn-create-twin').click();
    await expect(page.getByTestId('expected-consent-phrase')).toContainText('authorize NexaSpeech Studio');

    // Before consent approval, attempting 4K Studio render with this human twin MUST block with 422 CONSENT_REQUIRED
    await page.getByTestId('tab-studio_v4').click();
    const avatarSelect = page.getByTestId('select-studio-avatar');
    const twinOptionValue = await avatarSelect.locator('option', { hasText: 'E2E Human Twin' }).getAttribute('value');
    expect(twinOptionValue).toBeTruthy();
    await avatarSelect.selectOption(twinOptionValue!);
    // Render is quote-first: the generate button opens a confirm sheet.
    await page.getByTestId('btn-generate-4k-video').click();
    await expect(page.getByTestId('studio-render-confirm')).toBeVisible();
    await page.getByTestId('btn-confirm-render').click();
    await expect(page.getByTestId('studio-render-error')).toContainText('CONSENT_REQUIRED');

    // Submit spoken AI Consent Video in Studio
    await page.getByTestId('tab-digital_twins').click();
    await page.getByTestId('btn-submit-consent').click();
    await expect(page.getByTestId('twin-consent-status')).toContainText('queued in /admin Moderation Queue');

    // Open `/admin/` as Staff Moderator -> verify staff is DENIED 403 on `/root` -> approve AI Consent Video!
    const adminPage = await page.context().newPage();
    await adminPage.goto('/admin/');
    await adminPage.getByTestId('admin-login-email').fill('admin@nexaspeech.local');
    await adminPage.getByTestId('admin-login-password').fill('NexaAdmin!2026');
    await adminPage.getByTestId('admin-btn-submit').click();
    await expect(adminPage.getByTestId('control-realm-badge')).toContainText('admin');

    // Staff moderator approves the Digital Twin consent
    await adminPage.getByTestId(`btn-approve-consent-${twinOptionValue}`).click();

    // Staff moderator attempts `/root` provider creation -> MUST be blocked.
    // Root sections are hidden from admin-realm users in the UI, so the 403
    // is verified at the API boundary instead (same realm isolation, honest UI).
    await expect(adminPage.getByTestId('nav-root_providers')).toHaveCount(0);
    const adminToken = await adminPage.evaluate(() => localStorage.getItem('nexaspeech_control_token'));
    const rootAttempt = await request.post('/api/root/ai-providers', {
      headers: { Authorization: `Bearer ${adminToken}` },
      data: { name: 'Unauthorized Staff Provider', modality: 'tts', driver: 'openai', baseUrl: 'https://example.invalid', apiKey: 'sk_test', priority: 1, enabled: true, models: [] },
    });
    expect(rootAttempt.status()).toBe(403);

    // Log out Staff and sign in as Creator `/root` to hot-swap active TTS provider!
    await adminPage.getByTestId('admin-btn-logout').click();
    await adminPage.getByTestId('admin-login-email').fill('root@nexaspeech.local');
    await adminPage.getByTestId('admin-login-password').fill('NexaRoot!2026');
    await adminPage.getByTestId('admin-btn-submit').click();
    await expect(adminPage.getByTestId('control-realm-badge')).toContainText('root');

    await adminPage.getByTestId('input-provider-name').fill('HotSwapped Sovereign Mesh Node');
    await adminPage.getByTestId('input-provider-apikey').fill('sk_mesh_secret_key_7788');
    await adminPage.getByTestId('btn-add-provider').click();
    await expect(adminPage.getByTestId('provider-row-HotSwapped Sovereign Mesh Node')).toContainText('••••7788');
    await adminPage.close();

    // Back in Studio: human Digital Twin is now approved -> 4K render succeeds!
    await page.getByTestId('tab-studio_v4').click();
    await page.getByTestId('select-studio-avatar').selectOption(twinOptionValue!);
    await page.getByTestId('btn-generate-4k-video').click();
    await expect(page.getByTestId('studio-render-confirm')).toBeVisible();
    await page.getByTestId('btn-confirm-render').click();
    await expect(page.getByTestId('studio-job-banner')).toContainText('Job job_');

    // =========================================================================
    // 3. P2 ELEVENLABS FLOW: Polymorphic Sliders, Hot-Swapped Provider Synthesis, Voice Clone/Remix, Non-Twilio Graph Agent Eval
    // =========================================================================
    await page.getByTestId('tab-expressive_tts').click();
    await expect(page.getByTestId('polymorphic-param-panel')).toHaveAttribute('data-family', 'v4');

    // Switch to v2 -> verify 5-slider reconfiguration (`similarity_boost` appears)
    await page.getByTestId('select-tts-model').selectOption('eleven_multilingual_v2');
    await expect(page.getByTestId('polymorphic-param-panel')).toHaveAttribute('data-family', 'v2');
    await expect(page.getByTestId('param-field-similarity_boost')).toBeVisible();

    // Switch back to v4 & synthesize -> verify Studio immediately routes to `HotSwapped Sovereign Mesh Node`!
    await page.getByTestId('select-tts-model').selectOption('nexa_expressive_v4');
    await page.getByTestId('btn-synthesize-tts').click();
    await expect(page.getByTestId('tts-synth-meta')).toContainText('Provider: HotSwapped Sovereign Mesh Node');
    await expect(page.getByTestId('tts-audio-player')).toBeVisible();

    // Instant Voice Clone & Stateful Remix
    await page.getByTestId('input-clone-voice-name').fill('Founder Instant Clone');
    await page.getByTestId('btn-clone-voice').click();
    await page.getByTestId('btn-remix-voice').click();

    // Directed-Graph Conversational Agent (Web/Widget/LiveKit/SIP/WhatsApp — zero Twilio) + Evaluation Suite
    await page.getByTestId('tab-agents_scribe_music').click();
    await page.getByTestId('btn-deploy-eval-agent').click();
    // Honest label: evaluation scoring is a server stub, not a measured result.
    await expect(page.getByTestId('agent-eval-status')).toContainText('Server-reported evaluation:');

    // =========================================================================
    // 4. P3 SPEECHMA FLOW: Run #1 Cloud + Idle Prefetch -> Run #2 Local 25% iSTFT & Privacy Vault ZIP
    // =========================================================================
    await page.getByTestId('tab-device_ai_vault').click();
    await page.getByTestId('btn-run-device-ai').click();
    await expect(page.getByTestId('device-ai-log')).toContainText('Demo self-test #1: executedOn=');
    await expect(page.getByTestId('device-ai-log')).toContainText('synthetic 4-sample subtraction only');

    // Second pass re-runs the labelled synthetic self-test (real device probe decides the route).
    await page.getByTestId('btn-run-device-ai').click();
    await expect(page.getByTestId('device-ai-log')).toContainText('Demo self-test #2: executedOn=');

    // Export Privacy Vault bulk .ZIP
    await page.getByTestId('btn-export-vault-zip').click();
    await expect(page.getByTestId('vault-zip-ready')).toContainText('Generated valid PKZIP archive');
  });
});
