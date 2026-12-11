// Checks the sign-in token on protected routes.
const jwt = require('jsonwebtoken');
const db = require('../db');
const { config } = require('../config');
const { unauthorized, forbidden } = require('../utils/httpError');

function signToken(user) {
  return jwt.sign(
    { sub: String(user.id), role: user.role, tv: user.token_version },
    config.jwtSecret,
    { expiresIn: config.jwtExpiresIn }
  );
}

// Requires "Authorization: Bearer <token>" and loads the signed-in user into req.user.
async function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) throw unauthorized('Please sign in.', { code: 'NOT_SIGNED_IN' });

  let payload;
  try {
    payload = jwt.verify(token, config.jwtSecret);
  } catch {
    throw unauthorized('Your session has expired. Please sign in again.', { code: 'SESSION_EXPIRED' });
  }

  const result = await db.query(
    `SELECT id, login, full_name, role, status, token_version, last_seen_at,
            created_at, read_receipts_enabled, show_online_status, messaging_paused,
            message_alerts_enabled
       FROM users WHERE id = $1`,
    [payload.sub]
  );
  const user = result.rows[0];

  // token_version changes whenever the password changes, which signs out old sessions.
  if (!user || user.token_version !== payload.tv) {
    throw unauthorized('Your session has ended. Please sign in again.', { code: 'SESSION_EXPIRED' });
  }
  if (user.status !== 'active') {
    throw forbidden('This account has been disabled. Ask the admin.', { code: 'ACCOUNT_DISABLED' });
  }

  // Presence comes only from real activity: refresh last_seen_at at most once a minute.
  if (!user.last_seen_at || Date.now() - new Date(user.last_seen_at).getTime() > 60000) {
    db.query('UPDATE users SET last_seen_at = now() WHERE id = $1', [user.id]).catch(() => {});
  }

  req.user = user;
  next();
}

// Use after requireAuth: requireRole('admin')
function requireRole(...roles) {
  return (req, res, next) => {
    if (!roles.includes(req.user.role)) {
      throw forbidden('You do not have permission to do this.', { code: 'FORBIDDEN' });
    }
    next();
  };
}

module.exports = { signToken, requireAuth, requireRole };
