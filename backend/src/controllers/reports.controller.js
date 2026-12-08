const db = require('../db');
const { badRequest, notFound, forbidden } = require('../utils/httpError');
const { requireMembership } = require('./conversations.controller');
const { deleteStoredPhoto } = require('../utils/photoDelete');

const REASONS = ['Spam links', 'Off-topic / spam', 'Impersonation', 'Other'];

async function shapeReport(row, viewerId) {
  const reporter = await db.query(
    'SELECT id, login, full_name FROM users WHERE id = $1',
    [row.reporter_id]
  );
  const reported = await db.query(
    'SELECT id, login, full_name FROM users WHERE id = $1',
    [row.reported_user_id]
  );
  const conv = await db.query('SELECT id, kind, name FROM conversations WHERE id = $1', [
    row.conversation_id,
  ]);
  let conversationName = 'Group chat';
  if (conv.rows[0]) {
    if (conv.rows[0].kind === 'group') {
      conversationName = conv.rows[0].name || 'Group chat';
    } else {
      const others = await db.query(
        `SELECT u.full_name FROM conversation_members cm
          JOIN users u ON u.id = cm.user_id
         WHERE cm.conversation_id = $1 AND cm.user_id <> $2 ORDER BY u.full_name ASC LIMIT 1`,
        [row.conversation_id, row.reporter_id]
      );
      conversationName = others.rows[0] ? others.rows[0].full_name : 'Private chat';
    }
  }
  let message = null;
  if (row.message_id) {
    const found = await db.query(
      'SELECT id, body, kind, photo_url FROM messages WHERE id = $1',
      [row.message_id]
    );
    if (found.rows[0]) message = found.rows[0];
  }
  const resolvedBy = row.resolved_by
    ? await db.query('SELECT id, login, full_name FROM users WHERE id = $1', [row.resolved_by])
    : null;
  void viewerId;
  return {
    id: row.id,
    messageId: row.message_id,
    conversationId: row.conversation_id,
    conversationName,
    reporterId: row.reporter_id,
    reporterName: reporter.rows[0] ? reporter.rows[0].full_name : 'Removed account',
    reportedUserId: row.reported_user_id,
    reportedUserName: reported.rows[0] ? reported.rows[0].full_name : 'Removed account',
    reason: row.reason,
    note: row.note,
    status: row.status,
    resolution: row.resolution,
    resolvedByName: resolvedBy && resolvedBy.rows[0] ? resolvedBy.rows[0].full_name : null,
    resolvedAt: row.resolved_at,
    messageBody: message ? message.body : null,
    messageKind: message ? message.kind : null,
    messageDeleted: !message,
    createdAt: row.created_at,
  };
}

async function loadReport(id) {
  const result = await db.query('SELECT * FROM reports WHERE id = $1', [id]);
  return result.rows[0] || null;
}

async function resolveReport(id, resolution, adminId) {
  const result = await db.query(
    `UPDATE reports SET status = 'resolved', resolution = $2, resolved_by = $3,
            resolved_at = now() WHERE id = $1 RETURNING *`,
    [id, resolution, adminId]
  );
  return result.rows[0];
}

// POST /api/reports — any conversation member reports a message in a
// conversation they belong to. One open report per reporter + message:
// a duplicate returns the existing report, it does not create a second.
async function createReport(req, res) {
  const messageId = Number(req.body.messageId);
  const reason = String(req.body.reason || '').trim();
  const note = String(req.body.note || '').trim() || null;
  if (!Number.isInteger(messageId)) throw badRequest('Choose a message to report.');
  if (!REASONS.includes(reason)) throw badRequest('Choose a reason for the report.');
  const found = await db.query('SELECT * FROM messages WHERE id = $1', [messageId]);
  const message = found.rows[0];
  if (!message) throw notFound('That message was not found.');
  await requireMembership(message.conversation_id, req.user.id);
  if (message.sender_id === req.user.id) {
    throw badRequest('You cannot report your own message.');
  }
  const existing = await db.query(
    `SELECT * FROM reports WHERE message_id = $1 AND reporter_id = $2 AND status = 'open'
      ORDER BY created_at ASC LIMIT 1`,
    [messageId, req.user.id]
  );
  if (existing.rows[0]) {
    return res.json({
      report: await shapeReport(existing.rows[0], req.user.id),
      duplicate: true,
      message: 'You have already reported this message. The admin will review it.',
    });
  }
  const result = await db.query(
    `INSERT INTO reports (message_id, conversation_id, reporter_id, reported_user_id, reason, note)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
    [messageId, message.conversation_id, req.user.id, message.sender_id, reason, note]
  );
  res.status(201).json({ report: await shapeReport(result.rows[0], req.user.id), duplicate: false });
}

// GET /api/reports?status=open|resolved|all — admin only.
async function listReports(req, res) {
  const status = req.query.status === 'resolved' ? 'resolved' : req.query.status === 'all' ? 'all' : 'open';
  const params = [];
  let filter = '';
  if (status !== 'all') {
    params.push(status);
    filter = `WHERE status = $1`;
  }
  const result = await db.query(
    `SELECT * FROM reports ${filter} ORDER BY created_at DESC, id DESC`,
    params
  );
  const reports = [];
  for (const row of result.rows) reports.push(await shapeReport(row, req.user.id));
  const openCount = await db.query(
    `SELECT COUNT(*)::int AS n FROM reports WHERE status = 'open'`
  );
  res.json({ reports, openCount: openCount.rows[0].n });
}

async function loadOpenReport(req) {
  const report = await loadReport(Number(req.params.id));
  if (!report) throw notFound('That report was not found.');
  if (report.status !== 'open') throw badRequest('That report has already been resolved.');
  return report;
}

// POST /api/reports/:id/dismiss — admin only.
async function dismissReport(req, res) {
  const report = await loadOpenReport(req);
  const resolved = await resolveReport(report.id, 'dismissed', req.user.id);
  res.json({ report: await shapeReport(resolved, req.user.id) });
}

// POST /api/reports/:id/suspend — admin only. Disables the reported user
// through the same disable logic (token_version bump signs them out), then
// resolves the report. Never the admin themself, never the reporter.
async function suspendReport(req, res) {
  const report = await loadOpenReport(req);
  if (report.reported_user_id === req.user.id) {
    throw forbidden('You cannot suspend your own account.');
  }
  if (report.reported_user_id === report.reporter_id) {
    throw forbidden('You cannot suspend the person who reported this message.');
  }
  const user = await db.query('SELECT id, status FROM users WHERE id = $1', [
    report.reported_user_id,
  ]);
  if (!user.rows[0]) throw notFound('That account was not found.');
  await db.query(
    `UPDATE users SET status = 'disabled', token_version = token_version + 1, updated_at = now()
      WHERE id = $1`,
    [report.reported_user_id]
  );
  const resolved = await resolveReport(report.id, 'suspended', req.user.id);
  res.json({ report: await shapeReport(resolved, req.user.id) });
}

// POST /api/reports/:id/remove-message — admin only. Hard-deletes the
// reported message (reactions/reads cascade; the stored photo is
// deleted too, same as a normal message delete), then resolves the
// report.
async function removeMessageReport(req, res) {
  const report = await loadOpenReport(req);
  if (!report.message_id) throw badRequest('That message has already been removed.');
  const found = await db.query('SELECT id, photo_url FROM messages WHERE id = $1', [report.message_id]);
  if (!found.rows[0]) throw badRequest('That message has already been removed.');
  await db.query('DELETE FROM messages WHERE id = $1', [report.message_id]);
  // Only now, once the message is really gone, delete its stored photo.
  await deleteStoredPhoto(found.rows[0].photo_url);
  const resolved = await resolveReport(report.id, 'message_removed', req.user.id);
  res.json({ report: await shapeReport(resolved, req.user.id) });
}

module.exports = {
  createReport,
  listReports,
  dismissReport,
  suspendReport,
  removeMessageReport,
  REASONS,
};
