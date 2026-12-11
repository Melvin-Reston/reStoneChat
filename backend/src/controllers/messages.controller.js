const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const db = require('../db');
const { config } = require('../config');
const { badRequest, notFound, forbidden, HttpError } = require('../utils/httpError');
const { requireMembership } = require('./conversations.controller');
const { getAppSettings } = require('../utils/settings');
const { deleteStoredPhoto } = require('../utils/photoDelete');
const { notifyNewMessage } = require('../utils/push');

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
  if (config.cloudinary.cloudName && config.cloudinary.uploadPreset) {
    return uploadToCloudinary(photoDataUrl);
  }
  await fs.promises.mkdir(config.uploadsDir, { recursive: true });
  const name = `${crypto.randomUUID()}.${PHOTO_TYPES[match[1]]}`;
  await fs.promises.writeFile(path.join(config.uploadsDir, name), buffer);
  return `/api/uploads/${name}`;
}

// Upload to Cloudinary with an unsigned upload preset (no API key or
// secret anywhere). Returns the Cloudinary secure URL, which the message
// stores as its photo URL. Throws a 502 when Cloudinary cannot be
// reached or refuses the upload, so the message is not saved without
// its photo.
async function uploadToCloudinary(photoDataUrl) {
  const form = new FormData();
  form.append('file', photoDataUrl);
  form.append('upload_preset', config.cloudinary.uploadPreset);
  const url = `${config.cloudinary.apiBase}/v1_1/${config.cloudinary.cloudName}/image/upload`;
  let res;
  try {
    res = await fetch(url, { method: 'POST', body: form });
  } catch {
    throw new HttpError(502, 'That photo could not be uploaded. Check the connection and try again.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.secure_url) {
    const detail = data && data.error && data.error.message ? `: ${data.error.message}` : '';
    throw new HttpError(502, `That photo could not be uploaded${detail}. Try again.`);
  }
  return data.secure_url;
}

function shapeMessage(row, reactions, seenBy, quotes) {
  const quote = row.reply_to_id ? (quotes || {})[row.reply_to_id] : null;
  return {
    id: row.id,
    conversationId: row.conversation_id,
    senderId: row.sender_id,
    senderName: row.sender_name,
    body: row.body,
    photoUrl: row.photo_url,
    kind: row.kind,
    replyToId: row.reply_to_id || null,
    // The quoted message, looked up by id. When the original is gone
    // (deleted, or older than the loaded window) the reference stays and
    // is marked unavailable instead of failing the whole list.
    replyTo: row.reply_to_id
      ? quote
        ? {
            id: quote.id,
            senderName: quote.sender_name,
            kind: quote.kind,
            body: quote.body,
            available: true,
          }
        : { id: row.reply_to_id, senderName: null, kind: null, body: null, available: false }
      : null,
    reactions,
    seenBy,
    createdAt: row.created_at,
  };
}

async function loadMessages(conversationId) {
  // Latest 200 messages, presented oldest-first. (Was ORDER BY ... ASC
  // LIMIT 200, which returned the OLDEST 200 — in a chat past 200
  // messages, newer bubbles never appeared.) id breaks created_at ties
  // so same-timestamp messages order stably in both directions.
  const result = await db.query(
    `SELECT * FROM (
       SELECT * FROM messages WHERE conversation_id = $1
        ORDER BY created_at DESC, id DESC LIMIT 200
     ) latest
      ORDER BY created_at ASC, id ASC`,
    [conversationId]
  );
  const ids = result.rows.map((r) => r.id);
  let reactionsById = {};
  let seenById = {};
  let quotes = {};
  const replyIds = [...new Set(result.rows.map((r) => r.reply_to_id).filter((id) => id))];
  if (replyIds.length) {
    const quoted = await db.query(
      `SELECT id, sender_name, kind, body FROM messages WHERE id = ANY($1::int[])`,
      [replyIds]
    );
    for (const row of quoted.rows) quotes[row.id] = row;
  }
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
      seenById[row.id] || [],
      quotes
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
  const conv = await db.query('SELECT kind, name, archived FROM conversations WHERE id = $1', [id]);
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
  // An optional reply reference: the quoted message must exist and belong
  // to this conversation. Anything else is refused plainly (400) without
  // leaking whether the message exists elsewhere.
  let replyToId = null;
  if (req.body.replyToId !== undefined && req.body.replyToId !== null) {
    replyToId = Number(req.body.replyToId);
    if (!Number.isInteger(replyToId) || replyToId <= 0) {
      throw badRequest('That message was not found.');
    }
    const original = await db.query('SELECT conversation_id FROM messages WHERE id = $1', [
      replyToId,
    ]);
    if (!original.rows[0]) throw badRequest('That message was not found.');
    if (original.rows[0].conversation_id !== id) {
      throw badRequest('That message is not in this conversation.');
    }
  }
  if (req.body.photoDataUrl) photoUrl = await savePhoto(req.body.photoDataUrl);
  if (!body && !photoUrl) throw badRequest('Write a message or add a photo.');
  const kind = photoUrl ? 'photo' : 'text';
  const result = await db.query(
    `INSERT INTO messages (conversation_id, sender_id, sender_name, body, photo_url, kind, reply_to_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
    [id, req.user.id, req.user.full_name, body || null, photoUrl, kind, replyToId]
  );
  await db.query('UPDATE conversations SET updated_at = now() WHERE id = $1', [id]);
  // Web Push to the other participants. Fire-and-forget: a push failure
  // must never fail or delay the message itself.
  void notifyNewMessage({
    conversationId: id,
    conversationKind: conv.rows[0] ? conv.rows[0].kind : null,
    conversationName: conv.rows[0] ? conv.rows[0].name : null,
    senderId: req.user.id,
    senderName: req.user.full_name,
    kind,
    body,
  });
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

// DELETE /api/messages/:id — the message author, or an admin/superuser,
// can delete a message for everyone. Hard delete: reactions and reads
// cascade, and any reply quoting it renders as unavailable. A regular
// member deleting someone else's message gets 403; a stranger to the
// conversation gets 404 without leaking. The stored photo is deleted
// too (Cloudinary destroy when the API key + secret are configured,
// local file removed from disk); a failed photo delete never fails
// the message deletion — the message is still gone.
async function deleteMessage(req, res) {
  const id = Number(req.params.id);
  const found = await db.query(
    'SELECT id, conversation_id, sender_id, photo_url FROM messages WHERE id = $1',
    [id]
  );
  if (!found.rows[0]) throw notFound('That message was not found.');
  const isPrivileged = req.user.role === 'admin' || req.user.role === 'superuser';
  if (!isPrivileged) {
    // A regular member must belong to the conversation (a stranger gets
    // 404 without leaking) and must be the message author.
    await requireMembership(found.rows[0].conversation_id, req.user.id);
    if (found.rows[0].sender_id !== req.user.id) {
      throw forbidden('You can only delete your own messages.');
    }
  }
  await db.query('DELETE FROM messages WHERE id = $1', [id]);
  // Only now, once the message is really gone, delete its stored photo.
  await deleteStoredPhoto(found.rows[0].photo_url);
  res.json({ removed: true });
}

module.exports = { listMessages, sendMessage, markSeen, toggleReaction, serveUpload, loadMessages, deleteMessage };
