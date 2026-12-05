-- Re-Stone Chat migration 005: superuser role, group archiving, system
-- settings, and family supervision (Family & Check-in).
--
-- Roles: 'superuser' joins 'admin'/'member'. On an upgrade database the
-- earliest-created admin becomes the superuser (exactly one). A fresh
-- database has no users yet, so this is a no-op there; the seed creates
-- the superuser account instead.
-- Group archiving: archived groups are hidden from chat lists and members
-- cannot send or call in them until an admin restores them. History is kept.
-- System settings: one row (id = 1) holding the superuser's app-wide
-- settings. Email verification is stored but never enforced: this app
-- collects no email addresses and sends no email.
-- Family: a supervisor links a member account as a supervised child, may
-- pause the child's messaging, and may block contacts for the child.

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users
  ADD CONSTRAINT users_role_check CHECK (role IN ('superuser', 'admin', 'member'));

UPDATE users SET role = 'superuser'
 WHERE id = (
   SELECT id FROM users WHERE role = 'admin'
    ORDER BY created_at ASC, id ASC LIMIT 1
 );

ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS archived BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS messaging_paused BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS app_settings (
  id                          SMALLINT PRIMARY KEY CHECK (id = 1),
  allow_signup                BOOLEAN NOT NULL DEFAULT true,
  require_email_verification  BOOLEAN NOT NULL DEFAULT false,
  retention_period            TEXT NOT NULL DEFAULT '1 year'
                              CHECK (retention_period IN ('30 days', '90 days', '6 months', '1 year', 'forever')),
  max_upload_mb               INTEGER NOT NULL DEFAULT 25
                              CHECK (max_upload_mb IN (2, 5, 10, 25, 50)),
  video_calls_enabled         BOOLEAN NOT NULL DEFAULT true,
  max_group_call_participants INTEGER NOT NULL DEFAULT 25
                              CHECK (max_group_call_participants IN (4, 6, 10, 15, 25)),
  updated_at                  TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO app_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS family_links (
  supervisor_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  supervised_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  family_role   TEXT NOT NULL DEFAULT 'Child (Supervised)'
                CHECK (family_role IN ('Child (Supervised)')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (supervisor_id, supervised_id),
  UNIQUE (supervised_id),
  CHECK (supervisor_id <> supervised_id)
);
CREATE INDEX IF NOT EXISTS family_links_supervisor_idx ON family_links (supervisor_id);

CREATE TABLE IF NOT EXISTS family_blocks (
  supervisor_id   INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  supervised_id   INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  blocked_user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (supervisor_id, supervised_id, blocked_user_id),
  CHECK (blocked_user_id <> supervised_id AND blocked_user_id <> supervisor_id)
);
CREATE INDEX IF NOT EXISTS family_blocks_supervised_idx ON family_blocks (supervised_id);
