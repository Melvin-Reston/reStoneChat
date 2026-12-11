const bcrypt = require('bcryptjs');
const db = require('../db');
const { badRequest, notFound, forbidden } = require('../utils/httpError');
const { publicUser } = require('../utils/users');
const { validPassword } = require('./auth.controller');

const USER_COLUMNS =
  'id, login, full_name, role, status, last_seen_at, created_at, read_receipts_enabled, show_online_status, messaging_paused, message_alerts_enabled';

// GET /api/members — an admin or superuser sees everyone. A regular member sees only
// themselves plus people they share at least one conversation with, so a
// new member (or a student) sees nobody else until added to a chat.
async function listMembers(req, res) {
  if (req.user.role === 'admin' || req.user.role === 'superuser') {
    const result = await db.query(
      `SELECT ${USER_COLUMNS} FROM users ORDER BY full_name ASC`
    );
    return res.json({ members: result.rows.map((r) => publicUser(r, req.user.id)) });
  }
  const result = await db.query(
    `SELECT ${USER_COLUMNS}
       FROM users u
      WHERE u.id = $1
         OR EXISTS (
           SELECT 1 FROM conversation_members cm1
             JOIN conversation_members cm2 ON cm2.conversation_id = cm1.conversation_id
            WHERE cm1.user_id = $1 AND cm2.user_id = u.id
         )
      ORDER BY full_name ASC`,
    [req.user.id]
  );
  res.json({ members: result.rows.map((r) => publicUser(r, req.user.id)) });
}

// GET /api/members/search?q= — find someone by name or login to add to a
// group or start a private chat. Returns active members only, never the
// searcher. This is the only way to discover someone you share no chat with.
async function searchMembers(req, res) {
  const q = String(req.query.q || '').trim();
  if (q.length < 2) return res.json({ members: [] });
  const result = await db.query(
    `SELECT ${USER_COLUMNS}
       FROM users
      WHERE id <> $1 AND status = 'active'
        AND (full_name ILIKE $2 OR login ILIKE $2)
      ORDER BY full_name ASC LIMIT 20`,
    [req.user.id, `%${q}%`]
  );
  res.json({ members: result.rows.map((r) => publicUser(r, req.user.id)) });
}

// POST /api/members — admin/superuser only. The caller can create an
// account with any role at or below their own: an admin can create
// members and admins, only a superuser can create a superuser.
async function createMember(req, res) {
  const login = String(req.body.login || '').trim();
  const fullName = String(req.body.fullName || '').trim();
  const password = req.body.password || '';
  const requestedRole = req.body.role;
  let role = 'member';
  if (requestedRole === 'admin') role = 'admin';
  if (requestedRole === 'superuser') {
    if (req.user.role !== 'superuser') {
      throw forbidden('Only a super user can create a super user account.');
    }
    role = 'superuser';
  }
  if (!login || !fullName) throw badRequest('Enter a name and a login.');
  if (!validPassword(password)) {
    throw badRequest('The password needs at least 8 characters, with a letter and a number.');
  }
  const hash = await bcrypt.hash(password, 10);
  let created;
  try {
    const result = await db.query(
      `INSERT INTO users (login, full_name, password_hash, role)
       VALUES ($1, $2, $3, $4) RETURNING ${USER_COLUMNS}`,
      [login, fullName, hash, role]
    );
    created = result.rows[0];
  } catch (error) {
    if (error && error.code === '23505') {
      throw badRequest('That login is already taken. Choose another login.');
    }
    throw error;
  }
  res.status(201).json({ member: publicUser(created, req.user.id) });
}

// POST /api/members/:id/disable — admin only.
async function disableMember(req, res) {
  const id = Number(req.params.id);
  if (id === req.user.id) throw forbidden('You cannot disable your own account.');
  const result = await db.query(
    `UPDATE users SET status = 'disabled', token_version = token_version + 1, updated_at = now()
      WHERE id = $1 RETURNING ${USER_COLUMNS}`,
    [id]
  );
  if (!result.rows[0]) throw notFound('That member was not found.');
  res.json({ member: publicUser(result.rows[0], req.user.id) });
}

// POST /api/members/:id/enable — admin only.
async function enableMember(req, res) {
  const result = await db.query(
    `UPDATE users SET status = 'active', updated_at = now()
      WHERE id = $1 RETURNING ${USER_COLUMNS}`,
    [Number(req.params.id)]
  );
  if (!result.rows[0]) throw notFound('That member was not found.');
  res.json({ member: publicUser(result.rows[0], req.user.id) });
}

// DELETE /api/members/:id — admin/superuser only. Removes the account and its memberships;
// sent messages stay, under the sender name saved when they were sent.
// The last superuser can never be removed.
async function removeMember(req, res) {
  const id = Number(req.params.id);
  if (id === req.user.id) throw forbidden('You cannot remove your own account.');
  const target = await db.query('SELECT role FROM users WHERE id = $1', [id]);
  if (!target.rows[0]) throw notFound('That member was not found.');
  if (target.rows[0].role === 'superuser') {
    const count = await db.query(
      "SELECT COUNT(*)::int AS n FROM users WHERE role = 'superuser'"
    );
    if (count.rows[0].n <= 1) {
      throw forbidden('There must always be at least one super user. Change another account to super user first.');
    }
  }
  const result = await db.query('DELETE FROM users WHERE id = $1 RETURNING id', [id]);
  if (!result.rows[0]) throw notFound('That member was not found.');
  res.json({ removed: true });
}

// PATCH /api/members/:id/role — superuser only. Change a user's role
// (Member / Admin / Super user). Never your own role, and never remove
// the last superuser.
async function setMemberRole(req, res) {
  const id = Number(req.params.id);
  const role = req.body.role;
  if (role !== 'member' && role !== 'admin' && role !== 'superuser') {
    throw badRequest('Choose Member, Admin, or Super user.');
  }
  if (id === req.user.id) throw forbidden('You cannot change your own role.');
  const target = await db.query('SELECT role FROM users WHERE id = $1', [id]);
  if (!target.rows[0]) throw notFound('That member was not found.');
  if (target.rows[0].role === 'superuser' && role !== 'superuser') {
    const count = await db.query(
      "SELECT COUNT(*)::int AS n FROM users WHERE role = 'superuser'"
    );
    if (count.rows[0].n <= 1) {
      throw forbidden('There must always be at least one super user. Change another account to super user first.');
    }
  }
  const result = await db.query(
    `UPDATE users SET role = $1, updated_at = now() WHERE id = $2 RETURNING ${USER_COLUMNS}`,
    [role, id]
  );
  res.json({ member: publicUser(result.rows[0], req.user.id) });
}

// PATCH /api/members/me — change your own display name and/or your
// server-side settings (read receipts, online status). A name is only
// required when one is sent; a preferences-only update is allowed.
async function updateMe(req, res) {
  const hasName = req.body.fullName !== undefined && req.body.fullName !== null;
  const fullName = hasName ? String(req.body.fullName || '').trim() : null;
  if (hasName && !fullName) throw badRequest('Enter a name.');
  const sets = [];
  const params = [];
  if (hasName) {
    params.push(fullName);
    sets.push(`full_name = $${params.length}`);
  }
  if (typeof req.body.readReceiptsEnabled === 'boolean') {
    params.push(req.body.readReceiptsEnabled);
    sets.push(`read_receipts_enabled = $${params.length}`);
  }
  if (typeof req.body.showOnlineStatus === 'boolean') {
    params.push(req.body.showOnlineStatus);
    sets.push(`show_online_status = $${params.length}`);
  }
  if (typeof req.body.messageAlertsEnabled === 'boolean') {
    params.push(req.body.messageAlertsEnabled);
    sets.push(`message_alerts_enabled = $${params.length}`);
  }
  if (sets.length === 0) throw badRequest('Nothing to save.');
  params.push(req.user.id);
  const result = await db.query(
    `UPDATE users SET ${sets.join(', ')}, updated_at = now()
      WHERE id = $${params.length} RETURNING ${USER_COLUMNS}`,
    params
  );
  res.json({ user: publicUser(result.rows[0], req.user.id) });
}

module.exports = { listMembers, searchMembers, createMember, disableMember, enableMember, removeMember, updateMe, setMemberRole };
