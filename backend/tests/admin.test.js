const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { app, pool, resetDb, createUser, loginAs } = require('./helpers');

let adminToken;
let memberToken;

test.before(async () => {
  await resetDb();
  await createUser({ login: 'admin', fullName: 'Admin', password: 'Admin1234', role: 'admin' });
  const anna = await createUser({ login: 'anna', fullName: 'Anna', password: 'Anna1234' });
  const ben = await createUser({ login: 'ben', fullName: 'Ben', password: 'Ben12345' });
  await createUser({ login: 'oldie', fullName: 'Oldie', password: 'Oldie1234' });
  adminToken = await loginAs(request(app), 'admin', 'Admin1234');
  memberToken = await loginAs(request(app), 'anna', 'Anna1234');
  // One group (today) and one private chat, with one message in the group.
  const group = await request(app)
    .post('/api/conversations')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ name: 'Hiking Group', memberIds: [anna.id, ben.id] });
  await request(app)
    .post(`/api/conversations/${group.body.conversation.id}/messages`)
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ body: 'Hello group' });
  await request(app)
    .post('/api/conversations/private')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ memberId: ben.id });
  // An old group created 10 days ago, and an old user, must not count as
  // "created today" / "joined this week". The first group stays "today".
  const oldGroup = await request(app)
    .post('/api/conversations')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ name: 'Old Group', memberIds: [anna.id] });
  await pool.query('UPDATE conversations SET created_at = now() - interval \'10 days\' WHERE id = $1', [
    oldGroup.body.conversation.id,
  ]);
  await pool.query(`UPDATE users SET created_at = now() - interval '10 days' WHERE login = 'oldie'`);
  // One ringing voice call and one active video group call.
  await pool.query(
    `INSERT INTO calls (caller_id, callee_id, kind, status) VALUES
       ((SELECT id FROM users WHERE login='admin'), (SELECT id FROM users WHERE login='anna'), 'voice', 'ringing')`
  );
  const gc = await pool.query(
    `INSERT INTO group_calls (conversation_id, starter_id, kind, status) VALUES
       ($1, (SELECT id FROM users WHERE login='admin'), 'video', 'active') RETURNING id`,
    [group.body.conversation.id]
  );
  await pool.query(
    `INSERT INTO group_call_participants (group_call_id, user_id, status) VALUES
       ($1, (SELECT id FROM users WHERE login='admin'), 'joined')`,
    [gc.rows[0].id]
  );
  void anna;
});

test.after(async () => {
  await pool.end();
});

test('a non-admin gets 403 on every admin endpoint', async () => {
  for (const url of ['/api/admin/overview', '/api/admin/groups']) {
    const res = await request(app).get(url).set('Authorization', `Bearer ${memberToken}`);
    assert.equal(res.status, 403);
  }
});

test('overview counts match the seeded database exactly', async () => {
  const res = await request(app)
    .get('/api/admin/overview')
    .set('Authorization', `Bearer ${adminToken}`);
  assert.equal(res.status, 200);
  assert.equal(res.body.overview.activeUsers, 4);
  assert.equal(res.body.overview.joinedThisWeek, 3);
  assert.equal(res.body.overview.activeGroups, 2);
  assert.equal(res.body.overview.groupsCreatedToday, 1);
  assert.equal(res.body.overview.ongoingCalls, 2);
  assert.equal(res.body.overview.ongoingVideoCalls, 1);
  assert.equal(res.body.overview.ongoingAudioCalls, 1);
  assert.equal(res.body.overview.openReports, 0);
});

test('groups list shows real groups only, with member counts and creator', async () => {
  const res = await request(app)
    .get('/api/admin/groups')
    .set('Authorization', `Bearer ${adminToken}`);
  assert.equal(res.status, 200);
  assert.equal(res.body.groups.length, 2);
  const hiking = res.body.groups.find((g) => g.name === 'Hiking Group');
  assert.ok(hiking);
  assert.equal(hiking.memberCount, 3);
  assert.equal(hiking.creatorName, 'Admin');
  assert.ok(hiking.lastMessageAt);
  const old = res.body.groups.find((g) => g.name === 'Old Group');
  assert.equal(old.memberCount, 2);
  assert.equal(old.lastMessageAt, null);
  const search = await request(app)
    .get('/api/admin/groups?q=Hiking')
    .set('Authorization', `Bearer ${adminToken}`);
  assert.equal(search.body.groups.length, 1);
  assert.equal(search.body.groups[0].name, 'Hiking Group');
});

test('open reports count in the overview follows real reports', async () => {
  const before = await request(app)
    .get('/api/admin/overview')
    .set('Authorization', `Bearer ${adminToken}`);
  assert.equal(before.body.overview.openReports, 0);
  const convs = await request(app)
    .get('/api/conversations')
    .set('Authorization', `Bearer ${memberToken}`);
  const group = convs.body.conversations.find((c) => c.name === 'Hiking Group');
  const sent = await request(app)
    .post(`/api/conversations/${group.id}/messages`)
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ body: 'Reportable admin message' });
  await request(app)
    .post('/api/reports')
    .set('Authorization', `Bearer ${memberToken}`)
    .send({ messageId: sent.body.message.id, reason: 'Other' });
  const after = await request(app)
    .get('/api/admin/overview')
    .set('Authorization', `Bearer ${adminToken}`);
  assert.equal(after.body.overview.openReports, 1);
});
