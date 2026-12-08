-- Migration 006: messages can quote (reply to) an earlier message in the
-- same conversation. Deliberately NO foreign key on reply_to_id: when the
-- original is deleted the reference stays, so the reply can render
-- "Message unavailable" instead of silently losing its quote (ON DELETE
-- SET NULL would wipe the reference). Referential integrity is enforced
-- by the send-message validation (the quoted message must exist and
-- belong to the same conversation).
ALTER TABLE messages ADD COLUMN IF NOT EXISTS reply_to_id INTEGER;
CREATE INDEX IF NOT EXISTS messages_reply_to_idx ON messages (reply_to_id);
