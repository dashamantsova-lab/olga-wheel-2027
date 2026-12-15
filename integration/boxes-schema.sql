-- Additive migration in existing PURCHASE_DB, no changes to purchase tables.
CREATE TABLE IF NOT EXISTS box_orders (
 telegram_id TEXT PRIMARY KEY,
 choice INTEGER CHECK(choice IN(1,2,3)),
 delivery_state TEXT NOT NULL DEFAULT 'ready' CHECK(delivery_state IN('ready','sending','retry','uncertain','delivered')),
 attempt_id TEXT, chosen_at INTEGER, attempted_at INTEGER, delivered_at INTEGER,
 telegram_message_id INTEGER, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS box_delivery_events (
 telegram_id TEXT PRIMARY KEY, variant INTEGER NOT NULL CHECK(variant IN(1,2,3)),
 telegram_message_id INTEGER NOT NULL, delivered_at INTEGER NOT NULL
);

-- Additive migration in existing PURCHASE_DB. No R2 or PDF storage is needed.
CREATE TABLE IF NOT EXISTS box_dispatch_requests (
 telegram_id TEXT PRIMARY KEY,
 status TEXT NOT NULL CHECK(status IN('sending','accepted','retry','uncertain')),
 attempt_id TEXT NOT NULL,
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL
);
