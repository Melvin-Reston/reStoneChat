const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { app, pool, resetDb, createUser, loginAs } = require('./helpers');

let annaToken;
let benToken;
let outsiderToken;
let conversationId;

test.before(async () => {
  await resetDb();
  await createUser({ login: 'admin', fullName: 'Admin', password: 'Admin1234', role: 'admin' });
  const anna = await createUser({ login: 'anna', fullName: 'Anna', password: 'Anna1234' });
  const ben = await createUser({ login: 'ben', fullName: 'Ben', password: 'Ben12345' });
  await createUser({ login: 'outsider', fullName: 'Outsider', password: 'Out12345' });
  annaToken = await loginAs(request(app), 'anna', 'Anna1234');
  benToken = await loginAs(request(app), 'ben', 'Ben12345');
  outsiderToken = await loginAs(request(app), 'outsider', 'Out12345');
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

test('members can send and read text messages in order', async () => {
  const sent = await request(app)
    .post(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${annaToken}`)
    .send({ body: 'Hello Ben' });
  assert.equal(sent.status, 201);
  assert.equal(sent.body.message.body, 'Hello Ben');
  await request(app)
    .post(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${benToken}`)
    .send({ body: 'Hello Anna' });
  const list = await request(app)
    .get(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${benToken}`);
  assert.equal(list.body.messages.length, 2);
  assert.equal(list.body.messages[0].body, 'Hello Ben');
  assert.equal(list.body.messages[1].body, 'Hello Anna');
});

test('empty messages are refused', async () => {
  const res = await request(app)
    .post(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${annaToken}`)
    .send({ body: '   ' });
  assert.equal(res.status, 400);
});

test('a non-member cannot read or send messages', async () => {
  const read = await request(app)
    .get(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${outsiderToken}`);
  assert.equal(read.status, 404);
  const sent = await request(app)
    .post(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${outsiderToken}`)
    .send({ body: 'Let me in' });
  assert.equal(sent.status, 404);
});

test('emoji reactions toggle on and off', async () => {
  const sent = await request(app)
    .post(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${annaToken}`)
    .send({ body: 'React to this' });
  const id = sent.body.message.id;
  const on = await request(app)
    .post(`/api/messages/${id}/reactions`)
    .set('Authorization', `Bearer ${benToken}`)
    .send({ emoji: '❤️' });
  assert.equal(on.body.message.reactions[0].emoji, '❤️');
  assert.equal(on.body.message.reactions[0].count, 1);
  const off = await request(app)
    .post(`/api/messages/${id}/reactions`)
    .set('Authorization', `Bearer ${benToken}`)
    .send({ emoji: '❤️' });
  assert.equal(off.body.message.reactions.length, 0);
});

test('a non-member cannot react', async () => {
  const sent = await request(app)
    .post(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${annaToken}`)
    .send({ body: 'No reaction for you' });
  const res = await request(app)
    .post(`/api/messages/${sent.body.message.id}/reactions`)
    .set('Authorization', `Bearer ${outsiderToken}`)
    .send({ emoji: '👍' });
  assert.equal(res.status, 404);
});

test('seen marking clears the unread count', async () => {
  await request(app)
    .post(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${annaToken}`)
    .send({ body: 'Did you see this?' });
  const before = await request(app)
    .get('/api/conversations')
    .set('Authorization', `Bearer ${benToken}`);
  const convBefore = before.body.conversations.find((c) => c.id === conversationId);
  assert.ok(convBefore.unreadCount >= 1);
  await request(app)
    .post(`/api/conversations/${conversationId}/seen`)
    .set('Authorization', `Bearer ${benToken}`);
  const after = await request(app)
    .get('/api/conversations')
    .set('Authorization', `Bearer ${benToken}`);
  const convAfter = after.body.conversations.find((c) => c.id === conversationId);
  assert.equal(convAfter.unreadCount, 0);
});

test('photo messages accept a small image and refuse a bad one', async () => {
  const tinyPng =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const sent = await request(app)
    .post(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${annaToken}`)
    .send({ body: 'A photo', photoDataUrl: tinyPng });
  assert.equal(sent.status, 201);
  assert.equal(sent.body.message.kind, 'photo');
  assert.ok(sent.body.message.photoUrl.startsWith('/api/uploads/'));
  const bad = await request(app)
    .post(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${annaToken}`)
    .send({ body: 'Bad', photoDataUrl: 'data:image/png;base64,not-base64!!!' });
  assert.equal(bad.status, 400);
  const photos = await request(app)
    .get(`/api/conversations/${conversationId}/photos`)
    .set('Authorization', `Bearer ${annaToken}`);
  assert.equal(photos.body.photos.length, 1);
});

test('photo upload requires membership to open', async () => {
  const tinyPng =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const sent = await request(app)
    .post(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${annaToken}`)
    .send({ photoDataUrl: tinyPng });
  const denied = await request(app)
    .get(sent.body.message.photoUrl)
    .set('Authorization', `Bearer ${outsiderToken}`);
  assert.equal(denied.status, 404);
  const allowed = await request(app)
    .get(sent.body.message.photoUrl)
    .set('Authorization', `Bearer ${benToken}`);
  assert.equal(allowed.status, 200);
});
