// Web Push: subscription endpoints and dispatch. The real push sender
// is stubbed, so no push service is ever called from tests.
const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { app, pool, resetDb, createUser, loginAs } = require('./helpers');
const { setPushSenderForTests } = require('../src/utils/push');

let annaToken;
let benToken;
let benId;
let conversationId;
let sent = [];
let senderBehaviour = null;

function subscription(endpoint) {
  return {
    subscription: {
      endpoint,
      keys: { p256dh: 'test-p256dh-key', auth: 'test-auth-key' },
    },
    userAgent: 'test-agent',
  };
}

async function waitForSent(count) {
  for (let i = 0; i < 100 && sent.length < count; i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return sent;
}

test.before(async () => {
  setPushSenderForTests(async (sub, body, options) => {
    if (senderBehaviour) return senderBehaviour(sub, body, options);
    sent.push({ endpoint: sub.endpoint, payload: JSON.parse(body), options });
  });
  await resetDb();
  await createUser({ login: 'anna', fullName: 'Anna', password: 'Anna1234' });
  const ben = await createUser({ login: 'ben', fullName: 'Ben', password: 'Ben12345' });
  benId = ben.id;
  annaToken = await loginAs(request(app), 'anna', 'Anna1234');
  benToken = await loginAs(request(app), 'ben', 'Ben12345');
  const created = await request(app)
    .post('/api/conversations/private')
    .set('Authorization', `Bearer ${annaToken}`)
    .send({ memberId: ben.id });
  conversationId = created.body.conversation.id;
});

test.after(async () => {
  setPushSenderForTests(null);
  await pool.end();
});

test('public key needs sign-in, is stable, and never leaks the private key', async () => {
  const anon = await request(app).get('/api/push/public-key');
  assert.equal(anon.status, 401);
  const first = await request(app)
    .get('/api/push/public-key')
    .set('Authorization', `Bearer ${annaToken}`);
  assert.equal(first.status, 200);
  assert.ok(first.body.publicKey.length > 40);
  assert.equal(first.body.privateKey, undefined);
  const second = await request(app)
    .get('/api/push/public-key')
    .set('Authorization', `Bearer ${benToken}`);
  assert.equal(second.body.publicKey, first.body.publicKey);
});

test('subscribe validates, stores, and transfers ownership on a shared device', async () => {
  const bad = await request(app)
    .post('/api/push/subscriptions')
    .set('Authorization', `Bearer ${benToken}`)
    .send({ subscription: { endpoint: 'http://insecure.example/x', keys: {} } });
  assert.equal(bad.status, 400);

  const endpoint = 'https://push.example.test/ben-device';
  const ok = await request(app)
    .post('/api/push/subscriptions')
    .set('Authorization', `Bearer ${benToken}`)
    .send(subscription(endpoint));
  assert.equal(ok.status, 201);

  // Same device signs in as Anna and re-registers: ownership moves.
  const moved = await request(app)
    .post('/api/push/subscriptions')
    .set('Authorization', `Bearer ${annaToken}`)
    .send(subscription(endpoint));
  assert.equal(moved.status, 201);
  const rows = await pool.query(
    'SELECT user_id FROM push_subscriptions WHERE endpoint = $1',
    [endpoint]
  );
  assert.equal(rows.rows.length, 1);
  assert.notEqual(rows.rows[0].user_id, benId);

  // Move it back to Ben for the dispatch tests.
  await request(app)
    .post('/api/push/subscriptions')
    .set('Authorization', `Bearer ${benToken}`)
    .send(subscription(endpoint));
});

test('a new message pushes to the other participant only', async () => {
  sent = [];
  const res = await request(app)
    .post(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${annaToken}`)
    .send({ body: 'Hello Ben, dinner at 7?' });
  assert.equal(res.status, 201);
  await waitForSent(1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].endpoint, 'https://push.example.test/ben-device');
  assert.equal(sent[0].payload.title, 'Anna');
  assert.equal(sent[0].payload.body, 'Hello Ben, dinner at 7?');
  assert.equal(sent[0].payload.url, `/?chat=${conversationId}`);
  assert.equal(sent[0].payload.conversationId, conversationId);
  assert.ok(sent[0].options.vapidDetails.publicKey);
});

test('message alerts off stops pushes; turning back on resumes them', async () => {
  const off = await request(app)
    .patch('/api/members/me')
    .set('Authorization', `Bearer ${benToken}`)
    .send({ messageAlertsEnabled: false });
  assert.equal(off.status, 200);
  assert.equal(off.body.user.messageAlertsEnabled, false);

  sent = [];
  await request(app)
    .post(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${annaToken}`)
    .send({ body: 'Are you there?' });
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(sent.length, 0);

  const on = await request(app)
    .patch('/api/members/me')
    .set('Authorization', `Bearer ${benToken}`)
    .send({ messageAlertsEnabled: true });
  assert.equal(on.body.user.messageAlertsEnabled, true);
});

test('photo messages push as "sent a photo", group chats name the group', async () => {
  const group = await request(app)
    .post('/api/conversations')
    .set('Authorization', `Bearer ${annaToken}`)
    .send({ name: 'Family', memberIds: [benId] });
  assert.equal(group.status, 201);
  const groupId = group.body.conversation.id;

  sent = [];
  // 1x1 transparent PNG.
  const png =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=';
  const res = await request(app)
    .post(`/api/conversations/${groupId}/messages`)
    .set('Authorization', `Bearer ${annaToken}`)
    .send({ photoDataUrl: png });
  assert.equal(res.status, 201);
  await waitForSent(1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].payload.title, 'Family');
  assert.equal(sent[0].payload.body, 'Anna sent a photo');
});

test('a push failure never fails the message, and 410 forgets the subscription', async () => {
  senderBehaviour = async () => {
    const error = new Error('push service down');
    error.statusCode = 500;
    throw error;
  };
  const res = await request(app)
    .post(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${annaToken}`)
    .send({ body: 'Still sends' });
  assert.equal(res.status, 201);
  await new Promise((resolve) => setTimeout(resolve, 300));

  senderBehaviour = async () => {
    const error = new Error('gone');
    error.statusCode = 410;
    throw error;
  };
  await request(app)
    .post(`/api/conversations/${conversationId}/messages`)
    .set('Authorization', `Bearer ${annaToken}`)
    .send({ body: 'Anyone home?' });
  await new Promise((resolve) => setTimeout(resolve, 300));
  senderBehaviour = null;
  const rows = await pool.query(
    "SELECT 1 FROM push_subscriptions WHERE endpoint = 'https://push.example.test/ben-device'"
  );
  assert.equal(rows.rows.length, 0);
});

test('incoming calls push with high urgency and a short TTL', async () => {
  await request(app)
    .post('/api/push/subscriptions')
    .set('Authorization', `Bearer ${benToken}`)
    .send(subscription('https://push.example.test/ben-device'));
  sent = [];
  const res = await request(app)
    .post('/api/calls')
    .set('Authorization', `Bearer ${annaToken}`)
    .send({ calleeId: benId, kind: 'voice', conversationId });
  assert.equal(res.status, 201);
  await waitForSent(1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].payload.type, 'call');
  assert.match(sent[0].payload.body, /Incoming voice call from Anna/);
  assert.equal(sent[0].options.urgency, 'high');
  assert.equal(sent[0].options.TTL, 60);
  await request(app)
    .post(`/api/calls/${res.body.call.id}/end`)
    .set('Authorization', `Bearer ${annaToken}`)
    .send({});
});

test('test push goes to my own devices; unsubscribe removes only mine', async () => {
  sent = [];
  const res = await request(app)
    .post('/api/push/test')
    .set('Authorization', `Bearer ${benToken}`)
    .send({});
  assert.equal(res.status, 200);
  assert.equal(res.body.sent, 1);
  assert.equal(sent[0].payload.type, 'test');

  // Anna cannot delete Ben's subscription.
  await request(app)
    .delete('/api/push/subscriptions')
    .set('Authorization', `Bearer ${annaToken}`)
    .send({ endpoint: 'https://push.example.test/ben-device' });
  let rows = await pool.query('SELECT 1 FROM push_subscriptions');
  assert.equal(rows.rows.length, 1);

  await request(app)
    .delete('/api/push/subscriptions')
    .set('Authorization', `Bearer ${benToken}`)
    .send({ endpoint: 'https://push.example.test/ben-device' });
  rows = await pool.query('SELECT 1 FROM push_subscriptions');
  assert.equal(rows.rows.length, 0);
});
