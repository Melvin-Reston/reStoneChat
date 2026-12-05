const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { app, pool, resetDb, createUser, loginAs } = require('./helpers');

let adminToken;
let adminId;
let annaToken;
let benToken;
let outsiderToken;
let conversationId;
let messageId;

test.before(async () => {
  await resetDb();
  const admin = await createUser({ login: 'admin', fullName: 'Admin', password: 'Admin1234', role: 'admin' });
  adminId = admin.id;
  const anna = await createUser({ login: 'anna', fullName: 'Anna', password: 'Anna1234' });
  const ben = await createUser({ login: 'ben', fullName: 'Ben', password: 'Ben12345' });
  await createUser({ login: 'outsider', fullName: 'Outsider', password: 'Out12345' });
  adminToken = await loginAs(request(app), 'admin', 'Admin1234');
  annaToken = await loginAs(request(app), 'anna', 'Anna1234');
  benToken = await loginAs(request(app), 'ben', 'Ben12345');
  outsiderToken = await loginAs(request(app), 'outsider', 'Out12345');
  const created = await request(app)
    .post('/api/conversations/private')
    .set('Authorization', `Bearer ${annaToken}`)
    .send({ memberId: ben.id });
  conversationId = created.body.conversation.id;
  const sent = await request(app)
    .post(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${benToken}`)
    .send({ body: 'A message to report' });
  messageId = sent.body.message.id;
  void anna;
});

test.after(async () => {
  await pool.end();
});

test('a member can report a message in a conversation they belong to', async () => {
  const res = await request(app)
    .post('/api/reports')
    .set('Authorization', `Bearer ${annaToken}`)
    .send({ messageId, reason: 'Spam links', note: 'Looks like spam.' });
  assert.equal(res.status, 201);
  assert.equal(res.body.report.reason, 'Spam links');
  assert.equal(res.body.report.status, 'open');
  assert.equal(res.body.report.conversationName, 'Ben');
  assert.equal(res.body.report.messageBody, 'A message to report');
  assert.equal(res.body.duplicate, false);
});

test('a duplicate open report returns the existing report and creates no second', async () => {
  const first = await request(app)
    .post('/api/reports')
    .set('Authorization', `Bearer ${annaToken}`)
    .send({ messageId, reason: 'Other' });
  // The previous test already left an open report from Anna on this message,
  // so this is a duplicate of it.
  assert.equal(first.status, 200);
  assert.equal(first.body.duplicate, true);
  const list = await request(app)
    .get('/api/reports?status=all')
    .set('Authorization', `Bearer ${adminToken}`);
  const mine = list.body.reports.filter(
    (r) => r.messageId === messageId && r.reporterId !== undefined && r.reporterName === 'Anna'
  );
  assert.equal(mine.length, 1);
});

test('a non-member cannot report a message', async () => {
  const res = await request(app)
    .post('/api/reports')
    .set('Authorization', `Bearer ${outsiderToken}`)
    .send({ messageId, reason: 'Spam links' });
  assert.equal(res.status, 404);
});

test('reporting your own message is refused', async () => {
  const res = await request(app)
    .post('/api/reports')
    .set('Authorization', `Bearer ${benToken}`)
    .send({ messageId, reason: 'Spam links' });
  assert.equal(res.status, 400);
});

test('an invalid reason is refused', async () => {
  const res = await request(app)
    .post('/api/reports')
    .set('Authorization', `Bearer ${annaToken}`)
    .send({ messageId, reason: 'Rude' });
  assert.equal(res.status, 400);
});

test('a non-admin cannot list reports or act on them', async () => {
  const list = await request(app)
    .get('/api/reports')
    .set('Authorization', `Bearer ${annaToken}`);
  assert.equal(list.status, 403);
  const reports = await request(app)
    .get('/api/reports?status=all')
    .set('Authorization', `Bearer ${adminToken}`);
  const id = reports.body.reports[0].id;
  for (const action of ['dismiss', 'suspend', 'remove-message']) {
    const res = await request(app)
      .post(`/api/reports/${id}/${action}`)
      .set('Authorization', `Bearer ${annaToken}`);
    assert.equal(res.status, 403);
  }
  const del = await request(app)
    .delete(`/api/messages/${messageId}`)
    .set('Authorization', `Bearer ${annaToken}`);
  assert.equal(del.status, 403);
});

test('admin list filters open, resolved and all', async () => {
  const open = await request(app)
    .get('/api/reports?status=open')
    .set('Authorization', `Bearer ${adminToken}`);
  assert.equal(open.status, 200);
  assert.ok(open.body.reports.length >= 1);
  assert.ok(open.body.reports.every((r) => r.status === 'open'));
  assert.equal(typeof open.body.openCount, 'number');
  const all = await request(app)
    .get('/api/reports?status=all')
    .set('Authorization', `Bearer ${adminToken}`);
  assert.ok(all.body.reports.length >= open.body.reports.length);
});

test('dismiss resolves a report', async () => {
  const sent = await request(app)
    .post(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${benToken}`)
    .send({ body: 'Dismiss this one' });
  const created = await request(app)
    .post('/api/reports')
    .set('Authorization', `Bearer ${annaToken}`)
    .send({ messageId: sent.body.message.id, reason: 'Other' });
  const res = await request(app)
    .post(`/api/reports/${created.body.report.id}/dismiss`)
    .set('Authorization', `Bearer ${adminToken}`);
  assert.equal(res.status, 200);
  assert.equal(res.body.report.status, 'resolved');
  assert.equal(res.body.report.resolution, 'dismissed');
  const resolved = await request(app)
    .get('/api/reports?status=resolved')
    .set('Authorization', `Bearer ${adminToken}`);
  assert.ok(resolved.body.reports.some((r) => r.id === created.body.report.id));
});

test('suspend via a report disables the reported user and resolves the report', async () => {
  const target = await createUser({ login: 'spammer', fullName: 'Spammer', password: 'Spam1234' });
  const targetToken = await loginAs(request(app), 'spammer', 'Spam1234');
  const conv = await request(app)
    .post('/api/conversations/private')
    .set('Authorization', `Bearer ${annaToken}`)
    .send({ memberId: target.id });
  const sent = await request(app)
    .post(`/api/conversations/${conv.body.conversation.id}/messages`)
    .set('Authorization', `Bearer ${targetToken}`)
    .send({ body: 'Buy this now' });
  const created = await request(app)
    .post('/api/reports')
    .set('Authorization', `Bearer ${annaToken}`)
    .send({ messageId: sent.body.message.id, reason: 'Spam links' });
  const res = await request(app)
    .post(`/api/reports/${created.body.report.id}/suspend`)
    .set('Authorization', `Bearer ${adminToken}`);
  assert.equal(res.status, 200);
  assert.equal(res.body.report.resolution, 'suspended');
  const signin = await request(app)
    .post('/api/auth/login')
    .send({ login: 'spammer', password: 'Spam1234' });
  assert.equal(signin.status, 401);
  void target;
});

test('the admin cannot suspend themself through a report', async () => {
  const conv = await request(app)
    .post('/api/conversations/private')
    .set('Authorization', `Bearer ${annaToken}`)
    .send({ memberId: adminId });
  const sent = await request(app)
    .post(`/api/conversations/${conv.body.conversation.id}/messages`)
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ body: 'Admin message' });
  const created = await request(app)
    .post('/api/reports')
    .set('Authorization', `Bearer ${annaToken}`)
    .send({ messageId: sent.body.message.id, reason: 'Other' });
  assert.equal(created.status, 201);
  const res = await request(app)
    .post(`/api/reports/${created.body.report.id}/suspend`)
    .set('Authorization', `Bearer ${adminToken}`);
  assert.equal(res.status, 403);
  // Clean up: dismiss it so it does not pollute later counts.
  await request(app)
    .post(`/api/reports/${created.body.report.id}/dismiss`)
    .set('Authorization', `Bearer ${adminToken}`);
});

test('remove message via a report deletes the message and resolves the report', async () => {
  const sent = await request(app)
    .post(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${benToken}`)
    .send({ body: 'Remove this message' });
  const created = await request(app)
    .post('/api/reports')
    .set('Authorization', `Bearer ${annaToken}`)
    .send({ messageId: sent.body.message.id, reason: 'Off-topic / spam' });
  const res = await request(app)
    .post(`/api/reports/${created.body.report.id}/remove-message`)
    .set('Authorization', `Bearer ${adminToken}`);
  assert.equal(res.status, 200);
  assert.equal(res.body.report.resolution, 'message_removed');
  const list = await request(app)
    .get(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${annaToken}`);
  assert.ok(!list.body.messages.some((m) => m.id === sent.body.message.id));
  const after = await request(app)
    .get('/api/reports?status=resolved')
    .set('Authorization', `Bearer ${adminToken}`);
  const found = after.body.reports.find((r) => r.id === created.body.report.id);
  assert.equal(found.messageDeleted, true);
});

test('an admin can delete a message directly', async () => {
  const sent = await request(app)
    .post(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${benToken}`)
    .send({ body: 'Delete me directly' });
  const res = await request(app)
    .delete(`/api/messages/${sent.body.message.id}`)
    .set('Authorization', `Bearer ${adminToken}`);
  assert.equal(res.status, 200);
  const list = await request(app)
    .get(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${annaToken}`);
  assert.ok(!list.body.messages.some((m) => m.id === sent.body.message.id));
});

test('a deleted message cannot be reported', async () => {
  const sent = await request(app)
    .post(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${benToken}`)
    .send({ body: 'Soon gone' });
  await request(app)
    .delete(`/api/messages/${sent.body.message.id}`)
    .set('Authorization', `Bearer ${adminToken}`);
  const res = await request(app)
    .post('/api/reports')
    .set('Authorization', `Bearer ${annaToken}`)
    .send({ messageId: sent.body.message.id, reason: 'Other' });
  assert.equal(res.status, 404);
});
