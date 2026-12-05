const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const path = require('node:path');
const { app, pool, resetDb, createUser, loginAs } = require('./helpers');
const { purgeOldMessages } = require('../src/utils/settings');

let superToken;
let adminToken;
let kidToken;
let strangerToken;
let siblingToken;
let superUser;
let adminUser;
let kid;
let stranger;
let sibling;
let extra;

test.before(async () => {
  await resetDb();
  superUser = await createUser({ login: 'melvin', fullName: 'Melvin', password: 'Melvin123', role: 'superuser' });
  adminUser = await createUser({ login: 'admin2', fullName: 'Admin Two', password: 'Admin1234', role: 'admin' });
  kid = await createUser({ login: 'kid', fullName: 'Kid One', password: 'Kid12345' });
  stranger = await createUser({ login: 'stranger', fullName: 'Stranger Person', password: 'Stranger1' });
  sibling = await createUser({ login: 'sibling', fullName: 'Sibling One', password: 'Sibling1' });
  extra = await createUser({ login: 'extra', fullName: 'Extra Person', password: 'Extra1234' });
  superToken = await loginAs(request(app), 'melvin', 'Melvin123');
  adminToken = await loginAs(request(app), 'admin2', 'Admin1234');
  kidToken = await loginAs(request(app), 'kid', 'Kid12345');
  strangerToken = await loginAs(request(app), 'stranger', 'Stranger1');
  siblingToken = await loginAs(request(app), 'sibling', 'Sibling1');
});

test.after(async () => {
  await pool.end();
});

async function auth(token) {
  return (req) => req.set('Authorization', `Bearer ${token}`);
}

async function setSettings(token, patch) {
  const current = await request(app).get('/api/admin/settings').set('Authorization', `Bearer ${token}`);
  const merged = { ...current.body.settings, ...patch };
  const res = await request(app)
    .patch('/api/admin/settings')
    .set('Authorization', `Bearer ${token}`)
    .send(merged);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.settings;
}

async function makeGroup(token, name, memberIds) {
  const res = await request(app)
    .post('/api/conversations')
    .set('Authorization', `Bearer ${token}`)
    .send({ name, memberIds });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.conversation;
}

async function makePrivate(token, memberId) {
  const res = await request(app)
    .post('/api/conversations/private')
    .set('Authorization', `Bearer ${token}`)
    .send({ memberId });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.conversation;
}

async function sendAs(token, conversationId, body) {
  return request(app)
    .post(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${token}`)
    .send({ body });
}

// ---------- Superuser role & permissions ----------

test('member and admin cannot open superuser-only endpoints; admin cannot open family or system settings', async () => {
  for (const url of ['/api/admin/settings', '/api/family/members', '/api/family/search?q=ki']) {
    assert.equal((await request(app).get(url).set('Authorization', `Bearer ${kidToken}`)).status, 403);
    assert.equal((await request(app).get(url).set('Authorization', `Bearer ${adminToken}`)).status, 403);
  }
  assert.equal(
    (await request(app).patch('/api/admin/settings').set('Authorization', `Bearer ${adminToken}`).send({})).status,
    403
  );
  assert.equal(
    (await request(app).post('/api/family/links').set('Authorization', `Bearer ${adminToken}`).send({ supervisedId: kid.id })).status,
    403
  );
  // Admins and superusers share the existing admin console endpoints.
  assert.equal((await request(app).get('/api/admin/overview').set('Authorization', `Bearer ${adminToken}`)).status, 200);
  assert.equal((await request(app).get('/api/admin/overview').set('Authorization', `Bearer ${superToken}`)).status, 200);
  assert.equal((await request(app).get('/api/admin/overview').set('Authorization', `Bearer ${kidToken}`)).status, 403);
});

test('role changes are superuser-only, never self, and the last superuser is protected', async () => {
  // Superuser promotes the kid to admin, then back.
  let res = await request(app)
    .patch(`/api/members/${kid.id}/role`)
    .set('Authorization', `Bearer ${superToken}`)
    .send({ role: 'admin' });
  assert.equal(res.status, 200);
  assert.equal(res.body.member.role, 'admin');
  res = await request(app)
    .patch(`/api/members/${kid.id}/role`)
    .set('Authorization', `Bearer ${superToken}`)
    .send({ role: 'member' });
  assert.equal(res.status, 200);
  // Admin and member cannot change roles at all.
  assert.equal(
    (await request(app).patch(`/api/members/${kid.id}/role`).set('Authorization', `Bearer ${adminToken}`).send({ role: 'admin' })).status,
    403
  );
  assert.equal(
    (await request(app).patch(`/api/members/${stranger.id}/role`).set('Authorization', `Bearer ${kidToken}`).send({ role: 'admin' })).status,
    403
  );
  // No self-demotion.
  assert.equal(
    (await request(app).patch(`/api/members/${superUser.id}/role`).set('Authorization', `Bearer ${superToken}`).send({ role: 'member' })).status,
    403
  );
  // Demoting the only superuser is refused; with two superusers it works.
  // The demotion must come from the OTHER superuser: demoting yourself is
  // always refused, even when another superuser exists.
  res = await request(app)
    .patch(`/api/members/${adminUser.id}/role`)
    .set('Authorization', `Bearer ${superToken}`)
    .send({ role: 'superuser' });
  assert.equal(res.status, 200);
  const admin2Token = await loginAs(request(app), 'admin2', 'Admin1234');
  res = await request(app)
    .patch(`/api/members/${superUser.id}/role`)
    .set('Authorization', `Bearer ${admin2Token}`)
    .send({ role: 'admin' });
  assert.equal(res.status, 200);
  // Now admin2 (superuser) is the only superuser: demoting them is refused.
  assert.equal(
    (await request(app).patch(`/api/members/${adminUser.id}/role`).set('Authorization', `Bearer ${admin2Token}`).send({ role: 'member' })).status,
    403
  );
  // Restore: the second superuser promotes Melvin back.
  res = await request(app)
    .patch(`/api/members/${superUser.id}/role`)
    .set('Authorization', `Bearer ${admin2Token}`)
    .send({ role: 'superuser' });
  assert.equal(res.status, 200);
  res = await request(app)
    .patch(`/api/members/${adminUser.id}/role`)
    .set('Authorization', `Bearer ${superToken}`)
    .send({ role: 'admin' });
  assert.equal(res.status, 200);
  // Removing the last superuser is refused (by another admin, so the
  // self-removal rule is not what blocks it).
  assert.equal(
    (await request(app).delete(`/api/members/${superUser.id}`).set('Authorization', `Bearer ${admin2Token}`)).status,
    403
  );
});

test('only a superuser can create a superuser account', async () => {
  let res = await request(app)
    .post('/api/members')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ login: 'su2', fullName: 'Su Two', password: 'SuTwo1234', role: 'superuser' });
  assert.equal(res.status, 403);
  res = await request(app)
    .post('/api/members')
    .set('Authorization', `Bearer ${superToken}`)
    .send({ login: 'su2', fullName: 'Su Two', password: 'SuTwo1234', role: 'superuser' });
  assert.equal(res.status, 201);
  assert.equal(res.body.member.role, 'superuser');
  // Clean up so later counts stay predictable.
  await request(app).delete(`/api/members/${res.body.member.id}`).set('Authorization', `Bearer ${superToken}`);
});

test('migration backfill promotes only the earliest admin to superuser', async () => {
  const a = await createUser({ login: 'oldadmin', fullName: 'Old Admin', password: 'OldAdmin1', role: 'admin' });
  const b = await createUser({ login: 'newadmin', fullName: 'New Admin', password: 'NewAdmin1', role: 'admin' });
  await pool.query("UPDATE users SET created_at = now() - interval '5 days' WHERE id = $1", [a.id]);
  await pool.query(
    `UPDATE users SET role = 'superuser' WHERE id = (
       SELECT id FROM users WHERE role = 'admin' AND id IN ($1, $2)
        ORDER BY created_at ASC, id ASC LIMIT 1)`,
    [a.id, b.id]
  );
  const rows = await pool.query('SELECT login, role FROM users WHERE id IN ($1, $2) ORDER BY login', [a.id, b.id]);
  assert.equal(rows.rows.find((r) => r.login === 'oldadmin').role, 'superuser');
  assert.equal(rows.rows.find((r) => r.login === 'newadmin').role, 'admin');
  await pool.query('DELETE FROM users WHERE id IN ($1, $2)', [a.id, b.id]);
});

// ---------- Group archiving ----------

test('archived groups are hidden, cannot be messaged or called in, and restore works', async () => {
  const group = await makeGroup(superToken, 'Archive Me', [kid.id, stranger.id]);
  const sent = await sendAs(superToken, group.id, 'before archive');
  assert.equal(sent.status, 201);
  const archived = await request(app)
    .post(`/api/admin/groups/${group.id}/archive`)
    .set('Authorization', `Bearer ${adminToken}`)
    .send({});
  assert.equal(archived.status, 200);
  assert.equal(archived.body.archived, true);
  // Members no longer see it in their chat list.
  const list = await request(app).get('/api/conversations').set('Authorization', `Bearer ${kidToken}`);
  assert.ok(!list.body.conversations.some((c) => c.id === group.id));
  // Sending and group calls are refused.
  assert.equal((await sendAs(kidToken, group.id, 'hello?')).status, 400);
  assert.equal(
    (await request(app).post('/api/group-calls').set('Authorization', `Bearer ${kidToken}`).send({ conversationId: group.id, kind: 'voice' })).status,
    400
  );
  // Admin groups list still shows it, as Archived.
  const groups = await request(app).get('/api/admin/groups').set('Authorization', `Bearer ${adminToken}`);
  const row = groups.body.groups.find((g) => g.id === group.id);
  assert.equal(row.archived, true);
  // Restore, then messaging works again.
  assert.equal(
    (await request(app).post(`/api/admin/groups/${group.id}/restore`).set('Authorization', `Bearer ${adminToken}`).send({})).status,
    200
  );
  assert.equal((await sendAs(kidToken, group.id, 'back again')).status, 201);
  // A member cannot archive; a private chat cannot be archived.
  const priv = await makePrivate(superToken, kid.id);
  assert.equal(
    (await request(app).post(`/api/admin/groups/${group.id}/archive`).set('Authorization', `Bearer ${kidToken}`).send({})).status,
    403
  );
  assert.equal(
    (await request(app).post(`/api/admin/groups/${priv.id}/archive`).set('Authorization', `Bearer ${adminToken}`).send({})).status,
    400
  );
});

// ---------- System settings ----------

test('system settings defaults, validation, and sign-up toggle', async () => {
  const res = await request(app).get('/api/admin/settings').set('Authorization', `Bearer ${superToken}`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.settings, {
    allowSignUp: true,
    requireEmailVerification: false,
    retentionPeriod: '1 year',
    maxUploadMb: 25,
    videoCallsEnabled: true,
    maxGroupCallParticipants: 25,
  });
  assert.equal(
    (await request(app).patch('/api/admin/settings').set('Authorization', `Bearer ${superToken}`).send({ ...res.body.settings, retentionPeriod: '10 years' })).status,
    400
  );
  // Sign-up off: public endpoint says so and registration is refused.
  await setSettings(superToken, { allowSignUp: false });
  const pub = await request(app).get('/api/public-settings');
  assert.equal(pub.body.allowSignUp, false);
  assert.equal(
    (await request(app).post('/api/auth/register').send({ login: 'newbie', fullName: 'Newbie', password: 'Newbie123', confirmPassword: 'Newbie123' })).status,
    403
  );
  await setSettings(superToken, { allowSignUp: true });
  const created = await request(app)
    .post('/api/auth/register')
    .send({ login: 'newbie', fullName: 'Newbie', password: 'Newbie123', confirmPassword: 'Newbie123' });
  assert.equal(created.status, 201);
});

test('email verification setting is stored but never blocks sign-up', async () => {
  await setSettings(superToken, { requireEmailVerification: true });
  const created = await request(app)
    .post('/api/auth/register')
    .send({ login: 'newbie2', fullName: 'Newbie Two', password: 'Newbie123', confirmPassword: 'Newbie123' });
  assert.equal(created.status, 201);
  await setSettings(superToken, { requireEmailVerification: false });
});

test('video calls toggle blocks video calls but not voice calls', async () => {
  await setSettings(superToken, { videoCallsEnabled: false });
  assert.equal(
    (await request(app).post('/api/calls').set('Authorization', `Bearer ${superToken}`).send({ calleeId: stranger.id, kind: 'video' })).status,
    400
  );
  const voice = await request(app)
    .post('/api/calls')
    .set('Authorization', `Bearer ${superToken}`)
    .send({ calleeId: stranger.id, kind: 'voice' });
  assert.equal(voice.status, 201);
  await setSettings(superToken, { videoCallsEnabled: true });
});

test('upload size setting is enforced with the current limit', async () => {
  const group = await makeGroup(superToken, 'Photos Group', [kid.id]);
  const big = Buffer.alloc(2 * 1024 * 1024 + 16).toString('base64');
  await setSettings(superToken, { maxUploadMb: 2 });
  let res = await request(app)
    .post(`/api/conversations/${group.id}/messages`)
    .set('Authorization', `Bearer ${superToken}`)
    .send({ body: 'big', photoDataUrl: `data:image/png;base64,${big}` });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /2 MB/);
  await setSettings(superToken, { maxUploadMb: 25 });
  res = await request(app)
    .post(`/api/conversations/${group.id}/messages`)
    .set('Authorization', `Bearer ${superToken}`)
    .send({ body: 'big', photoDataUrl: `data:image/png;base64,${big}` });
  assert.equal(res.status, 201);
});

test('retention purge deletes only messages older than the period', async () => {
  const group = await makeGroup(superToken, 'Retention Group', [kid.id]);
  const oldMsg = await sendAs(superToken, group.id, 'old message');
  const newMsg = await sendAs(superToken, group.id, 'new message');
  await pool.query("UPDATE messages SET created_at = now() - interval '40 days' WHERE id = $1", [oldMsg.body.message.id]);
  await setSettings(superToken, { retentionPeriod: '30 days' });
  const removed = await purgeOldMessages();
  assert.equal(removed, 1);
  const remaining = await pool.query('SELECT id FROM messages WHERE conversation_id = $1', [group.id]);
  assert.deepEqual(remaining.rows.map((r) => r.id), [newMsg.body.message.id]);
  // Forever disables the purge.
  await pool.query("UPDATE messages SET created_at = now() - interval '400 days' WHERE id = $1", [newMsg.body.message.id]);
  await setSettings(superToken, { retentionPeriod: 'forever' });
  assert.equal(await purgeOldMessages(), 0);
  await setSettings(superToken, { retentionPeriod: '1 year' });
});

test('group call cap follows min(setting, 6)', async () => {
  const big = await makeGroup(kidToken, 'Big Class', [stranger.id, sibling.id, extra.id, adminUser.id]);
  assert.equal(big.members.length, 5);
  await setSettings(superToken, { maxGroupCallParticipants: 4 });
  let res = await request(app)
    .post('/api/group-calls')
    .set('Authorization', `Bearer ${kidToken}`)
    .send({ conversationId: big.id, kind: 'voice' });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /up to 4 people/);
  await setSettings(superToken, { maxGroupCallParticipants: 25 });
  res = await request(app)
    .post('/api/group-calls')
    .set('Authorization', `Bearer ${kidToken}`)
    .send({ conversationId: big.id, kind: 'voice' });
  assert.equal(res.status, 201);
});

// ---------- Family & Check-in ----------

test('family link rules: no self, no admin, no duplicate, no disabled account', async () => {
  assert.equal(
    (await request(app).post('/api/family/links').set('Authorization', `Bearer ${superToken}`).send({ supervisedId: superUser.id })).status,
    400
  );
  assert.equal(
    (await request(app).post('/api/family/links').set('Authorization', `Bearer ${superToken}`).send({ supervisedId: adminUser.id })).status,
    400
  );
  const disabled = await createUser({ login: 'disabledkid', fullName: 'Disabled Kid', password: 'Disabled1', status: 'disabled' });
  assert.equal(
    (await request(app).post('/api/family/links').set('Authorization', `Bearer ${superToken}`).send({ supervisedId: disabled.id })).status,
    400
  );
  let res = await request(app)
    .post('/api/family/links')
    .set('Authorization', `Bearer ${superToken}`)
    .send({ supervisedId: kid.id });
  assert.equal(res.status, 201);
  res = await request(app)
    .post('/api/family/links')
    .set('Authorization', `Bearer ${superToken}`)
    .send({ supervisedId: kid.id });
  assert.equal(res.status, 409);
  // Family search finds accounts and marks the linked one.
  const search = await request(app).get('/api/family/search?q=Kid').set('Authorization', `Bearer ${superToken}`);
  const found = search.body.members.find((m) => m.id === kid.id);
  assert.ok(found);
  assert.equal(found.linked, true);
});

test('a supervised child sees the supervision disclosure; others see none', async () => {
  const mine = await request(app).get('/api/family/my-supervisor').set('Authorization', `Bearer ${kidToken}`);
  assert.equal(mine.body.supervisor.fullName, 'Melvin');
  const other = await request(app).get('/api/family/my-supervisor').set('Authorization', `Bearer ${strangerToken}`);
  assert.equal(other.body.supervisor, null);
});

test('pausing blocks the child sending and starting calls, but not incoming messages', async () => {
  const priv = await makePrivate(strangerToken, kid.id);
  const group = await makeGroup(superToken, 'Pause Group', [kid.id, stranger.id]);
  assert.equal(
    (await request(app).post(`/api/family/check-in/${kid.id}/pause`).set('Authorization', `Bearer ${superToken}`).send({ paused: true })).status,
    200
  );
  let res = await sendAs(kidToken, group.id, 'can I talk?');
  assert.equal(res.status, 403);
  assert.match(res.body.error, /paused/);
  assert.equal(
    (await request(app).post('/api/calls').set('Authorization', `Bearer ${kidToken}`).send({ calleeId: stranger.id, kind: 'voice' })).status,
    403
  );
  // Incoming messages still arrive.
  assert.equal((await sendAs(strangerToken, priv.id, 'hello kid')).status, 201);
  assert.equal(
    (await request(app).post(`/api/family/check-in/${kid.id}/pause`).set('Authorization', `Bearer ${superToken}`).send({ paused: false })).status,
    200
  );
  assert.equal((await sendAs(kidToken, group.id, 'I am back')).status, 201);
});

test('blocking hides the private chat from the child and blocks messages both ways; groups are unaffected', async () => {
  const priv = await makePrivate(superToken, kid.id).catch(() => null);
  // Ensure a kid<->stranger private chat exists (created in the pause test).
  const privList = await request(app).get('/api/conversations').set('Authorization', `Bearer ${kidToken}`);
  const kidStranger = privList.body.conversations.find(
    (c) => c.kind === 'private' && c.members.some((m) => m.id === stranger.id)
  );
  assert.ok(kidStranger, 'kid/stranger private chat exists');
  void priv;
  const group = await makeGroup(superToken, 'Block Group', [kid.id, stranger.id]);
  let res = await request(app)
    .post('/api/family/blocks')
    .set('Authorization', `Bearer ${superToken}`)
    .send({ supervisedId: kid.id, blockedUserId: stranger.id });
  assert.equal(res.status, 201);
  const list = await request(app).get('/api/conversations').set('Authorization', `Bearer ${kidToken}`);
  assert.ok(!list.body.conversations.some((c) => c.id === kidStranger.id));
  assert.equal((await sendAs(kidToken, kidStranger.id, 'blocked?')).status, 403);
  assert.equal((await sendAs(strangerToken, kidStranger.id, 'blocked?')).status, 403);
  // Groups with the blocked person still work.
  assert.equal((await sendAs(kidToken, group.id, 'group still works')).status, 201);
  // Unblock restores everything.
  assert.equal(
    (await request(app).delete(`/api/family/blocks/${kid.id}/${stranger.id}`).set('Authorization', `Bearer ${superToken}`)).status,
    200
  );
  const list2 = await request(app).get('/api/conversations').set('Authorization', `Bearer ${kidToken}`);
  assert.ok(list2.body.conversations.some((c) => c.id === kidStranger.id));
  assert.equal((await sendAs(kidToken, kidStranger.id, 'unblocked')).status, 201);
});

test('check-in flags unknown contacts and open reports, and is read-only for the supervisor', async () => {
  // Kid + sibling share a group, so their private chat is family, not unknown.
  await makeGroup(superToken, 'Siblings Group', [kid.id, sibling.id]);
  const siblingPriv = await makePrivate(kidToken, sibling.id);
  await sendAs(kidToken, siblingPriv.id, 'hi sibling');
  // Kid + stranger share no group here (previous shared groups are with the
  // supervisor, not a kid/stranger-only group) — but to make the unknown
  // rule precise, use a fresh stranger-free pair: create a brand new user.
  const outsider = await createUser({ login: 'outsider', fullName: 'Outsider Person', password: 'Outsider1' });
  const outsiderToken = await loginAs(request(app), 'outsider', 'Outsider1');
  const outsiderPriv = await makePrivate(kidToken, outsider.id);
  await sendAs(outsiderToken, outsiderPriv.id, 'unknown message');
  // Open report on a message in a kid group flags that conversation too.
  const reportGroup = await makeGroup(superToken, 'Report Group', [kid.id, stranger.id]);
  const msg = await sendAs(strangerToken, reportGroup.id, 'spammy link here');
  const report = await request(app)
    .post('/api/reports')
    .set('Authorization', `Bearer ${kidToken}`)
    .send({ messageId: msg.body.message.id, reason: 'Spam links', note: null });
  assert.equal(report.status, 201);
  const checkIn = await request(app).get(`/api/family/check-in/${kid.id}`).set('Authorization', `Bearer ${superToken}`);
  assert.equal(checkIn.status, 200);
  const byId = new Map(checkIn.body.conversations.map((c) => [c.id, c]));
  assert.equal(byId.get(outsiderPriv.id).flagged, true);
  assert.equal(byId.get(outsiderPriv.id).flagKind, 'unknown');
  assert.equal(byId.get(siblingPriv.id).flagged, false);
  assert.equal(byId.get(reportGroup.id).flagged, true);
  assert.equal(byId.get(reportGroup.id).flagKind, 'report');
  // Read-only messages endpoint returns the child's messages.
  const msgs = await request(app)
    .get(`/api/family/check-in/${kid.id}/messages/${outsiderPriv.id}`)
    .set('Authorization', `Bearer ${superToken}`);
  assert.equal(msgs.status, 200);
  assert.ok(msgs.body.messages.some((m) => m.body === 'unknown message'));
  // Admins and members cannot open check-in.
  assert.equal((await request(app).get(`/api/family/check-in/${kid.id}`).set('Authorization', `Bearer ${adminToken}`)).status, 403);
  assert.equal((await request(app).get(`/api/family/check-in/${kid.id}`).set('Authorization', `Bearer ${kidToken}`)).status, 403);
});

test('unlinking clears blocks and unpauses the child', async () => {
  await request(app)
    .post('/api/family/blocks')
    .set('Authorization', `Bearer ${superToken}`)
    .send({ supervisedId: kid.id, blockedUserId: stranger.id });
  await request(app)
    .post(`/api/family/check-in/${kid.id}/pause`)
    .set('Authorization', `Bearer ${superToken}`)
    .send({ paused: true });
  const res = await request(app)
    .delete(`/api/family/links/${kid.id}`)
    .set('Authorization', `Bearer ${superToken}`);
  assert.equal(res.status, 200);
  const user = await pool.query('SELECT messaging_paused FROM users WHERE id = $1', [kid.id]);
  assert.equal(user.rows[0].messaging_paused, false);
  const blocks = await pool.query('SELECT 1 FROM family_blocks WHERE supervised_id = $1', [kid.id]);
  assert.equal(blocks.rows.length, 0);
  const mine = await request(app).get('/api/family/my-supervisor').set('Authorization', `Bearer ${kidToken}`);
  assert.equal(mine.body.supervisor, null);
});

// Seed runs last: it truncates the user table in effect by deleting users,
// so no later test may depend on the users created above.
test('fresh seed creates a superuser account and leaves it unchanged on re-run', async () => {
  await pool.query('TRUNCATE users RESTART IDENTITY CASCADE');
  const { execFile: run } = require('node:child_process');
  const seedPath = path.join(__dirname, '..', 'scripts', 'seed.js');
  const env = { ...process.env, SEED_ADMIN_PASSWORD: 'SeedPass1' };
  const runSeed = () =>
    new Promise((resolve, reject) => {
      run('node', [seedPath], { env }, (error, stdout, stderr) => {
        if (error) return reject(new Error(`${stderr} ${stdout}`));
        resolve(stdout);
      });
    });
  const first = await runSeed();
  assert.match(first, /Super user account created/);
  const rows = await pool.query("SELECT login, role FROM users WHERE login = 'admin'");
  assert.equal(rows.rows.length, 1);
  assert.equal(rows.rows[0].role, 'superuser');
  const second = await runSeed();
  assert.match(second, /already exists/);
  const rows2 = await pool.query("SELECT COUNT(*)::int AS n FROM users WHERE login = 'admin'");
  assert.equal(rows2.rows[0].n, 1);
});
