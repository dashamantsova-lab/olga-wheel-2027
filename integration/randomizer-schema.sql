-- Additive migration in existing PURCHASE_DB. No R2 or PDF storage is needed.
CREATE TABLE IF NOT EXISTS box_dispatch_requests (
 telegram_id TEXT PRIMARY KEY,
 status TEXT NOT NULL CHECK(status IN('sending','accepted','retry','uncertain')),
 attempt_id TEXT NOT NULL,
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL
);
