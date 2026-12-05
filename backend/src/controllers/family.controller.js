// Family & Check-in: superuser-only parental supervision of a linked
// child account. The supervisor can read the child's conversations,
// pause the child's messaging, and block contacts for the child. The
// supervisor never sends, reacts, or calls as the child, and the child
// is told in their own settings that they are supervised.
// A supervisor always sees the child's real presence/last activity,
// regardless of the child's online-status preference.
const db = require('../db');
const { badRequest, notFound, forbidden, conflict } = require('../utils/httpError');
const { presence, publicUser } = require('../utils/users');
const { requireMembership } = require('./conversations.controller');
const { loadMessages } = require('./messages.controller');

const USER_COLUMNS =
  'id, login, full_name, role, status, last_seen_at, created_at, read_receipts_enabled, show_online_status, messaging_paused';

// Presence as the supervisor sees it: the real last activity, never hidden
// by the child's online-status preference.
function supervisedMember(row) {
  const member = publicUser(row, row.id);
  member.presence = presence(row.last_seen_at);
  member.lastSeenAt = row.last_seen_at;
  return member;
}

async function loadUser(id) {
  const result = await db.query(`SELECT ${USER_COLUMNS} FROM users WHERE id = $1`, [id]);
  return result.rows[0] || null;
}

async function requireLinkedChild(supervisorId, supervisedId) {
  const link = await db.query(
    'SELECT * FROM family_links WHERE supervisor_id = $1 AND supervised_id = $2',
    [supervisorId, supervisedId]
  );
  if (!link.rows[0]) throw notFound('That family member was not found.');
  return link.rows[0];
}

// A conversation is flagged for parent attention when it is a private chat
// with someone who is not family and shares no group chat with the child,
// or when it has an open moderation report.
async function flagInfo(childId, familyIds, conv) {
  let flagged = false;
  let flagKind = null;
  const report = await db.query(
    "SELECT 1 FROM reports WHERE conversation_id = $1 AND status = 'open' LIMIT 1",
    [conv.id]
  );
  if (report.rows[0]) {
    flagged = true;
    flagKind = 'report';
  }
  if (conv.kind === 'private') {
    const other = conv.members.find((m) => m.id !== childId);
    if (other && !familyIds.has(other.id)) {
      const shared = await db.query(
        `SELECT 1 FROM conversation_members cm1
          JOIN conversation_members cm2 ON cm2.conversation_id = cm1.conversation_id
          JOIN conversations c ON c.id = cm1.conversation_id AND c.kind = 'group'
         WHERE cm1.user_id = $1 AND cm2.user_id = $2 LIMIT 1`,
        [childId, other.id]
      );
      if (!shared.rows[0]) {
        flagged = true;
        flagKind = flagKind || 'unknown';
      }
    }
  }
  return { flagged, flagKind };
}

async function childConversations(childId, familyIds) {
  const result = await db.query(
    `SELECT c.* FROM conversations c
      JOIN conversation_members cm ON cm.conversation_id = c.id AND cm.user_id = $1
      ORDER BY c.updated_at DESC, c.id DESC`,
    [childId]
  );
  const out = [];
  for (const row of result.rows) {
    const membersResult = await db.query(
      `SELECT ${USER_COLUMNS} FROM conversation_members cm JOIN users u ON u.id = cm.user_id
        WHERE cm.conversation_id = $1 ORDER BY u.full_name ASC`,
      [row.id]
    );
    const members = membersResult.rows.map(supervisedMember);
    const lastResult = await db.query(
      `SELECT id, sender_id, sender_name, body, photo_url, kind, created_at
         FROM messages WHERE conversation_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1`,
      [row.id]
    );
    const last = lastResult.rows[0] || null;
    const conv = {
      id: row.id,
      kind: row.kind,
      name: row.name,
      archived: row.archived === true,
      members,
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
    };
    const flag = await flagInfo(childId, familyIds, conv);
    out.push({ ...conv, flagged: flag.flagged, flagKind: flag.flagKind });
  }
  return out;
}

// GET /api/family/members — superuser only. The supervisor themself plus
// every linked child, each with alert count, pause state, and blocks.
async function listFamilyMembers(req, res) {
  const supervisor = await loadUser(req.user.id);
  const links = await db.query(
    `SELECT fl.*, u.* FROM family_links fl JOIN users u ON u.id = fl.supervised_id
      WHERE fl.supervisor_id = $1 ORDER BY u.full_name ASC`,
    [req.user.id]
  );
  const familyIds = new Set([req.user.id, ...links.rows.map((r) => r.supervised_id)]);
  const children = [];
  for (const row of links.rows) {
    const convs = await childConversations(row.supervised_id, familyIds);
    const flaggedCount = convs.filter((c) => c.flagged).length;
    const blocks = await db.query(
      `SELECT u.id, u.login, u.full_name FROM family_blocks fb
        JOIN users u ON u.id = fb.blocked_user_id
       WHERE fb.supervisor_id = $1 AND fb.supervised_id = $2 ORDER BY u.full_name ASC`,
      [req.user.id, row.supervised_id]
    );
    children.push({
      member: supervisedMember(row),
      familyRole: row.family_role,
      alertCount: flaggedCount,
      conversationCount: convs.length,
      blocked: blocks.rows.map((b) => ({ id: b.id, login: b.login, fullName: b.full_name })),
    });
  }
  res.json({
    supervisor: supervisor ? supervisedMember(supervisor) : null,
    children,
  });
}

// GET /api/family/search?q= — superuser only. Search every account by
// name or login (including disabled ones, so the supervisor can see why
// one cannot be linked). Never the supervisor themself.
async function searchFamily(req, res) {
  const q = String(req.query.q || '').trim();
  if (q.length < 2) return res.json({ members: [] });
  const result = await db.query(
    `SELECT u.*, fl.supervised_id AS linked_id
       FROM users u LEFT JOIN family_links fl ON fl.supervised_id = u.id
      WHERE u.id <> $1 AND (u.full_name ILIKE $2 OR u.login ILIKE $2)
      ORDER BY u.full_name ASC LIMIT 20`,
    [req.user.id, `%${q}%`]
  );
  res.json({
    members: result.rows.map((r) => ({
      ...supervisedMember(r),
      linked: r.linked_id !== null,
    })),
  });
}

// POST /api/family/links — superuser only. Link a member account as a
// supervised child.
async function linkFamilyMember(req, res) {
  const supervisedId = Number(req.body.supervisedId);
  if (!Number.isInteger(supervisedId)) throw badRequest('Choose an account to link.');
  if (supervisedId === req.user.id) throw badRequest('You cannot link your own account.');
  const target = await loadUser(supervisedId);
  if (!target) throw notFound('That account was not found.');
  if (target.role === 'superuser' || target.role === 'admin') {
    throw badRequest('Only a member account can be linked as a child.');
  }
  if (target.status !== 'active') throw badRequest('That account is disabled and cannot be linked.');
  const existing = await db.query('SELECT 1 FROM family_links WHERE supervised_id = $1', [supervisedId]);
  if (existing.rows[0]) throw conflict('That account is already linked to a family.');
  await db.query(
    "INSERT INTO family_links (supervisor_id, supervised_id, family_role) VALUES ($1, $2, 'Child (Supervised)')",
    [req.user.id, supervisedId]
  );
  res.status(201).json({ linked: true });
}

// DELETE /api/family/links/:supervisedId — superuser only. Unlinking also
// clears the child's blocks and unpauses their messaging.
async function unlinkFamilyMember(req, res) {
  const supervisedId = Number(req.params.supervisedId);
  await requireLinkedChild(req.user.id, supervisedId);
  await db.query('DELETE FROM family_blocks WHERE supervisor_id = $1 AND supervised_id = $2', [
    req.user.id,
    supervisedId,
  ]);
  await db.query('UPDATE users SET messaging_paused = false WHERE id = $1', [supervisedId]);
  await db.query(
    'DELETE FROM family_links WHERE supervisor_id = $1 AND supervised_id = $2',
    [req.user.id, supervisedId]
  );
  res.json({ removed: true });
}

// GET /api/family/check-in/:supervisedId — superuser only. Read-only
// overview of the child's conversations.
async function getCheckIn(req, res) {
  const supervisedId = Number(req.params.supervisedId);
  await requireLinkedChild(req.user.id, supervisedId);
  const child = await loadUser(supervisedId);
  if (!child) throw notFound('That family member was not found.');
  const familyIds = new Set([req.user.id]);
  const siblings = await db.query('SELECT supervised_id FROM family_links WHERE supervisor_id = $1', [
    req.user.id,
  ]);
  for (const s of siblings.rows) familyIds.add(s.supervised_id);
  const conversations = await childConversations(supervisedId, familyIds);
  const flaggedCount = conversations.filter((c) => c.flagged).length;
  res.json({
    child: supervisedMember(child),
    conversations,
    flaggedCount,
    activeChats: conversations.length,
  });
}

// GET /api/family/check-in/:supervisedId/messages/:conversationId —
// superuser only. The child's recent messages, read-only (latest 50).
async function getCheckInMessages(req, res) {
  const supervisedId = Number(req.params.supervisedId);
  const conversationId = Number(req.params.conversationId);
  await requireLinkedChild(req.user.id, supervisedId);
  await requireMembership(conversationId, supervisedId);
  const all = await loadMessages(conversationId);
  res.json({ messages: all.slice(-50) });
}

// POST /api/family/check-in/:supervisedId/pause — superuser only.
// Pausing stops the child sending messages and starting calls; incoming
// messages and calls still arrive.
async function setMessagingPaused(req, res) {
  const supervisedId = Number(req.params.supervisedId);
  await requireLinkedChild(req.user.id, supervisedId);
  if (typeof req.body.paused !== 'boolean') throw badRequest('Choose paused or not.');
  const result = await db.query(
    'UPDATE users SET messaging_paused = $1 WHERE id = $2 RETURNING id, messaging_paused',
    [req.body.paused, supervisedId]
  );
  res.json({ messagingPaused: result.rows[0].messaging_paused });
}

// POST /api/family/blocks — superuser only. Block a contact for a linked
// child. Groups are unaffected.
async function blockContact(req, res) {
  const supervisedId = Number(req.body.supervisedId);
  const blockedUserId = Number(req.body.blockedUserId);
  await requireLinkedChild(req.user.id, supervisedId);
  if (!Number.isInteger(blockedUserId) || blockedUserId === supervisedId) {
    throw badRequest('Choose someone else to block.');
  }
  const target = await loadUser(blockedUserId);
  if (!target) throw notFound('That account was not found.');
  if (target.role === 'superuser' || target.role === 'admin') {
    throw badRequest('A super user or admin account cannot be blocked.');
  }
  await db.query(
    `INSERT INTO family_blocks (supervisor_id, supervised_id, blocked_user_id)
     VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
    [req.user.id, supervisedId, blockedUserId]
  );
  res.status(201).json({ blocked: true });
}

// DELETE /api/family/blocks/:supervisedId/:blockedUserId — superuser only.
async function unblockContact(req, res) {
  const supervisedId = Number(req.params.supervisedId);
  const blockedUserId = Number(req.params.blockedUserId);
  await requireLinkedChild(req.user.id, supervisedId);
  await db.query(
    'DELETE FROM family_blocks WHERE supervisor_id = $1 AND supervised_id = $2 AND blocked_user_id = $3',
    [req.user.id, supervisedId, blockedUserId]
  );
  res.json({ blocked: false });
}

// GET /api/family/my-supervisor — any signed-in member. Tells a supervised
// child who supervises them (supervision is never secret); null otherwise.
async function mySupervisor(req, res) {
  const result = await db.query(
    `SELECT u.id, u.login, u.full_name FROM family_links fl
      JOIN users u ON u.id = fl.supervisor_id WHERE fl.supervised_id = $1`,
    [req.user.id]
  );
  const row = result.rows[0];
  res.json({
    supervisor: row ? { id: row.id, login: row.login, fullName: row.full_name } : null,
  });
}

// True when a family block exists between two users in either direction
// (the supervised child and the blocked user).
async function isBlockedPair(a, b) {
  const result = await db.query(
    `SELECT 1 FROM family_blocks
      WHERE (supervised_id = $1 AND blocked_user_id = $2)
         OR (supervised_id = $2 AND blocked_user_id = $1) LIMIT 1`,
    [a, b]
  );
  return Boolean(result.rows[0]);
}

async function blockedUserIdsFor(userId) {
  const result = await db.query(
    'SELECT blocked_user_id FROM family_blocks WHERE supervised_id = $1',
    [userId]
  );
  return new Set(result.rows.map((r) => r.blocked_user_id));
}

module.exports = {
  listFamilyMembers,
  searchFamily,
  linkFamilyMember,
  unlinkFamilyMember,
  getCheckIn,
  getCheckInMessages,
  setMessagingPaused,
  blockContact,
  unblockContact,
  mySupervisor,
  isBlockedPair,
  blockedUserIdsFor,
};
