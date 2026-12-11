const bcrypt = require('bcryptjs');
const { pool } = require('../src/db');
const { createApp } = require('../src/app');

const app = createApp();

async function resetDb() {
  await pool.query(
    'TRUNCATE push_subscriptions, reports, group_call_signals, group_call_participants, group_calls, call_signals, calls, message_reads, message_reactions, messages, conversation_members, conversations, family_blocks, family_links, users RESTART IDENTITY CASCADE'
  );
  await pool.query(
    `INSERT INTO app_settings (id, allow_signup, require_email_verification, retention_period, max_upload_mb, video_calls_enabled, max_group_call_participants)
     VALUES (1, true, false, '1 year', 25, true, 25)
     ON CONFLICT (id) DO UPDATE SET allow_signup = true, require_email_verification = false,
       retention_period = '1 year', max_upload_mb = 25, video_calls_enabled = true,
       max_group_call_participants = 25`
  );
}

async function createUser({ login, fullName, password, role = 'member', status = 'active' }) {
  const hash = await bcrypt.hash(password, 10);
  const result = await pool.query(
    `INSERT INTO users (login, full_name, password_hash, role, status)
     VALUES ($1, $2, $3, $4, $5) RETURNING id, login, full_name, role, status`,
    [login, fullName, hash, role, status]
  );
  return result.rows[0];
}

async function loginAs(request, login, password) {
  const res = await request.post('/api/auth/login').send({ login, password });
  if (res.status !== 200) throw new Error(`Login failed for ${login}: ${JSON.stringify(res.body)}`);
  return res.body.token;
}

module.exports = { app, pool, resetDb, createUser, loginAs };
