-- Re-Stone Chat migration 004: per-user settings preferences + moderation reports.
-- Settings: read receipts and online status are server-side per-user settings,
-- both default true (and backfilled true for existing users).
-- Reports: a member reports a message in a conversation they belong to; an
-- admin reviews and dismisses, suspends the reported user, or removes the
-- message. No reports are seeded here.

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS read_receipts_enabled BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS show_online_status BOOLEAN NOT NULL DEFAULT true;

CREATE TABLE IF NOT EXISTS reports (
  id               SERIAL PRIMARY KEY,
  message_id       INTEGER REFERENCES messages (id) ON DELETE SET NULL,
  conversation_id  INTEGER NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
  reporter_id      INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  reported_user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  reason           TEXT NOT NULL CHECK (reason IN ('Spam links', 'Off-topic / spam', 'Impersonation', 'Other')),
  note             TEXT,
  status           TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  resolution       TEXT CHECK (resolution IN ('dismissed', 'suspended', 'message_removed')),
  resolved_by      INTEGER REFERENCES users (id) ON DELETE SET NULL,
  resolved_at      TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS reports_status_idx ON reports (status, created_at DESC);
CREATE INDEX IF NOT EXISTS reports_conversation_idx ON reports (conversation_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS reports_open_unique_idx
  ON reports (reporter_id, message_id) WHERE status = 'open' AND message_id IS NOT NULL;
