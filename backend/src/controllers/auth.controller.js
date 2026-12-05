const bcrypt = require('bcryptjs');
const db = require('../db');
const { signToken } = require('../middleware/auth');
const { badRequest, unauthorized, forbidden } = require('../utils/httpError');
const { publicUser } = require('../utils/users');
const { getAppSettings } = require('../utils/settings');

function validPassword(password) {
  return (
    typeof password === 'string' &&
    password.length >= 8 &&
    /[A-Za-z]/.test(password) &&
    /[0-9]/.test(password)
  );
}

// POST /api/auth/login — members only. Members create their own accounts.
async function login(req, res) {
  const login = String(req.body.login || '').trim();
  const password = req.body.password || '';
  if (!login || !password) throw badRequest('Enter your login and password.');

  const result = await db.query('SELECT * FROM users WHERE login = $1', [login]);
  const user = result.rows[0];
  if (!user) throw unauthorized('That login or password is not correct.');
  const ok = await bcrypt.compare(password, user.password_hash);
  if (!ok) throw unauthorized('That login or password is not correct.');
  if (user.status !== 'active') {
    throw unauthorized('This account has been disabled. Ask the admin.', { code: 'ACCOUNT_DISABLED' });
  }

  await db.query('UPDATE users SET last_seen_at = now() WHERE id = $1', [user.id]);
  res.json({ token: signToken(user), user: publicUser(user, user.id) });
}

// GET /api/auth/me
async function me(req, res) {
  res.json({ user: publicUser(req.user, req.user.id) });
}

// POST /api/auth/register — create your own account. No approval queue:
// the new member signs straight in. A member sees no chats and no
// other members until added to a conversation. When the superuser has
// turned public sign-up off in System settings, registration is refused.
async function register(req, res) {
  const settings = await getAppSettings();
  if (!settings.allowSignUp) {
    throw forbidden('Public sign-up is turned off. Ask an admin to create your account.');
  }
  const login = String(req.body.login || '').trim();
  const fullName = String(req.body.fullName || '').trim();
  const password = req.body.password || '';
  const confirmPassword = req.body.confirmPassword || '';
  if (!login || !fullName) throw badRequest('Enter your name and a login.');
  if (password !== confirmPassword) throw badRequest('The passwords do not match.');
  if (!validPassword(password)) {
    throw badRequest('The password needs at least 8 characters, with a letter and a number.');
  }
  const hash = await bcrypt.hash(password, 10);
  let created;
  try {
    const result = await db.query(
      `INSERT INTO users (login, full_name, password_hash, role)
       VALUES ($1, $2, $3, 'member')
       RETURNING id, login, full_name, role, status, last_seen_at, created_at`,
      [login, fullName, hash]
    );
    created = result.rows[0];
  } catch (error) {
    if (error && error.code === '23505') {
      throw badRequest('That login is already taken. Choose another login.');
    }
    throw error;
  }
  await db.query('UPDATE users SET last_seen_at = now() WHERE id = $1', [created.id]);
  const fresh = await db.query('SELECT * FROM users WHERE id = $1', [created.id]);
  res.status(201).json({ token: signToken(fresh.rows[0]), user: publicUser(fresh.rows[0], fresh.rows[0].id) });
}

// POST /api/auth/change-password
async function changePassword(req, res) {
  const current = req.body.currentPassword || '';
  const next = req.body.newPassword || '';
  if (!validPassword(next)) {
    throw badRequest('The new password needs at least 8 characters, with a letter and a number.');
  }
  const result = await db.query('SELECT password_hash FROM users WHERE id = $1', [req.user.id]);
  const ok = await bcrypt.compare(current, result.rows[0].password_hash);
  if (!ok) throw badRequest('Your current password is not correct.');
  const hash = await bcrypt.hash(next, 10);
  const updated = await db.query(
    'UPDATE users SET password_hash = $1, token_version = token_version + 1, updated_at = now() WHERE id = $2 RETURNING *',
    [hash, req.user.id]
  );
  res.json({ token: signToken(updated.rows[0]), user: publicUser(updated.rows[0], updated.rows[0].id) });
}

module.exports = { login, register, me, changePassword, validPassword };
