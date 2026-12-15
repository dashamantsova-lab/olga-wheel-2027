-- Run against BOXES_DB Cloudflare D1 before using /boxes/* routes.
CREATE TABLE IF NOT EXISTS box_orders (
  telegram_id INTEGER PRIMARY KEY,
  choice INTEGER CHECK (choice IN (1,2,3)),
  delivered INTEGER NOT NULL DEFAULT 0 CHECK (delivered IN (0,1)),
  chosen_at TEXT,
  delivered_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
