const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { app, pool, resetDb, createUser, loginAs } = require('./helpers');

let annaToken;
let benToken;
let outsiderToken;
let adminToken;
let benId;
let outsiderId;
let conversationId;

test.before(async () => {
  await resetDb();
  await createUser({ login: 'admin', fullName: 'Admin', password: 'Admin1234', role: 'admin' });
  const anna = await createUser({ login: 'anna', fullName: 'Anna', password: 'Anna1234' });
  const ben = await createUser({ login: 'ben', fullName: 'Ben', password: 'Ben12345' });
  benId = ben.id;
  const outsider = await createUser({ login: 'outsider', fullName: 'Outsider', password: 'Out12345' });
  outsiderId = outsider.id;
  annaToken = await loginAs(request(app), 'anna', 'Anna1234');
  benToken = await loginAs(request(app), 'ben', 'Ben12345');
  outsiderToken = await loginAs(request(app), 'outsider', 'Out12345');
  adminToken = await loginAs(request(app), 'admin', 'Admin1234');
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

test('a reply is stored and returned with its quote', async () => {
  const original = await request(app)
    .post(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${annaToken}`)
    .send({ body: 'Original message' });
  const reply = await request(app)
    .post(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${benToken}`)
    .send({ body: 'Answering that', replyToId: original.body.message.id });
  assert.equal(reply.status, 201);
  assert.equal(reply.body.message.replyToId, original.body.message.id);
  assert.equal(reply.body.message.replyTo.available, true);
  assert.equal(reply.body.message.replyTo.senderName, 'Anna');
  assert.equal(reply.body.message.replyTo.kind, 'text');
  assert.equal(reply.body.message.replyTo.body, 'Original message');
  const list = await request(app)
    .get(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${annaToken}`);
  const found = list.body.messages.find((m) => m.id === reply.body.message.id);
  assert.equal(found.replyTo.body, 'Original message');
});

test('a reply to a photo message quotes it as a photo', async () => {
  const tinyPng =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const original = await request(app)
    .post(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${annaToken}`)
    .send({ body: 'Look at this', photoDataUrl: tinyPng });
  assert.equal(original.status, 201);
  const reply = await request(app)
    .post(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${benToken}`)
    .send({ body: 'Nice photo', replyToId: original.body.message.id });
  assert.equal(reply.status, 201);
  assert.equal(reply.body.message.replyTo.kind, 'photo');
  assert.equal(reply.body.message.replyTo.available, true);
});

test('a reply to a message in another conversation is refused', async () => {
  const other = await request(app)
    .post('/api/conversations/private')
    .set('Authorization', `Bearer ${annaToken}`)
    .send({ memberId: outsiderId });
  const otherConvId = other.body.conversation.id;
  const original = await request(app)
    .post(`/api/conversations/${otherConvId}/messages`)
    .set('Authorization', `Bearer ${annaToken}`)
    .send({ body: 'Not for Ben' });
  const reply = await request(app)
    .post(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${benToken}`)
    .send({ body: 'Sneaky', replyToId: original.body.message.id });
  assert.equal(reply.status, 400);
});

test('a reply to a nonexistent message is refused', async () => {
  const reply = await request(app)
    .post(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${benToken}`)
    .send({ body: 'Ghost', replyToId: 999999 });
  assert.equal(reply.status, 400);
});

test('a reply survives the original being deleted (quote marked unavailable)', async () => {
  const original = await request(app)
    .post(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${annaToken}`)
    .send({ body: 'Soon gone' });
  const reply = await request(app)
    .post(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${benToken}`)
    .send({ body: 'Still here', replyToId: original.body.message.id });
  const removed = await request(app)
    .delete(`/api/messages/${original.body.message.id}`)
    .set('Authorization', `Bearer ${adminToken}`);
  assert.equal(removed.status, 200);
  const list = await request(app)
    .get(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${benToken}`);
  const found = list.body.messages.find((m) => m.id === reply.body.message.id);
  assert.ok(found);
  // The reference stays so the reply can render "Message unavailable".
  assert.equal(found.replyToId, original.body.message.id);
  assert.equal(found.replyTo.available, false);
});

test('the author can delete their own text message', async () => {
  const sent = await request(app)
    .post(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${annaToken}`)
    .send({ body: 'Delete me' });
  const res = await request(app)
    .delete(`/api/messages/${sent.body.message.id}`)
    .set('Authorization', `Bearer ${annaToken}`);
  assert.equal(res.status, 200);
  assert.equal(res.body.removed, true);
  const list = await request(app)
    .get(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${benToken}`);
  assert.equal(list.body.messages.find((m) => m.id === sent.body.message.id), undefined);
});

test('the author can delete their own photo message, and the file is removed from disk', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const tinyPng =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const sent = await request(app)
    .post(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${annaToken}`)
    .send({ body: 'Photo to delete', photoDataUrl: tinyPng });
  assert.equal(sent.status, 201);
  const fileName = sent.body.message.photoUrl.split('/').pop();
  const res = await request(app)
    .delete(`/api/messages/${sent.body.message.id}`)
    .set('Authorization', `Bearer ${annaToken}`);
  assert.equal(res.status, 200);
  const list = await request(app)
    .get(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${benToken}`);
  assert.equal(list.body.messages.find((m) => m.id === sent.body.message.id), undefined);
  // Deleting the message now deletes its stored photo file too.
  assert.ok(!fs.existsSync(path.join(__dirname, '..', 'uploads', fileName)));
});

test('another regular member cannot delete someone else\'s message', async () => {
  const sent = await request(app)
    .post(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${annaToken}`)
    .send({ body: 'Not yours' });
  const res = await request(app)
    .delete(`/api/messages/${sent.body.message.id}`)
    .set('Authorization', `Bearer ${benToken}`);
  assert.equal(res.status, 403);
  const list = await request(app)
    .get(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${benToken}`);
  assert.ok(list.body.messages.find((m) => m.id === sent.body.message.id));
});

test('an admin can delete any message', async () => {
  const sent = await request(app)
    .post(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${annaToken}`)
    .send({ body: 'Admin will remove this' });
  const res = await request(app)
    .delete(`/api/messages/${sent.body.message.id}`)
    .set('Authorization', `Bearer ${adminToken}`);
  assert.equal(res.status, 200);
  const list = await request(app)
    .get(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${benToken}`);
  assert.equal(list.body.messages.find((m) => m.id === sent.body.message.id), undefined);
});

test('deleting a nonexistent or already-deleted message is 404', async () => {
  const missing = await request(app)
    .delete('/api/messages/999999')
    .set('Authorization', `Bearer ${annaToken}`);
  assert.equal(missing.status, 404);
  const sent = await request(app)
    .post(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${annaToken}`)
    .send({ body: 'Gone twice' });
  const first = await request(app)
    .delete(`/api/messages/${sent.body.message.id}`)
    .set('Authorization', `Bearer ${annaToken}`);
  assert.equal(first.status, 200);
  const second = await request(app)
    .delete(`/api/messages/${sent.body.message.id}`)
    .set('Authorization', `Bearer ${annaToken}`);
  assert.equal(second.status, 404);
});

test('a stranger to the conversation cannot delete its messages', async () => {
  const sent = await request(app)
    .post(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${annaToken}`)
    .send({ body: 'Private chat' });
  const res = await request(app)
    .delete(`/api/messages/${sent.body.message.id}`)
    .set('Authorization', `Bearer ${outsiderToken}`);
  assert.equal(res.status, 404);
  const list = await request(app)
    .get(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${benToken}`);
  assert.ok(list.body.messages.find((m) => m.id === sent.body.message.id));
});

test('a reply to a deleted message renders its quote as unavailable', async () => {
  const original = await request(app)
    .post(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${annaToken}`)
    .send({ body: 'Quoted then deleted' });
  const reply = await request(app)
    .post(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${benToken}`)
    .send({ body: 'Replying', replyToId: original.body.message.id });
  const removed = await request(app)
    .delete(`/api/messages/${original.body.message.id}`)
    .set('Authorization', `Bearer ${annaToken}`);
  assert.equal(removed.status, 200);
  const list = await request(app)
    .get(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${benToken}`);
  assert.equal(list.status, 200);
  const found = list.body.messages.find((m) => m.id === reply.body.message.id);
  assert.ok(found);
  assert.equal(found.replyToId, original.body.message.id);
  assert.equal(found.replyTo.available, false);
});

test('a chat past 200 messages returns the latest 200 in ascending order', async () => {
  // Fresh private chat so the count is exact.
  const created = await request(app)
    .post('/api/conversations/private')
    .set('Authorization', `Bearer ${benToken}`)
    .send({ memberId: outsiderId });
  assert.equal(created.status, 201);
  const convId = created.body.conversation.id;
  const sender = await pool.query("SELECT id FROM users WHERE login = 'ben'");
  const senderId = sender.rows[0].id;
  // 250 messages, one minute apart; the last three share a timestamp so
  // the id tiebreaker decides their order.
  await pool.query(
    `INSERT INTO messages (conversation_id, sender_id, sender_name, body, kind, created_at)
     SELECT $1, $2, 'Ben', 'msg ' || g, 'text',
            now() - interval '1 day' + (LEAST(g, 248) * interval '1 minute')
       FROM generate_series(1, 250) AS g`,
    [convId, senderId]
  );
  const list = await request(app)
    .get(`/api/conversations/${convId}/messages`)
    .set('Authorization', `Bearer ${benToken}`);
  assert.equal(list.status, 200);
  assert.equal(list.body.messages.length, 200);
  assert.equal(list.body.messages[0].body, 'msg 51');
  assert.equal(list.body.messages[199].body, 'msg 250');
  const ids = list.body.messages.map((m) => m.id);
  assert.deepEqual(ids, [...ids].sort((a, b) => a - b));
  // A brand-new message is included (and shaped in the send response),
  // pushing the oldest of the window out.
  const sent = await request(app)
    .post(`/api/conversations/${convId}/messages`)
    .set('Authorization', `Bearer ${benToken}`)
    .send({ body: 'brand new' });
  assert.equal(sent.status, 201);
  assert.equal(sent.body.message.body, 'brand new');
  const after = await request(app)
    .get(`/api/conversations/${convId}/messages`)
    .set('Authorization', `Bearer ${outsiderToken}`);
  assert.equal(after.body.messages.length, 200);
  assert.equal(after.body.messages[0].body, 'msg 52');
  assert.equal(after.body.messages[199].body, 'brand new');
});
