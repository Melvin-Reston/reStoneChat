-- Re-Stone Chat migration 002: 1-to-1 calls (signalling + history).
-- Calls are peer-to-peer WebRTC; the backend only stores the call record
-- and the signalling messages exchanged by polling. No group calls yet.

CREATE TABLE IF NOT EXISTS calls (
  id              SERIAL PRIMARY KEY,
  conversation_id INTEGER REFERENCES conversations (id) ON DELETE SET NULL,
  caller_id       INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  callee_id       INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind            TEXT NOT NULL CHECK (kind IN ('voice', 'video')),
  status          TEXT NOT NULL DEFAULT 'ringing'
                  CHECK (status IN ('ringing', 'accepted', 'declined', 'ended', 'missed')),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at        TIMESTAMPTZ,
  CHECK (caller_id <> callee_id)
);
CREATE INDEX IF NOT EXISTS calls_participant_idx ON calls (caller_id, created_at DESC);
CREATE INDEX IF NOT EXISTS calls_callee_idx ON calls (callee_id, created_at DESC);
CREATE INDEX IF NOT EXISTS calls_ringing_idx ON calls (callee_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS call_signals (
  id         SERIAL PRIMARY KEY,
  call_id    INTEGER NOT NULL REFERENCES calls (id) ON DELETE CASCADE,
  sender_id  INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('offer', 'answer', 'ice-candidate', 'hangup')),
  payload    JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS call_signals_call_idx ON call_signals (call_id, id);
