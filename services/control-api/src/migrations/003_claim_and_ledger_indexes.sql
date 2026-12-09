-- 003_claim_and_ledger_indexes.sql
-- MariaDB counterpart of the SQLite index parity added to
-- services/control-api/src/config/schema.js (overnight DSA work).
--
-- idx_jobs_claim_queued is the covering index for the SPLIT lease-claim
-- probe (`status='queued' ORDER BY priority, created_at, id`): the old
-- single OR claim (`status='queued' OR (status='leased' AND
-- lease_expires_at < ?) ORDER BY priority, id`) could not use
-- idx_jobs_lease for its ORDER BY, so the optimiser filesorted a full
-- scan (17 ms @100k queued jobs on SQLite; unverified on MariaDB — see
-- docs/notes in services/control-api/src/models/RenderJobQueue.js).
-- The expired-lease probe reuses the existing idx_jobs_lease
-- (status, lease_expires_at, priority, id).
--
-- NOTE: there is still no automatic migration runner for 002/003
-- (see code-review P0-09); apply manually until the runner lands:
--   mysql -u <user> -p <db> < 003_claim_and_ledger_indexes.sql
-- and verify with EXPLAIN (see RenderJobQueue.js header / MARIA_CLAIM_*_SQL).
CREATE INDEX IF NOT EXISTS idx_jobs_claim_queued
  ON render_jobs (status, priority, created_at, id);
-- Covering index for the GROUP BY ledger aggregate (UsageLedger):
-- (user_id, entry_type, units) makes it an index-only scan with no temp
-- B-tree (43 ms -> ~13 ms at 100k rows on SQLite; still O(rows) — true
-- O(1) needs a maintained balance row, see UsageLedger.js).
CREATE INDEX IF NOT EXISTS idx_ledger_cover
  ON ai_usage_ledger (user_id, entry_type, units);
