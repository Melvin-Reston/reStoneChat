const db = require('../db');
const { badRequest, notFound, forbidden } = require('../utils/httpError');
const { publicUser } = require('../utils/users');
const { requireMembership } = require('./conversations.controller');
const { getAppSettings } = require('../utils/settings');
const { notifyIncomingCall } = require('../utils/push');

const RING_SECONDS = 60;
const SIGNAL_KINDS = ['offer', 'answer', 'ice-candidate', 'hangup'];

// Ringing calls older than 60s become missed. Run lazily on call reads/writes.
async function expireStaleCalls() {
  await db.query(
    `UPDATE calls SET status = 'missed', updated_at = now(), ended_at = now()
      WHERE status = 'ringing' AND created_at < now() - ($1 || ' seconds')::interval`,
    [RING_SECONDS]
  );
}

function isParticipant(call, userId) {
  return call.caller_id === userId || call.callee_id === userId;
}

async function shapeCall(row, userId) {
  const otherId = row.caller_id === userId ? row.callee_id : row.caller_id;
  const other = await db.query(
    `SELECT id, login, full_name, role, status, last_seen_at, created_at,
            read_receipts_enabled, show_online_status
       FROM users WHERE id = $1`,
    [otherId]
  );
  const caller = await db.query(
    `SELECT id, login, full_name, role, status, last_seen_at, created_at,
            read_receipts_enabled, show_online_status
       FROM users WHERE id = $1`,
    [row.caller_id]
  );
  return {
    id: row.id,
    conversationId: row.conversation_id,
    callerId: row.caller_id,
    calleeId: row.callee_id,
    kind: row.kind,
    status: row.status,
    other: other.rows[0] ? publicUser(other.rows[0], userId) : null,
    caller: caller.rows[0] ? publicUser(caller.rows[0], userId) : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    endedAt: row.ended_at,
  };
}

async function loadCall(id) {
  const result = await db.query('SELECT * FROM calls WHERE id = $1', [id]);
  return result.rows[0] || null;
}

async function requireCallParticipant(req, res, id) {
  await expireStaleCalls();
  const call = await loadCall(id);
  if (!call) throw notFound('That call was not found.');
  if (!isParticipant(call, req.user.id)) throw notFound('That call was not found.');
  return call;
}

// POST /api/calls — start a 1-to-1 call. { calleeId, kind, conversationId? }
async function createCall(req, res) {
  await expireStaleCalls();
  const calleeId = Number(req.body.calleeId);
  const kind = req.body.kind === 'video' ? 'video' : req.body.kind === 'voice' ? 'voice' : null;
  if (!Number.isInteger(calleeId) || calleeId === req.user.id) {
    throw badRequest('Choose someone else to call.');
  }
  if (!kind) throw badRequest('Choose a voice or video call.');
  if (req.user.messaging_paused) {
    throw forbidden('Messaging is paused by your supervisor.', { code: 'MESSAGING_PAUSED' });
  }
  if (kind === 'video') {
    const settings = await getAppSettings();
    if (!settings.videoCallsEnabled) {
      throw badRequest('Video calls are turned off by the system settings.');
    }
  }
  const found = await db.query("SELECT id FROM users WHERE id = $1 AND status = 'active'", [calleeId]);
  if (!found.rows[0]) throw badRequest('That member is not available.');
  let conversationId = null;
  if (req.body.conversationId !== undefined && req.body.conversationId !== null) {
    conversationId = Number(req.body.conversationId);
    if (!Number.isInteger(conversationId)) throw badRequest('That chat was not found.');
    const conv = await db.query('SELECT * FROM conversations WHERE id = $1', [conversationId]);
    if (!conv.rows[0] || conv.rows[0].kind !== 'private') {
      throw badRequest('Calls can only start from a private chat or a member.');
    }
    await requireMembership(conversationId, req.user.id);
    const other = await db.query(
      'SELECT 1 FROM conversation_members WHERE conversation_id = $1 AND user_id = $2',
      [conversationId, calleeId]
    );
    if (!other.rows[0]) throw badRequest('That member is not in this chat.');
  }
  const busy = await db.query(
    `SELECT 1 FROM calls
      WHERE status IN ('ringing', 'accepted')
        AND (caller_id = $1 OR callee_id = $1 OR caller_id = $2 OR callee_id = $2)`,
    [req.user.id, calleeId]
  );
  if (busy.rows[0]) throw badRequest('Someone in this call is already on another call.', { code: 'BUSY' });
  const result = await db.query(
    `INSERT INTO calls (conversation_id, caller_id, callee_id, kind)
     VALUES ($1, $2, $3, $4) RETURNING *`,
    [conversationId, req.user.id, calleeId, kind]
  );
  void notifyIncomingCall({
    userIds: [calleeId],
    callerName: req.user.full_name,
    kind,
    conversationId,
  });
  res.status(201).json({ call: await shapeCall(result.rows[0], req.user.id) });
}

// GET /api/calls — my recent calls, newest first.
async function listCalls(req, res) {
  await expireStaleCalls();
  const result = await db.query(
    `SELECT * FROM calls WHERE caller_id = $1 OR callee_id = $1
      ORDER BY created_at DESC, id DESC LIMIT 20`,
    [req.user.id]
  );
  const calls = [];
  for (const row of result.rows) calls.push(await shapeCall(row, req.user.id));
  res.json({ calls });
}

// GET /api/calls/incoming — calls ringing for me.
async function listIncoming(req, res) {
  await expireStaleCalls();
  const result = await db.query(
    `SELECT * FROM calls WHERE callee_id = $1 AND status = 'ringing'
      ORDER BY created_at ASC, id ASC`,
    [req.user.id]
  );
  const calls = [];
  for (const row of result.rows) calls.push(await shapeCall(row, req.user.id));
  res.json({ calls });
}

// GET /api/calls/:id — one call, participants only.
async function getCall(req, res) {
  const call = await requireCallParticipant(req, res, Number(req.params.id));
  res.json({ call: await shapeCall(call, req.user.id) });
}

// POST /api/calls/:id/accept — callee only, while ringing.
async function acceptCall(req, res) {
  const call = await requireCallParticipant(req, res, Number(req.params.id));
  if (call.callee_id !== req.user.id) throw forbidden('Only the person being called can accept.');
  if (call.status !== 'ringing') throw badRequest('That call is no longer ringing.');
  const result = await db.query(
    `UPDATE calls SET status = 'accepted', updated_at = now() WHERE id = $1 RETURNING *`,
    [call.id]
  );
  res.json({ call: await shapeCall(result.rows[0], req.user.id) });
}

// POST /api/calls/:id/decline — callee only, while ringing.
async function declineCall(req, res) {
  const call = await requireCallParticipant(req, res, Number(req.params.id));
  if (call.callee_id !== req.user.id) throw forbidden('Only the person being called can decline.');
  if (call.status !== 'ringing') throw badRequest('That call is no longer ringing.');
  const result = await db.query(
    `UPDATE calls SET status = 'declined', updated_at = now(), ended_at = now() WHERE id = $1 RETURNING *`,
    [call.id]
  );
  res.json({ call: await shapeCall(result.rows[0], req.user.id) });
}

// POST /api/calls/:id/end — either participant, while ringing or accepted.
async function endCall(req, res) {
  const call = await requireCallParticipant(req, res, Number(req.params.id));
  if (call.status === 'ringing' || call.status === 'accepted') {
    const result = await db.query(
      `UPDATE calls SET status = 'ended', updated_at = now(), ended_at = now() WHERE id = $1 RETURNING *`,
      [call.id]
    );
    return res.json({ call: await shapeCall(result.rows[0], req.user.id) });
  }
  res.json({ call: await shapeCall(call, req.user.id) });
}

// GET /api/calls/:id/signals?after=0 — signalling messages, participants only.
async function listSignals(req, res) {
  const call = await requireCallParticipant(req, res, Number(req.params.id));
  const after = Number(req.query.after || 0);
  const result = await db.query(
    `SELECT id, sender_id AS "senderId", kind, payload, created_at AS "createdAt"
       FROM call_signals WHERE call_id = $1 AND id > $2 ORDER BY id ASC LIMIT 100`,
    [call.id, Number.isInteger(after) && after > 0 ? after : 0]
  );
  res.json({ call: await shapeCall(call, req.user.id), signals: result.rows });
}

// POST /api/calls/:id/signals — { kind, payload }. Participants only, live calls only.
async function sendSignal(req, res) {
  const call = await requireCallParticipant(req, res, Number(req.params.id));
  const kind = req.body.kind;
  if (!SIGNAL_KINDS.includes(kind)) throw badRequest('That signal is not supported.');
  if (call.status !== 'ringing' && call.status !== 'accepted') {
    throw badRequest('That call has ended.');
  }
  const payload = req.body.payload;
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    throw badRequest('A signal needs its details.');
  }
  const result = await db.query(
    `INSERT INTO call_signals (call_id, sender_id, kind, payload)
     VALUES ($1, $2, $3, $4::jsonb) RETURNING id, sender_id AS "senderId", kind, payload, created_at AS "createdAt"`,
    [call.id, req.user.id, kind, JSON.stringify(payload)]
  );
  res.status(201).json({ signal: result.rows[0] });
}

module.exports = {
  createCall,
  listCalls,
  listIncoming,
  getCall,
  acceptCall,
  declineCall,
  endCall,
  listSignals,
  sendSignal,
  expireStaleCalls,
};
