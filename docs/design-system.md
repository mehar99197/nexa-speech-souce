# NexaSpeech Design System

> Owner: UI/UX Expert (`feat/uiux-design-system`). One product, three apps:
> `apps/studio`, `apps/public-web`, `apps/admin-dashboard`.

## 1. Tokens — the single source of truth

`src/styles/design-tokens.css` is **identical in all three apps**. It owns:

| Area | Tokens |
|---|---|
| Surfaces | `--nx-bg` (page), `--nx-panel` (cards), `--nx-panel-2` (chips, subtle buttons, code blocks), `--nx-bg-deep` (inputs), `--nx-hover`, `--nx-border`, `--nx-border-strong` |
| Text | `--nx-text`, `--nx-text-2`, `--nx-muted` |
| Brand | `--nx-accent` `#0284c7` (same in both themes), `--nx-accent-hover`, `--nx-accent-text`, `--nx-accent-soft`, `--nx-accent-border`, `--nx-accent-on` |
| Status | `--nx-success-*`, `--nx-danger-*`, `--nx-warn-*`, `--nx-violet-*` — each with `text`, `soft` (background tint) and `border` variants |
| Focus | `--nx-focus` — 2px `:focus-visible` ring, ≥ 3:1 against adjacent colours |
| Shape/motion | `--nx-radius-sm/md/lg/xl`, `--nx-shadow`, `--nx-stage-bg` (video-stage gradient), reduced-motion rules |

### Theming (per `.claude/CLAUDE.md` §3)

- Every HTML shell already carries `<meta name="color-scheme" content="light dark">`.
- `:root` defaults to the **light** theme; `@media (prefers-color-scheme: dark)`
  applies the dark theme when no explicit choice is stored; `data-theme="light" |
  "dark"` on `<html>` (set by `useTheme()`, persisted in
  `localStorage["nexaspeech-theme"]`, default `system`) overrides it.
- `color-scheme` follows the effective theme, so native controls (scrollbars,
  form controls, date pickers) adapt too.
- **Never use raw palette swatches for text.** `sky-300` on white is 1.9:1.
  Use the `*-text` tokens: light-mode text variants are darkened so body text
  is ≥ 7:1 and muted text ≥ 4.5:1 (WCAG 2.2 AA). Button fills (`sky-600`,
  `emerald-600`, `violet-600`, `amber-600`, `rose-600`) keep white labels in
  both themes (≥ 4.5:1).

### Using tokens in JSX

Tailwind v4 arbitrary values: `bg-[var(--nx-panel)]`, `text-[var(--nx-muted)]`,
`border-[var(--nx-border-strong)]`. Shared component classes from the token
file: `.nx-app`, `.nx-header`, `.nx-nav`, `.nx-panel`, `.nx-panel-inset`,
`.nx-field`, `.nx-field-label`, `.nx-btn` (+ `-primary/-success/-danger/-warn/
-violet/-ghost/-subtle`), `.nx-tab` (active via `aria-selected="true"` or
`aria-current="page"`), `.nx-badge*`, `.nx-alert*`, `.nx-empty`,
`.nx-spinner`, `.nx-skeleton`, `.nx-progress`, `.nx-skip-link`,
`.nx-visually-hidden`, `.nx-stage`, `.nx-sticky-preview`.

## 2. Shared components (copied per app — see §6)

- `src/lib/theme.ts` — `useTheme()`, `readStoredTheme()`, `applyTheme()`,
  `themeLabel()`. Cycle: System → Light → Dark.
- `src/components/ThemeToggle.tsx` — header toggle, text-labelled
  (never icon-only), `aria-label` announces current + next theme.
- `src/components/StateViews.tsx` — `EmptyState`, `LoadingState`,
  `SkeletonList`, `ErrorAlert`, `SuccessAlert`, `ProgressBar`
  (`role="progressbar"` + `aria-valuenow/min/max`).

## 3. Accessibility contract

- **Skip link** first in tab order on every app (`#main`, `.nx-skip-link`,
  visible on focus only).
- **Keyboard**: all interactive elements are native buttons/inputs/selects;
  sliders are native `<input type="range">` with visible track/thumb in both
  themes and `aria-valuetext` where the value needs words (voice-model params).
- **Focus**: global `:focus-visible` 2px ring (`--nx-focus`, offset 2px).
- **Labels**: every input has a visible `<label>` or `aria-label`;
  `autoComplete` set on auth fields; errors use `role="alert"`, status
  updates use `role="status"`, run logs use `role="log" aria-live="polite"`.
- **Tabs/nav**: Studio module nav is `role="tablist"` / `role="tab"` with
  `aria-selected` + `aria-controls="main"`; public-web and admin navs use
  `aria-current="page"`.
- **Motion**: spinners, skeleton shimmer and progress transitions are
  disabled under `prefers-reduced-motion: reduce`.
- **Contrast**: see §1. Muted text is `#475569` on white in light mode
  (7:1), `#94a3b8` on dark.

## 4. Layouts & responsive behaviour

- Studio editor: 12-col grid on `lg`, single column stacked on mobile;
  the preview/render column is `lg:sticky` (`nx-sticky-preview`) so the
  4K stage stays visible while scrolling long scripts. Header and module
  nav wrap (`flex-wrap`) instead of overflowing.
- Admin/public-web: card grids collapse `md:grid-cols-2` / `sm:grid-cols-3`
  → single column; forms are `max-w-md/lg` centred.
- No horizontal scroll at 360px: all panels use `min-w-0`-safe grids and
  `break-all` on long tokens/keys/hashes.

## 5. UX flows

- **Onboarding (public-web)**: 3 steps — Welcome → Pick your first creation
  (links into Studio) → Done. **Skip in 1 click is on every step** and
  calls the same `POST /api/auth/onboarding/skip`; step indicator uses
  `aria-current="step"`. `data-testid="onboarding-card"` /
  `btn-skip-onboarding` preserved for e2e.
- **Studio editor**: autosave status is `role="status"`; render jobs show a
  determinate `ProgressBar`; render errors are `role="alert"`;
  consent-gated avatars show an empty-state hint when no custom avatars
  exist yet.
- **Voice Lab**: model switch re-labels every slider (`htmlFor`/`id` +
  `aria-valuetext`); synthesis failure clears the stale player and shows a
  danger `role="alert"` instead of reusing the success colour; cloned
  voices list has an empty state.
- **/activate**: pairing-code input has a visible label, `aria-describedby`
  expiry help and `aria-invalid` on failure; success and failure messages
  are visually and semantically distinct (`role="status"` vs `role="alert"`).
- **Playground**: TTS button disables with `aria-busy` + spinner while
  synthesizing; failures show an alert and never leave a stale player.
- **Admin**: overview shows skeleton + loading state while fetching; every
  queue (consents, jobs, releases, users, audit, providers, ledger,
  security) has an `EmptyState` explaining what belongs there; the
  `/root`-denied message is `role="alert"`.

## 6. Known duplication — to be extracted (Frontend Dev Expert)

`design-tokens.css`, `lib/theme.ts`, `components/ThemeToggle.tsx` and
`components/StateViews.tsx` are byte-identical copies in the three apps
because `packages/` is owned by other experts and cross-app CSS imports
are blocked by Vite's default `fs.allow`. The intended end state is a
shared theme package (e.g. `packages/design-tokens`) imported by all
three apps; **until then, change all three copies together** and keep them
identical (`diff` them before committing).

## 7. Verification

- `tsc --noEmit` (per app, after building `shared-contract` +
  `hyperframes-engine`): public-web clean, admin-dashboard clean, studio
  clean except one pre-existing error in `deviceAiRuntime.ts:110`
  (Uint8Array → BodyInit, untouched file, not a UI concern).
- `pnpm --filter @nexaspeech/studio test`: 3/3 pass.
- `vite build` for all three apps: pass; built CSS contains both light and
  dark token values.
- e2e testids preserved: see `e2e/nexaspeech.spec.ts` (onboarding, activate,
  playground, studio tabs, admin login). No testid was renamed or removed.
