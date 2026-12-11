-- Re-Stone Chat migration 007: Web Push notifications.
-- Message alerts become a server-side per-user setting (they were
-- device-local only, so the server could not respect them when sending
-- a push). Default true, matching the old device default.
-- push_subscriptions holds one row per browser/device subscription;
-- the endpoint is unique, so the same device signing in as someone else
-- transfers the row to the new user instead of notifying the old one.
-- push_vapid_keys holds the single auto-generated VAPID key pair used
-- when VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY are not set in the
-- environment, so no manual key setup is needed. The private key is
-- server-only: it is never sent to the frontend and never logged.

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS message_alerts_enabled BOOLEAN NOT NULL DEFAULT true;

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id         SERIAL PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  endpoint   TEXT NOT NULL UNIQUE,
  p256dh     TEXT NOT NULL,
  auth       TEXT NOT NULL,
  user_agent TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS push_subscriptions_user_idx
  ON push_subscriptions (user_id);

CREATE TABLE IF NOT EXISTS push_vapid_keys (
  id          INTEGER PRIMARY KEY CHECK (id = 1),
  public_key  TEXT NOT NULL,
  private_key TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
