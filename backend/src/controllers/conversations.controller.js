const db = require('../db');
const { badRequest, forbidden, notFound } = require('../utils/httpError');
const { publicUser } = require('../utils/users');
const { withTransaction } = require('../db');

async function requireMembership(conversationId, userId) {
  const result = await db.query(
    'SELECT 1 FROM conversation_members WHERE conversation_id = $1 AND user_id = $2',
    [conversationId, userId]
  );
  if (!result.rows[0]) throw notFound('That chat was not found.');
}

async function shapeConversation(row, userId) {
  const membersResult = await db.query(
    `SELECT u.id, u.login, u.full_name, u.role, u.status, u.last_seen_at, u.created_at,
            u.read_receipts_enabled, u.show_online_status
       FROM conversation_members cm JOIN users u ON u.id = cm.user_id
      WHERE cm.conversation_id = $1 ORDER BY u.full_name ASC`,
    [row.id]
  );
  const members = membersResult.rows.map((r) => publicUser(r, userId));
  const unreadResult = await db.query(
    `SELECT COUNT(*)::int AS n FROM messages m
      WHERE m.conversation_id = $1 AND m.sender_id <> $2
        AND NOT EXISTS (SELECT 1 FROM message_reads r WHERE r.message_id = m.id AND r.user_id = $2)`,
    [row.id, userId]
  );
  const lastResult = await db.query(
    `SELECT id, sender_id, sender_name, body, photo_url, kind, created_at
       FROM messages WHERE conversation_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1`,
    [row.id]
  );
  const last = lastResult.rows[0] || null;
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    createdBy: row.created_by,
    archived: row.archived === true,
    members,
    unreadCount: unreadResult.rows[0].n,
    lastMessage: last
      ? {
          id: last.id,
          senderId: last.sender_id,
          senderName: last.sender_name,
          body: last.body,
          photoUrl: last.photo_url,
          kind: last.kind,
          createdAt: last.created_at,
        }
      : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// GET /api/conversations?tab=all|groups|private&search=
async function listConversations(req, res) {
  const tab = req.query.tab === 'groups' ? 'group' : req.query.tab === 'private' ? 'private' : 'all';
  const search = String(req.query.search || '').trim().toLowerCase();
  const result = await db.query(
    `SELECT c.* FROM conversations c
      JOIN conversation_members cm ON cm.conversation_id = c.id AND cm.user_id = $1
      ORDER BY c.updated_at DESC, c.id DESC`,
    [req.user.id]
  );
  let list = [];
  for (const row of result.rows) list.push(await shapeConversation(row, req.user.id));
  // Archived groups do not appear in the chat list at all. A private chat
  // with a contact blocked for this supervised child is hidden from the
  // child's list. (family_blocks may not exist before migration 005.)
  list = list.filter((c) => !c.archived);
  let blockedIds = new Set();
  try {
    const blocked = await db.query(
      'SELECT blocked_user_id FROM family_blocks WHERE supervised_id = $1',
      [req.user.id]
    );
    blockedIds = new Set(blocked.rows.map((r) => r.blocked_user_id));
  } catch {
    blockedIds = new Set();
  }
  if (blockedIds.size) {
    list = list.filter((c) => {
      if (c.kind !== 'private') return true;
      const other = c.members.find((m) => m.id !== req.user.id);
      return !other || !blockedIds.has(other.id);
    });
  }
  if (tab !== 'all') list = list.filter((c) => c.kind === tab);
  if (search) {
    list = list.filter((c) => {
      const names = [c.name || '', ...c.members.map((m) => m.fullName)].join(' ').toLowerCase();
      const preview = (c.lastMessage && (c.lastMessage.body || '')) || '';
      return names.includes(search) || preview.toLowerCase().includes(search);
    });
  }
  res.json({ conversations: list });
}

// GET /api/conversations/:id
async function getConversation(req, res) {
  const id = Number(req.params.id);
  await requireMembership(id, req.user.id);
  const result = await db.query('SELECT * FROM conversations WHERE id = $1', [id]);
  if (!result.rows[0]) throw notFound('That chat was not found.');
  const shaped = await shapeConversation(result.rows[0], req.user.id);
  if (shaped.kind === 'private') {
    const other = shaped.members.find((m) => m.id !== req.user.id);
    if (other && (await isBlockedPair(req.user.id, other.id))) {
      throw notFound('That chat was not found.');
    }
  }
  res.json({ conversation: shaped });
}

// True when a family block exists between two users (either direction).
// Kept here (not imported from the family controller) to avoid a
// require cycle. family_blocks may not exist before migration 005.
async function isBlockedPair(a, b) {
  try {
    const result = await db.query(
      `SELECT 1 FROM family_blocks
        WHERE (supervised_id = $1 AND blocked_user_id = $2)
           OR (supervised_id = $2 AND blocked_user_id = $1) LIMIT 1`,
      [a, b]
    );
    return Boolean(result.rows[0]);
  } catch {
    return false;
  }
}

// POST /api/conversations — group chat. { name, memberIds }
async function createGroup(req, res) {
  const name = String(req.body.name || '').trim();
  const memberIds = Array.isArray(req.body.memberIds) ? req.body.memberIds.map(Number) : [];
  if (!name) throw badRequest('Give the group a name.');
  // Duplicate group names are refused (case-insensitive, whitespace-insensitive)
  // among ACTIVE groups. Archived groups do not reserve their name, and no
  // database unique index is used: existing duplicates stay as they are and
  // can be archived from Group management.
  const clash = await db.query(
    `SELECT 1 FROM conversations
      WHERE kind = 'group' AND archived = false AND lower(btrim(name)) = lower($1) LIMIT 1`,
    [name]
  );
  if (clash.rows[0]) throw badRequest('A group with that name already exists.');
  const unique = [...new Set(memberIds.filter((n) => Number.isInteger(n) && n !== req.user.id))];
  if (unique.length === 0) throw badRequest('Add at least one member to the group.');
  const found = await db.query(
    'SELECT id FROM users WHERE id = ANY($1::int[]) AND status = $2',
    [unique, 'active']
  );
  if (found.rows.length !== unique.length) {
    throw badRequest('One of the members you chose is not available.');
  }
  const created = await withTransaction(async (client) => {
    const conv = await client.query(
      'INSERT INTO conversations (kind, name, created_by) VALUES ($1, $2, $3) RETURNING *',
      ['group', name, req.user.id]
    );
    const all = [req.user.id, ...unique];
    for (const userId of all) {
      await client.query(
        'INSERT INTO conversation_members (conversation_id, user_id) VALUES ($1, $2)',
        [conv.rows[0].id, userId]
      );
    }
    return conv.rows[0];
  });
  res.status(201).json({ conversation: await shapeConversation(created, req.user.id) });
}

// POST /api/conversations/private — { memberId }. Reuses the existing private chat if there is one.
async function createPrivate(req, res) {
  const memberId = Number(req.body.memberId);
  if (!Number.isInteger(memberId) || memberId === req.user.id) {
    throw badRequest('Choose another member to chat with.');
  }
  const found = await db.query(
    "SELECT id FROM users WHERE id = $1 AND status = 'active'",
    [memberId]
  );
  if (!found.rows[0]) throw badRequest('That member is not available.');
  if (await isBlockedPair(req.user.id, memberId)) {
    throw badRequest('You can no longer message this person.');
  }
  const existing = await db.query(
    `SELECT c.* FROM conversations c
      WHERE c.kind = 'private'
        AND EXISTS (SELECT 1 FROM conversation_members WHERE conversation_id = c.id AND user_id = $1)
        AND EXISTS (SELECT 1 FROM conversation_members WHERE conversation_id = c.id AND user_id = $2)
        AND (SELECT COUNT(*) FROM conversation_members WHERE conversation_id = c.id) = 2`,
    [req.user.id, memberId]
  );
  if (existing.rows[0]) {
    return res.json({ conversation: await shapeConversation(existing.rows[0], req.user.id) });
  }
  const created = await withTransaction(async (client) => {
    const conv = await client.query(
      'INSERT INTO conversations (kind, name, created_by) VALUES ($1, NULL, $2) RETURNING *',
      ['private', req.user.id]
    );
    for (const userId of [req.user.id, memberId]) {
      await client.query(
        'INSERT INTO conversation_members (conversation_id, user_id) VALUES ($1, $2)',
        [conv.rows[0].id, userId]
      );
    }
    return conv.rows[0];
  });
  res.status(201).json({ conversation: await shapeConversation(created, req.user.id) });
}

// POST /api/conversations/:id/members — group only, add members.
async function addMembers(req, res) {
  const id = Number(req.params.id);
  await requireMembership(id, req.user.id);
  const conv = await db.query('SELECT * FROM conversations WHERE id = $1', [id]);
  if (!conv.rows[0] || conv.rows[0].kind !== 'group') {
    throw badRequest('Members can only be added to a group chat.');
  }
  if (conv.rows[0].archived) {
    throw badRequest('This group is archived. Ask an admin to restore it before adding members.');
  }
  const memberIds = Array.isArray(req.body.memberIds) ? req.body.memberIds.map(Number) : [];
  const unique = [...new Set(memberIds.filter((n) => Number.isInteger(n) && n !== req.user.id))];
  if (unique.length === 0) throw badRequest('Choose at least one member to add.');
  const found = await db.query(
    'SELECT id FROM users WHERE id = ANY($1::int[]) AND status = $2',
    [unique, 'active']
  );
  if (found.rows.length !== unique.length) {
    throw badRequest('One of the members you chose is not available.');
  }
  for (const userId of unique) {
    await db.query(
      `INSERT INTO conversation_members (conversation_id, user_id) VALUES ($1, $2)
       ON CONFLICT DO NOTHING`,
      [id, userId]
    );
  }
  res.json({ conversation: await shapeConversation(conv.rows[0], req.user.id) });
}

// POST /api/conversations/:id/leave — group only. Any member can leave.
// The group stays for the remaining members; when the last member leaves,
// the group itself is deleted, messages included.
async function leaveGroup(req, res) {
  const id = Number(req.params.id);
  await requireMembership(id, req.user.id);
  const conv = await db.query('SELECT * FROM conversations WHERE id = $1', [id]);
  if (!conv.rows[0] || conv.rows[0].kind !== 'group') {
    throw badRequest('You can only leave a group chat.');
  }
  const deleted = await withTransaction(async (client) => {
    await client.query(
      'DELETE FROM conversation_members WHERE conversation_id = $1 AND user_id = $2',
      [id, req.user.id]
    );
    const remaining = await client.query(
      'SELECT COUNT(*)::int AS n FROM conversation_members WHERE conversation_id = $1',
      [id]
    );
    if (remaining.rows[0].n === 0) {
      await client.query('DELETE FROM conversations WHERE id = $1', [id]);
      return true;
    }
    return false;
  });
  res.json({ left: true, deleted });
}

// DELETE /api/conversations/:id and DELETE /api/admin/groups/:id — group
// only. The person who created the group, or an admin/superuser, can
// delete the whole group for everyone. Deleting the conversation row
// cascades to memberships, messages, reactions, reads, group calls and
// reports (migrations 001–004); 1-to-1 call records keep a null
// conversation (migration 002). Uploaded photo files are not removed
// from disk, the same as deleting a single message.
async function deleteGroup(req, res) {
  const id = Number(req.params.id);
  const conv = await db.query('SELECT * FROM conversations WHERE id = $1', [id]);
  if (!conv.rows[0]) throw notFound('That group was not found.');
  if (conv.rows[0].kind !== 'group') {
    throw badRequest('Only a group chat can be deleted.');
  }
  const isAdmin = req.user.role === 'admin' || req.user.role === 'superuser';
  if (!isAdmin && conv.rows[0].created_by !== req.user.id) {
    throw forbidden('Only the person who created the group, or an admin, can delete it.');
  }
  await db.query('DELETE FROM conversations WHERE id = $1', [id]);
  res.json({ removed: true });
}

// GET /api/conversations/:id/photos — real shared photos only.
async function listPhotos(req, res) {
  const id = Number(req.params.id);
  await requireMembership(id, req.user.id);
  const result = await db.query(
    `SELECT id, sender_id, sender_name, body, photo_url, kind, created_at
       FROM messages WHERE conversation_id = $1 AND photo_url IS NOT NULL
      ORDER BY created_at DESC, id DESC`,
    [id]
  );
  res.json({
    photos: result.rows.map((m) => ({
      id: m.id,
      senderId: m.sender_id,
      senderName: m.sender_name,
      body: m.body,
      photoUrl: m.photo_url,
      kind: m.kind,
      createdAt: m.created_at,
    })),
  });
}

module.exports = {
  listConversations,
  getConversation,
  createGroup,
  createPrivate,
  addMembers,
  leaveGroup,
  deleteGroup,
  listPhotos,
  requireMembership,
  shapeConversation,
};
