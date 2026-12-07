const db = require('../db');
const { badRequest, notFound } = require('../utils/httpError');

// GET /api/admin/overview — admin only. Every figure comes from the real
// database. "Joined this week" is the last 7 days; "created today" is today
// in Asia/Manila. There is no growth percentage: none is computed or shown.
async function overview(req, res) {
  const users = await db.query(
    `SELECT COUNT(*) FILTER (WHERE status = 'active')::int AS active_users,
            COUNT(*) FILTER (WHERE created_at >= now() - interval '7 days')::int AS joined_this_week
       FROM users`
  );
  const groups = await db.query(
    `SELECT COUNT(*) FILTER (WHERE NOT archived)::int AS active_groups,
            COUNT(*) FILTER (WHERE DATE(created_at AT TIME ZONE 'Asia/Manila') = DATE(now() AT TIME ZONE 'Asia/Manila'))::int AS created_today
       FROM conversations WHERE kind = 'group'`
  );
  const calls = await db.query(
    `SELECT COUNT(*) FILTER (WHERE status IN ('ringing', 'accepted'))::int AS one_to_one,
            COUNT(*) FILTER (WHERE status IN ('ringing', 'accepted') AND kind = 'video')::int AS one_to_one_video,
            COUNT(*) FILTER (WHERE status IN ('ringing', 'accepted') AND kind = 'voice')::int AS one_to_one_audio
       FROM calls`
  );
  const groupCalls = await db.query(
    `SELECT COUNT(*) FILTER (WHERE status IN ('ringing', 'active'))::int AS group_ongoing,
            COUNT(*) FILTER (WHERE status IN ('ringing', 'active') AND kind = 'video')::int AS group_video,
            COUNT(*) FILTER (WHERE status IN ('ringing', 'active') AND kind = 'voice')::int AS group_audio
       FROM group_calls`
  );
  const reports = await db.query(
    `SELECT COUNT(*) FILTER (WHERE status = 'open')::int AS open_reports FROM reports`
  );
  const ongoing = calls.rows[0].one_to_one + groupCalls.rows[0].group_ongoing;
  res.json({
    overview: {
      activeUsers: users.rows[0].active_users,
      joinedThisWeek: users.rows[0].joined_this_week,
      activeGroups: groups.rows[0].active_groups,
      groupsCreatedToday: groups.rows[0].created_today,
      ongoingCalls: ongoing,
      ongoingVideoCalls: calls.rows[0].one_to_one_video + groupCalls.rows[0].group_video,
      ongoingAudioCalls: calls.rows[0].one_to_one_audio + groupCalls.rows[0].group_audio,
      openReports: reports.rows[0].open_reports,
    },
  });
}

// GET /api/admin/groups?q= — admin/superuser only. Real group conversations only:
// name, member count, created date, last-message time, creator name, archived status.
// Deleting is a separate endpoint (DELETE /api/admin/groups/:id).
async function listGroups(req, res) {
  const q = String(req.query.q || '').trim();
  const params = [];
  let nameFilter = '';
  if (q) {
    params.push(`%${q}%`);
    nameFilter = `AND c.name ILIKE $1`;
  }
  const result = await db.query(
    `SELECT c.id, c.name, c.created_at, c.updated_at, c.archived,
            u.full_name AS creator_name,
            (SELECT COUNT(*)::int FROM conversation_members cm WHERE cm.conversation_id = c.id) AS member_count,
            (SELECT MAX(created_at) FROM messages m WHERE m.conversation_id = c.id) AS last_message_at
       FROM conversations c
       LEFT JOIN users u ON u.id = c.created_by
      WHERE c.kind = 'group' ${nameFilter}
      ORDER BY c.updated_at DESC, c.id DESC`,
    params
  );
  res.json({
    groups: result.rows.map((r) => ({
      id: r.id,
      name: r.name,
      memberCount: r.member_count,
      createdAt: r.created_at,
      lastMessageAt: r.last_message_at,
      creatorName: r.creator_name,
      archived: r.archived === true,
    })),
  });
}

// POST /api/admin/groups/:id/archive and /restore — admin/superuser only.
// Archiving hides the group from members' chat lists and blocks sending
// and calls in it until restored. History is kept. Private chats are
// never archived.
async function setGroupArchived(req, res, archived) {
  const id = Number(req.params.id);
  const result = await db.query('SELECT id, kind FROM conversations WHERE id = $1', [id]);
  if (!result.rows[0]) {
    throw notFound('That group was not found.');
  }
  if (result.rows[0].kind !== 'group') {
    throw badRequest('Only a group chat can be archived.');
  }
  await db.query('UPDATE conversations SET archived = $1 WHERE id = $2', [archived, id]);
  res.json({ archived });
}

async function archiveGroup(req, res) {
  return setGroupArchived(req, res, true);
}

async function restoreGroup(req, res) {
  return setGroupArchived(req, res, false);
}

module.exports = { overview, listGroups, archiveGroup, restoreGroup };
