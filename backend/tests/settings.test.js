const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { app, pool, resetDb, createUser, loginAs } = require('./helpers');

let annaToken;
let benToken;
let conversationId;

test.before(async () => {
  await resetDb();
  await createUser({ login: 'admin', fullName: 'Admin', password: 'Admin1234', role: 'admin' });
  const anna = await createUser({ login: 'anna', fullName: 'Anna', password: 'Anna1234' });
  const ben = await createUser({ login: 'ben', fullName: 'Ben', password: 'Ben12345' });
  annaToken = await loginAs(request(app), 'anna', 'Anna1234');
  benToken = await loginAs(request(app), 'ben', 'Ben12345');
  const created = await request(app)
    .post('/api/conversations/private')
    .set('Authorization', `Bearer ${annaToken}`)
    .send({ memberId: ben.id });
  conversationId = created.body.conversation.id;
  void anna;
});

test.after(async () => {
  await pool.end();
});

test('settings preferences default to true on sign-in', async () => {
  const me = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${benToken}`);
  assert.equal(me.body.user.readReceiptsEnabled, true);
  assert.equal(me.body.user.showOnlineStatus, true);
});

test('updateMe persists both server preferences alongside the name', async () => {
  const res = await request(app)
    .patch('/api/members/me')
    .set('Authorization', `Bearer ${benToken}`)
    .send({ fullName: 'Ben Updated', readReceiptsEnabled: false, showOnlineStatus: false });
  assert.equal(res.status, 200);
  assert.equal(res.body.user.fullName, 'Ben Updated');
  assert.equal(res.body.user.readReceiptsEnabled, false);
  assert.equal(res.body.user.showOnlineStatus, false);
  const me = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${benToken}`);
  assert.equal(me.body.user.readReceiptsEnabled, false);
  assert.equal(me.body.user.showOnlineStatus, false);
  // Restore the name and preferences for the other tests in this file.
  await request(app)
    .patch('/api/members/me')
    .set('Authorization', `Bearer ${benToken}`)
    .send({ fullName: 'Ben', readReceiptsEnabled: true, showOnlineStatus: true });
});

test('a preferences-only update works without sending a name', async () => {
  const res = await request(app)
    .patch('/api/members/me')
    .set('Authorization', `Bearer ${benToken}`)
    .send({ readReceiptsEnabled: false });
  assert.equal(res.status, 200);
  assert.equal(res.body.user.readReceiptsEnabled, false);
  await request(app)
    .patch('/api/members/me')
    .set('Authorization', `Bearer ${benToken}`)
    .send({ readReceiptsEnabled: true });
});

test('seen ticks exclude readers who turned read receipts off, but unread counts still clear', async () => {
  await request(app)
    .patch('/api/members/me')
    .set('Authorization', `Bearer ${benToken}`)
    .send({ readReceiptsEnabled: false });
  await request(app)
    .post(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${annaToken}`)
    .send({ body: 'Read this, Ben' });
  await request(app)
    .post(`/api/conversations/${conversationId}/seen`)
    .set('Authorization', `Bearer ${benToken}`);
  const list = await request(app)
    .get(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${annaToken}`);
  const ben = await pool.query('SELECT id FROM users WHERE login = $1', ['ben']);
  const target = list.body.messages.find((m) => m.body === 'Read this, Ben');
  assert.ok(target);
  assert.ok(!target.seenBy.includes(ben.rows[0].id));
  const convs = await request(app)
    .get('/api/conversations')
    .set('Authorization', `Bearer ${benToken}`);
  const conv = convs.body.conversations.find((c) => c.id === conversationId);
  assert.equal(conv.unreadCount, 0);
  await request(app)
    .patch('/api/members/me')
    .set('Authorization', `Bearer ${benToken}`)
    .send({ readReceiptsEnabled: true });
});

test('online status off hides presence and last-seen from other members, not from yourself', async () => {
  await request(app)
    .patch('/api/members/me')
    .set('Authorization', `Bearer ${benToken}`)
    .send({ showOnlineStatus: false });
  const members = await request(app)
    .get('/api/members')
    .set('Authorization', `Bearer ${annaToken}`);
  const benForAnna = members.body.members.find((m) => m.login === 'ben');
  assert.ok(benForAnna);
  assert.equal(benForAnna.presence, 'offline');
  assert.equal(benForAnna.lastSeenAt, null);
  const me = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${benToken}`);
  assert.notEqual(me.body.user.lastSeenAt, null);
  assert.notEqual(me.body.user.presence, undefined);
  const conv = await request(app)
    .get(`/api/conversations/${conversationId}`)
    .set('Authorization', `Bearer ${annaToken}`);
  const benInConv = conv.body.conversation.members.find((m) => m.login === 'ben');
  assert.equal(benInConv.presence, 'offline');
  assert.equal(benInConv.lastSeenAt, null);
  await request(app)
    .patch('/api/members/me')
    .set('Authorization', `Bearer ${benToken}`)
    .send({ showOnlineStatus: true });
});
