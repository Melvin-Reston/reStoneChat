const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const db = require('../db');
const { config } = require('../config');
const { badRequest, notFound, forbidden } = require('../utils/httpError');
const { requireMembership } = require('./conversations.controller');
const { getAppSettings } = require('../utils/settings');

const PHOTO_TYPES = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

async function savePhoto(photoDataUrl) {
  const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/.exec(
    String(photoDataUrl || '')
  );
  if (!match || !PHOTO_TYPES[match[1]]) {
    throw badRequest('That photo could not be read. Use a PNG, JPG, WebP or GIF photo.');
  }
  const buffer = Buffer.from(match[2], 'base64');
  const settings = await getAppSettings();
  const maxBytes = (settings.maxUploadMb || 25) * 1024 * 1024;
  if (buffer.length === 0 || buffer.length > maxBytes) {
    throw badRequest(`Photos must be ${settings.maxUploadMb || 25} MB or smaller.`);
  }
  await fs.promises.mkdir(config.uploadsDir, { recursive: true });
  const name = `${crypto.randomUUID()}.${PHOTO_TYPES[match[1]]}`;
  await fs.promises.writeFile(path.join(config.uploadsDir, name), buffer);
  return `/api/uploads/${name}`;
}

function shapeMessage(row, reactions, seenBy) {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    senderId: row.sender_id,
    senderName: row.sender_name,
    body: row.body,
    photoUrl: row.photo_url,
    kind: row.kind,
    reactions,
    seenBy,
    createdAt: row.created_at,
  };
}

async function loadMessages(conversationId) {
  const result = await db.query(
    `SELECT * FROM messages WHERE conversation_id = $1
      ORDER BY created_at ASC, id ASC LIMIT 200`,
    [conversationId]
  );
  const ids = result.rows.map((r) => r.id);
  let reactionsById = {};
  let seenById = {};
  if (ids.length) {
    const reactions = await db.query(
      `SELECT message_id, emoji, user_id FROM message_reactions WHERE message_id = ANY($1::int[])`,
      [ids]
    );
    for (const r of reactions.rows) {
      reactionsById[r.message_id] = reactionsById[r.message_id] || [];
      reactionsById[r.message_id].push(r);
    }
    // Seen ticks only count readers who have read receipts on. Readers with
    // read receipts off are still recorded (their own unread counts clear),
    // but they are excluded here so senders see no ticks from them.
    const reads = await db.query(
      `SELECT mr.message_id, mr.user_id FROM message_reads mr
        JOIN users u ON u.id = mr.user_id
       WHERE mr.message_id = ANY($1::int[]) AND COALESCE(u.read_receipts_enabled, true)`,
      [ids]
    );
    for (const r of reads.rows) {
      seenById[r.message_id] = seenById[r.message_id] || [];
      seenById[r.message_id].push(r.user_id);
    }
  }
  return result.rows.map((row) => {
    const grouped = {};
    for (const r of reactionsById[row.id] || []) {
      grouped[r.emoji] = grouped[r.emoji] || { emoji: r.emoji, count: 0, mine: false, userIds: [] };
      grouped[r.emoji].count += 1;
      grouped[r.emoji].userIds.push(r.user_id);
    }
    return shapeMessage(
      row,
      Object.values(grouped),
      seenById[row.id] || []
    );
  });
}

// GET /api/conversations/:id/messages
async function listMessages(req, res) {
  const id = Number(req.params.id);
  await requireMembership(id, req.user.id);
  res.json({ messages: await loadMessages(id) });
}

// POST /api/conversations/:id/messages — { body, photoDataUrl }
async function sendMessage(req, res) {
  const id = Number(req.params.id);
  await requireMembership(id, req.user.id);
  if (req.user.messaging_paused) {
    throw forbidden('Messaging is paused by your supervisor.', { code: 'MESSAGING_PAUSED' });
  }
  const conv = await db.query('SELECT kind, archived FROM conversations WHERE id = $1', [id]);
  if (conv.rows[0] && conv.rows[0].archived) {
    throw badRequest('This group is archived. Ask an admin to restore it before messaging.');
  }
  if (conv.rows[0] && conv.rows[0].kind === 'private') {
    const other = await db.query(
      'SELECT user_id FROM conversation_members WHERE conversation_id = $1 AND user_id <> $2 LIMIT 1',
      [id, req.user.id]
    );
    if (other.rows[0]) {
      const blocked = await db.query(
        `SELECT 1 FROM family_blocks
          WHERE (supervised_id = $1 AND blocked_user_id = $2)
             OR (supervised_id = $2 AND blocked_user_id = $1) LIMIT 1`,
        [req.user.id, other.rows[0].user_id]
      ).catch(() => ({ rows: [] }));
      if (blocked.rows[0]) throw forbidden('You can no longer message this person.');
    }
  }
  const body = String(req.body.body || '').trim();
  let photoUrl = null;
  if (req.body.photoDataUrl) photoUrl = await savePhoto(req.body.photoDataUrl);
  if (!body && !photoUrl) throw badRequest('Write a message or add a photo.');
  const kind = photoUrl ? 'photo' : 'text';
  const result = await db.query(
    `INSERT INTO messages (conversation_id, sender_id, sender_name, body, photo_url, kind)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
    [id, req.user.id, req.user.full_name, body || null, photoUrl, kind]
  );
  await db.query('UPDATE conversations SET updated_at = now() WHERE id = $1', [id]);
  const [message] = await loadMessages(id).then((all) =>
    all.filter((m) => m.id === result.rows[0].id)
  );
  res.status(201).json({ message });
}

// POST /api/conversations/:id/seen — mark other members' messages as seen.
async function markSeen(req, res) {
  const id = Number(req.params.id);
  await requireMembership(id, req.user.id);
  await db.query(
    `INSERT INTO message_reads (message_id, user_id)
     SELECT m.id, $2 FROM messages m WHERE m.conversation_id = $1 AND m.sender_id <> $2
     ON CONFLICT DO NOTHING`,
    [id, req.user.id]
  );
  res.json({ seen: true });
}

// POST /api/messages/:messageId/reactions — { emoji } toggles your reaction.
async function toggleReaction(req, res) {
  const messageId = Number(req.params.messageId);
  const emoji = String(req.body.emoji || '').trim();
  if (!emoji) throw badRequest('Choose an emoji.');
  const found = await db.query('SELECT conversation_id FROM messages WHERE id = $1', [messageId]);
  if (!found.rows[0]) throw notFound('That message was not found.');
  await requireMembership(found.rows[0].conversation_id, req.user.id);
  const existing = await db.query(
    'SELECT 1 FROM message_reactions WHERE message_id = $1 AND user_id = $2 AND emoji = $3',
    [messageId, req.user.id, emoji]
  );
  if (existing.rows[0]) {
    await db.query(
      'DELETE FROM message_reactions WHERE message_id = $1 AND user_id = $2 AND emoji = $3',
      [messageId, req.user.id, emoji]
    );
  } else {
    await db.query(
      'INSERT INTO message_reactions (message_id, user_id, emoji) VALUES ($1, $2, $3)',
      [messageId, req.user.id, emoji]
    );
  }
  const all = await loadMessages(found.rows[0].conversation_id);
  res.json({ message: all.find((m) => m.id === messageId) });
}

// GET /api/uploads/:name — only members of a chat that holds the photo can open it.
async function serveUpload(req, res) {
  const name = path.basename(String(req.params.name || ''));
  if (!/^[A-Za-z0-9-]+\.(png|jpg|webp|gif)$/.test(name)) throw notFound('That photo was not found.');
  const photoUrl = `/api/uploads/${name}`;
  const found = await db.query('SELECT conversation_id FROM messages WHERE photo_url = $1', [photoUrl]);
  if (!found.rows[0]) throw notFound('That photo was not found.');
  const member = await db.query(
    'SELECT 1 FROM conversation_members WHERE conversation_id = $1 AND user_id = $2',
    [found.rows[0].conversation_id, req.user.id]
  );
  if (!member.rows[0]) throw notFound('That photo was not found.');
  const file = path.join(config.uploadsDir, name);
  if (!fs.existsSync(file)) throw notFound('That photo was not found.');
  res.sendFile(file);
}

// DELETE /api/messages/:id — admin only. Hard-deletes the message row;
// its reactions and reads cascade. Any photo file is left on disk, as today.
async function deleteMessage(req, res) {
  const id = Number(req.params.id);
  const found = await db.query('SELECT id FROM messages WHERE id = $1', [id]);
  if (!found.rows[0]) throw notFound('That message was not found.');
  await db.query('DELETE FROM messages WHERE id = $1', [id]);
  res.json({ removed: true });
}

module.exports = { listMessages, sendMessage, markSeen, toggleReaction, serveUpload, loadMessages, deleteMessage };
