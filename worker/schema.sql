CREATE TABLE IF NOT EXISTS purchase_requests (request_key TEXT PRIMARY KEY, subscriber_key TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('pending','sent','unknown')), created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS purchase_subscriber ON purchase_requests(subscriber_key, created_at);

CREATE TABLE IF NOT EXISTS purchase_diagnostics (
  request_key TEXT PRIMARY KEY,
  http_status INTEGER,
  response_kind TEXT NOT NULL,
  api_status INTEGER,
  created_at INTEGER NOT NULL
);

