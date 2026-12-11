const db = require('../db');
const { badRequest, notFound, forbidden } = require('../utils/httpError');
const { publicUser } = require('../utils/users');
const { requireMembership } = require('./conversations.controller');
const { withTransaction } = require('../db');
const { getAppSettings, effectiveGroupCallCap } = require('../utils/settings');
const { notifyIncomingCall } = require('../utils/push');

const RING_SECONDS = 60;
const MAX_PARTICIPANTS = 6;
const SIGNAL_KINDS = ['offer', 'answer', 'ice-candidate', 'hangup', 'join', 'leave'];

// Ringing group calls older than 60s become missed. Run lazily on reads/writes.
async function expireStaleGroupCalls() {
  await db.query(
    `UPDATE group_calls SET status = 'missed', updated_at = now(), ended_at = now()
      WHERE status = 'ringing' AND created_at < now() - ($1 || ' seconds')::interval`,
    [RING_SECONDS]
  );
}

async function loadGroupCall(id) {
  const result = await db.query('SELECT * FROM group_calls WHERE id = $1', [id]);
  return result.rows[0] || null;
}

async function loadParticipants(groupCallId, viewerId) {
  const result = await db.query(
    `SELECT p.user_id, p.status, p.joined_at, p.left_at,
            u.id, u.login, u.full_name, u.role, u.status AS user_status,
            u.last_seen_at, u.created_at, u.read_receipts_enabled, u.show_online_status
       FROM group_call_participants p
       JOIN users u ON u.id = p.user_id
      WHERE p.group_call_id = $1
      ORDER BY u.full_name ASC`,
    [groupCallId]
  );
  return result.rows.map((row) => ({
    user: publicUser(
      {
        id: row.id,
        login: row.login,
        full_name: row.full_name,
        role: row.role,
        status: row.user_status,
        last_seen_at: row.last_seen_at,
        created_at: row.created_at,
        read_receipts_enabled: row.read_receipts_enabled,
        show_online_status: row.show_online_status,
      },
      viewerId
    ),
    status: row.status,
    joinedAt: row.joined_at,
    leftAt: row.left_at,
  }));
}

async function shapeGroupCall(row, viewerId) {
  const starter = await db.query(
    `SELECT id, login, full_name, role, status, last_seen_at, created_at,
            read_receipts_enabled, show_online_status
       FROM users WHERE id = $1`,
    [row.starter_id]
  );
  const conv = await db.query('SELECT id, name, kind FROM conversations WHERE id = $1', [
    row.conversation_id,
  ]);
  return {
    id: row.id,
    conversationId: row.conversation_id,
    conversationName: conv.rows[0] ? conv.rows[0].name : null,
    conversationKind: conv.rows[0] ? conv.rows[0].kind : null,
    starterId: row.starter_id,
    starter: starter.rows[0] ? publicUser(starter.rows[0], viewerId) : null,
    kind: row.kind,
    status: row.status,
    participants: await loadParticipants(row.id, viewerId),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    endedAt: row.ended_at,
  };
}

async function requireGroupCallParticipant(req, id) {
  await expireStaleGroupCalls();
  const call = await loadGroupCall(id);
  if (!call) throw notFound('That group call was not found.');
  const found = await db.query(
    'SELECT 1 FROM group_call_participants WHERE group_call_id = $1 AND user_id = $2',
    [id, req.user.id]
  );
  if (!found.rows[0]) throw notFound('That group call was not found.');
  return call;
}

async function participantStatus(groupCallId, userId) {
  const result = await db.query(
    'SELECT status FROM group_call_participants WHERE group_call_id = $1 AND user_id = $2',
    [groupCallId, userId]
  );
  return result.rows[0] ? result.rows[0].status : null;
}

// Refuses when the user is already on another live call (1-to-1 or group).
async function assertNotBusy(userId, exceptGroupCallId) {
  const oneToOne = await db.query(
    `SELECT 1 FROM calls
      WHERE status IN ('ringing', 'accepted') AND (caller_id = $1 OR callee_id = $1)`,
    [userId]
  );
  if (oneToOne.rows[0]) {
    throw badRequest('You are already on another call.', { code: 'BUSY' });
  }
  const group = await db.query(
    `SELECT 1 FROM group_call_participants p
       JOIN group_calls g ON g.id = p.group_call_id
      WHERE p.user_id = $1 AND p.status = 'joined' AND g.status IN ('ringing', 'active')
        AND g.id <> $2`,
    [userId, exceptGroupCallId || 0]
  );
  if (group.rows[0]) {
    throw badRequest('You are already on another call.', { code: 'BUSY' });
  }
}

async function endIfEmpty(groupCallId) {
  const joined = await db.query(
    `SELECT 1 FROM group_call_participants
      WHERE group_call_id = $1 AND status = 'joined' LIMIT 1`,
    [groupCallId]
  );
  if (!joined.rows[0]) {
    await db.query(
      `UPDATE group_calls SET status = 'ended', updated_at = now(), ended_at = now()
        WHERE id = $1 AND status IN ('ringing', 'active')`,
      [groupCallId]
    );
    return true;
  }
  return false;
}

// POST /api/group-calls — start a group call. { conversationId, kind }
// Group conversations only, members only, at most 6 members in the group.
async function createGroupCall(req, res) {
  await expireStaleGroupCalls();
  const conversationId = Number(req.body.conversationId);
  const kind = req.body.kind === 'video' ? 'video' : req.body.kind === 'voice' ? 'voice' : null;
  if (!Number.isInteger(conversationId)) throw badRequest('Choose a group chat to call.');
  if (!kind) throw badRequest('Choose a voice or video call.');
  await requireMembership(conversationId, req.user.id);
  const conv = await db.query('SELECT * FROM conversations WHERE id = $1', [conversationId]);
  if (!conv.rows[0] || conv.rows[0].kind !== 'group') {
    throw badRequest('Group calls can only start from a group chat.');
  }
  if (conv.rows[0].archived) {
    throw badRequest('This group is archived. Ask an admin to restore it before starting a call.');
  }
  if (req.user.messaging_paused) {
    throw forbidden('Messaging is paused by your supervisor.', { code: 'MESSAGING_PAUSED' });
  }
  const settings = await getAppSettings();
  if (kind === 'video' && !settings.videoCallsEnabled) {
    throw badRequest('Video calls are turned off by the system settings.');
  }
  const cap = effectiveGroupCallCap(settings);
  const members = await db.query(
    `SELECT user_id FROM conversation_members WHERE conversation_id = $1`,
    [conversationId]
  );
  if (members.rows.length > cap) {
    throw badRequest(
      `Group calls work with up to ${cap} people for now. A larger class call needs a server-based (SFU) build later.`,
      { code: 'TOO_MANY_MEMBERS' }
    );
  }
  const active = await db.query(
    `SELECT 1 FROM group_calls
      WHERE conversation_id = $1 AND status IN ('ringing', 'active')`,
    [conversationId]
  );
  if (active.rows[0]) {
    throw badRequest('This group already has an active call.', { code: 'CALL_ACTIVE' });
  }
  await assertNotBusy(req.user.id, null);
  const created = await withTransaction(async (client) => {
    const call = await client.query(
      `INSERT INTO group_calls (conversation_id, starter_id, kind)
       VALUES ($1, $2, $3) RETURNING *`,
      [conversationId, req.user.id, kind]
    );
    const id = call.rows[0].id;
    for (const row of members.rows) {
      const isStarter = row.user_id === req.user.id;
      await client.query(
        `INSERT INTO group_call_participants (group_call_id, user_id, status, joined_at)
         VALUES ($1, $2, $3, $4)`,
        [id, row.user_id, isStarter ? 'joined' : 'invited', isStarter ? new Date() : null]
      );
    }
    return call.rows[0];
  });
  void notifyIncomingCall({
    userIds: members.rows.map((r) => r.user_id).filter((id) => id !== req.user.id),
    callerName: req.user.full_name,
    kind,
    conversationId,
    groupName: conv.rows[0].name,
  });
  res.status(201).json({ groupCall: await shapeGroupCall(created, req.user.id) });
}

// GET /api/group-calls — my group calls, newest first.
async function listGroupCalls(req, res) {
  await expireStaleGroupCalls();
  const result = await db.query(
    `SELECT g.* FROM group_calls g
       JOIN group_call_participants p ON p.group_call_id = g.id AND p.user_id = $1
      ORDER BY g.created_at DESC, g.id DESC LIMIT 20`,
    [req.user.id]
  );
  const calls = [];
  for (const row of result.rows) calls.push(await shapeGroupCall(row, req.user.id));
  res.json({ groupCalls: calls });
}

// GET /api/group-calls/incoming — group calls ringing for me (I am invited).
async function listIncoming(req, res) {
  await expireStaleGroupCalls();
  const result = await db.query(
    `SELECT g.* FROM group_calls g
       JOIN group_call_participants p ON p.group_call_id = g.id AND p.user_id = $1
      WHERE g.status = 'ringing' AND p.status = 'invited'
      ORDER BY g.created_at ASC, g.id ASC`,
    [req.user.id]
  );
  const calls = [];
  for (const row of result.rows) calls.push(await shapeGroupCall(row, req.user.id));
  res.json({ groupCalls: calls });
}

// GET /api/group-calls/active — live group calls I am part of (invited or joined).
// Lets members join late, and lets the app show a Join banner for the chat.
async function listActive(req, res) {
  await expireStaleGroupCalls();
  const result = await db.query(
    `SELECT g.* FROM group_calls g
       JOIN group_call_participants p ON p.group_call_id = g.id AND p.user_id = $1
      WHERE g.status IN ('ringing', 'active')
      ORDER BY g.created_at ASC, g.id ASC`,
    [req.user.id]
  );
  const calls = [];
  for (const row of result.rows) calls.push(await shapeGroupCall(row, req.user.id));
  res.json({ groupCalls: calls });
}

// GET /api/group-calls/:id — one group call, participants only.
async function getGroupCall(req, res) {
  const call = await requireGroupCallParticipant(req, Number(req.params.id));
  res.json({ groupCall: await shapeGroupCall(call, req.user.id) });
}

// POST /api/group-calls/:id/join — an invited (or left/declined) member joins.
async function joinGroupCall(req, res) {
  await expireStaleGroupCalls();
  const call = await requireGroupCallParticipant(req, Number(req.params.id));
  if (call.status !== 'ringing' && call.status !== 'active') {
    throw badRequest('That group call has ended.');
  }
  const status = await participantStatus(call.id, req.user.id);
  if (status === 'joined') {
    return res.json({ groupCall: await shapeGroupCall(call, req.user.id) });
  }
  const joinedCount = await db.query(
    `SELECT COUNT(*)::int AS n FROM group_call_participants
      WHERE group_call_id = $1 AND status = 'joined'`,
    [call.id]
  );
  const cap = effectiveGroupCallCap(await getAppSettings());
  if (joinedCount.rows[0].n >= cap) {
    throw badRequest(
      `This group call already has ${cap} people. Group calls work with up to ${cap} people for now.`,
      { code: 'CALL_FULL' }
    );
  }
  await assertNotBusy(req.user.id, call.id);
  await db.query(
    `UPDATE group_call_participants
        SET status = 'joined', joined_at = now(), left_at = NULL, updated_at = now()
      WHERE group_call_id = $1 AND user_id = $2`,
    [call.id, req.user.id]
  );
  if (call.status === 'ringing') {
    await db.query(
      `UPDATE group_calls SET status = 'active', updated_at = now() WHERE id = $1`,
      [call.id]
    );
  }
  const updated = await loadGroupCall(call.id);
  res.json({ groupCall: await shapeGroupCall(updated, req.user.id) });
}

// POST /api/group-calls/:id/decline — an invited member declines.
async function declineGroupCall(req, res) {
  await expireStaleGroupCalls();
  const call = await requireGroupCallParticipant(req, Number(req.params.id));
  if (call.status !== 'ringing' && call.status !== 'active') {
    throw badRequest('That group call has ended.');
  }
  const status = await participantStatus(call.id, req.user.id);
  if (status !== 'invited') throw badRequest('Only someone invited to this call can decline it.');
  await db.query(
    `UPDATE group_call_participants
        SET status = 'declined', updated_at = now()
      WHERE group_call_id = $1 AND user_id = $2`,
    [call.id, req.user.id]
  );
  res.json({ groupCall: await shapeGroupCall(call, req.user.id) });
}

// POST /api/group-calls/:id/leave — a joined member leaves. Ends the call when empty.
async function leaveGroupCall(req, res) {
  await expireStaleGroupCalls();
  const call = await requireGroupCallParticipant(req, Number(req.params.id));
  const status = await participantStatus(call.id, req.user.id);
  if (status !== 'joined') {
    return res.json({ groupCall: await shapeGroupCall(call, req.user.id) });
  }
  await db.query(
    `UPDATE group_call_participants
        SET status = 'left', left_at = now(), updated_at = now()
      WHERE group_call_id = $1 AND user_id = $2`,
    [call.id, req.user.id]
  );
  await endIfEmpty(call.id);
  const updated = await loadGroupCall(call.id);
  res.json({ groupCall: await shapeGroupCall(updated, req.user.id) });
}

// POST /api/group-calls/:id/end — the starter ends the call for everyone.
async function endGroupCall(req, res) {
  await expireStaleGroupCalls();
  const call = await requireGroupCallParticipant(req, Number(req.params.id));
  if (call.starter_id !== req.user.id) {
    throw forbidden('Only the person who started the call can end it for everyone.');
  }
  if (call.status === 'ringing' || call.status === 'active') {
    await db.query(
      `UPDATE group_call_participants
          SET status = 'left', left_at = now(), updated_at = now()
        WHERE group_call_id = $1 AND status = 'joined'`,
      [call.id]
    );
    const result = await db.query(
      `UPDATE group_calls SET status = 'ended', updated_at = now(), ended_at = now()
        WHERE id = $1 RETURNING *`,
      [call.id]
    );
    return res.json({ groupCall: await shapeGroupCall(result.rows[0], req.user.id) });
  }
  res.json({ groupCall: await shapeGroupCall(call, req.user.id) });
}

// GET /api/group-calls/:id/signals?after=0 — addressed signalling.
// A participant sees only signals they sent, signals addressed to them,
// and broadcast signals. Signals addressed to someone else stay hidden.
async function listSignals(req, res) {
  const call = await requireGroupCallParticipant(req, Number(req.params.id));
  const after = Number(req.query.after || 0);
  const result = await db.query(
    `SELECT id, sender_id AS "senderId", recipient_id AS "recipientId", kind,
            payload, created_at AS "createdAt"
       FROM group_call_signals
      WHERE group_call_id = $1 AND id > $2
        AND (sender_id = $3 OR recipient_id = $3 OR recipient_id IS NULL)
      ORDER BY id ASC LIMIT 100`,
    [call.id, Number.isInteger(after) && after > 0 ? after : 0, req.user.id]
  );
  res.json({ groupCall: await shapeGroupCall(call, req.user.id), signals: result.rows });
}

// POST /api/group-calls/:id/signals — { kind, payload, recipientId? }.
// Senders must have joined the call; the call must be live.
async function sendSignal(req, res) {
  const call = await requireGroupCallParticipant(req, Number(req.params.id));
  const kind = req.body.kind;
  if (!SIGNAL_KINDS.includes(kind)) throw badRequest('That signal is not supported.');
  if (call.status !== 'ringing' && call.status !== 'active') {
    throw badRequest('That group call has ended.');
  }
  const status = await participantStatus(call.id, req.user.id);
  if (status !== 'joined') throw badRequest('Join the call before sending signals.');
  const payload = req.body.payload;
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    throw badRequest('A signal needs its details.');
  }
  let recipientId = null;
  if (req.body.recipientId !== undefined && req.body.recipientId !== null) {
    recipientId = Number(req.body.recipientId);
    if (!Number.isInteger(recipientId) || recipientId === req.user.id) {
      throw badRequest('That signal needs a valid recipient.');
    }
    const found = await db.query(
      'SELECT 1 FROM group_call_participants WHERE group_call_id = $1 AND user_id = $2',
      [call.id, recipientId]
    );
    if (!found.rows[0]) throw badRequest('That member is not in this call.');
  }
  const result = await db.query(
    `INSERT INTO group_call_signals (group_call_id, sender_id, recipient_id, kind, payload)
     VALUES ($1, $2, $3, $4, $5::jsonb)
     RETURNING id, sender_id AS "senderId", recipient_id AS "recipientId",
               kind, payload, created_at AS "createdAt"`,
    [call.id, req.user.id, recipientId, kind, JSON.stringify(payload)]
  );
  res.status(201).json({ signal: result.rows[0] });
}

module.exports = {
  createGroupCall,
  listGroupCalls,
  listIncoming,
  listActive,
  getGroupCall,
  joinGroupCall,
  declineGroupCall,
  leaveGroupCall,
  endGroupCall,
  listSignals,
  sendSignal,
  expireStaleGroupCalls,
  MAX_PARTICIPANTS,
};
