-- Migration 003 — round-2 security hardening (feat/overnight-security).
--
-- 1. `device_tokens.expires_at`: `ndt_*` device tokens now expire 90 days
--    after issue (N-11). Existing rows are backfilled to created_at + 90d so
--    live devices keep working until their natural expiry instead of being
--    cut off at deploy time. Rows whose backfilled expiry is already past
--    are revoked by the application (findLiveToken treats them as expired).
-- 2. `device_codes.user_code` UNIQUE: two concurrent approves could both
--    read `pending` (P1-29). The conditional UPDATE is the arbiter, but a
--    unique user_code also prevents a collision from ever pairing two
--    devices to one code.
-- 3. `render_job_scenes.refunded_at`: per-scene refund marker backing the
--    exactly-once refund guard (N-02). The ledger-level dedupe in
--    UsageLedger.refundSceneInTx is the primary guard; this column is the
--    audit trail for it.
--
-- Apply with the migration runner (`pnpm --filter @nexaspeech/control-api migrate`)
-- or manually: `mysql nexaspeech < 003_security_round2.sql`.
-- Idempotent: every statement is guarded so re-running is safe.

ALTER TABLE device_tokens ADD COLUMN IF NOT EXISTS expires_at VARCHAR(40) NULL AFTER last_seen_at;

UPDATE device_tokens
   SET expires_at = DATE_FORMAT(DATE_ADD(STR_TO_DATE(created_at, '%Y-%m-%dT%H:%i:%s'), INTERVAL 90 DAY), '%Y-%m-%dT%H:%i:%s.000Z')
 WHERE expires_at IS NULL;

ALTER TABLE device_codes ADD UNIQUE INDEX IF NOT EXISTS uq_device_codes_user_code (user_code);

ALTER TABLE render_job_scenes ADD COLUMN IF NOT EXISTS refunded_at VARCHAR(40) NULL AFTER c2pa_manifest_json;
