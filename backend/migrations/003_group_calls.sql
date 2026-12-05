-- Re-Stone Chat migration 003: group calls (mesh WebRTC signalling + state).
-- The backend only stores the call record, participants, and the signalling
-- messages exchanged by polling. Media is peer-to-peer; there is no SFU or
-- server media in this batch. 1-to-1 calls (migration 002) are untouched.

CREATE TABLE IF NOT EXISTS group_calls (
  id              SERIAL PRIMARY KEY,
  conversation_id INTEGER NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
  starter_id      INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind            TEXT NOT NULL CHECK (kind IN ('voice', 'video')),
  status          TEXT NOT NULL DEFAULT 'ringing'
                  CHECK (status IN ('ringing', 'active', 'ended', 'missed')),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at        TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS group_calls_conversation_idx
  ON group_calls (conversation_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS group_calls_starter_idx
  ON group_calls (starter_id, created_at DESC);

CREATE TABLE IF NOT EXISTS group_call_participants (
  group_call_id INTEGER NOT NULL REFERENCES group_calls (id) ON DELETE CASCADE,
  user_id       INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  status        TEXT NOT NULL DEFAULT 'invited'
                CHECK (status IN ('invited', 'joined', 'declined', 'left')),
  joined_at     TIMESTAMPTZ,
  left_at       TIMESTAMPTZ,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (group_call_id, user_id)
);
CREATE INDEX IF NOT EXISTS group_call_participants_user_idx
  ON group_call_participants (user_id, status);

CREATE TABLE IF NOT EXISTS group_call_signals (
  id            SERIAL PRIMARY KEY,
  group_call_id INTEGER NOT NULL REFERENCES group_calls (id) ON DELETE CASCADE,
  sender_id     INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  recipient_id  INTEGER REFERENCES users (id) ON DELETE CASCADE,
  kind          TEXT NOT NULL
                CHECK (kind IN ('offer', 'answer', 'ice-candidate', 'hangup', 'join', 'leave')),
  payload       JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS group_call_signals_call_idx
  ON group_call_signals (group_call_id, id);
