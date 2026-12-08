-- Migration 002 — scope render-job idempotency keys per user.
--
-- SECURITY (feat/security-audit): `001_initial_mariadb118.sql` declared a
-- global `UNIQUE(idempotency_key)` on `render_jobs`. That let one user replay
-- another user's Idempotency-Key and receive their job, and made a second
-- user's legitimate reuse of the same key fail with a 500. Idempotency must
-- be unique per (user, key) only.
--
-- For fresh installs, 001 already carries the composite key — this file is
-- only for databases provisioned from 001 before this fix. There is no
-- automatic migration runner yet (see `services/control-api/package.json`:
-- the referenced `src/scripts/migrate.js` does not exist); apply manually:
--   mysql -u <user> -p <db> < 002_user_scoped_idempotency.sql
--
-- NOTE: if two users already share one idempotency_key value, the second
-- statement fails. Resolve duplicates first (re-key the later row), then
-- re-run.

ALTER TABLE render_jobs DROP INDEX idempotency_key;
ALTER TABLE render_jobs ADD UNIQUE KEY uq_user_idempotency (user_id, idempotency_key);
