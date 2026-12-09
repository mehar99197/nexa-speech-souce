-- Migration 002 — scope render-job idempotency keys per user.
--
-- SECURITY (feat/security-audit): `001_initial_mariadb118.sql` declared a
-- global `UNIQUE(idempotency_key)` on `render_jobs`. That let one user replay
-- another user's Idempotency-Key and receive their job, and made a second
-- user's legitimate reuse of the same key fail with a 500. Idempotency must
-- be unique per (user, key) only.
--
-- For fresh installs, 001 already carries the composite key — this file is
-- only for databases provisioned from 001 before this fix. It is applied by
-- the ordered migration runner (`src/config/migrations.js`, invoked by
-- `src/scripts/migrate.js`); the runner tolerates the "can't drop" error
-- when the old global index is already gone:
--   DB_DRIVER=mysql node src/scripts/migrate.js
--
-- NOTE: if two users already share one idempotency_key value, the second
-- statement fails. Resolve duplicates first (re-key the later row), then
-- re-run.

ALTER TABLE render_jobs DROP INDEX idempotency_key;
ALTER TABLE render_jobs ADD UNIQUE KEY uq_user_idempotency (user_id, idempotency_key);
