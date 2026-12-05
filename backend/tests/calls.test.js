const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { app, pool, resetDb, createUser, loginAs } = require('./helpers');

let caller;
let callee;
let outsider;
let callerToken;
let calleeToken;
let outsiderToken;

test.before(async () => {
  await resetDb();
  await createUser({ login: 'admin', fullName: 'Admin', password: 'Admin1234', role: 'admin' });
  caller = await createUser({ login: 'caller', fullName: 'Caller', password: 'Caller123' });
  callee = await createUser({ login: 'callee', fullName: 'Callee', password: 'Callee123' });
  outsider = await createUser({ login: 'outsider2', fullName: 'Outsider Two', password: 'Out12345' });
  callerToken = await loginAs(request(app), 'caller', 'Caller123');
  calleeToken = await loginAs(request(app), 'callee', 'Callee123');
  outsiderToken = await loginAs(request(app), 'outsider2', 'Out12345');
  void outsider;
});

test.after(async () => {
  await pool.end();
});

async function startCall(token, body) {
  return request(app).post('/api/calls').set('Authorization', `Bearer ${token}`).send(body);
}

test('a 1-to-1 call starts ringing for the callee', async () => {
  const res = await startCall(callerToken, { calleeId: callee.id, kind: 'voice' });
  assert.equal(res.status, 201);
  assert.equal(res.body.call.status, 'ringing');
  assert.equal(res.body.call.kind, 'voice');
  const incoming = await request(app)
    .get('/api/calls/incoming')
    .set('Authorization', `Bearer ${calleeToken}`);
  assert.equal(incoming.body.calls.length, 1);
  assert.equal(incoming.body.calls[0].id, res.body.call.id);
  // Clean up so later tests are not busy-blocked.
  await request(app).post(`/api/calls/${res.body.call.id}/end`).set('Authorization', `Bearer ${callerToken}`);
});

test('the callee can accept, then signals flow both ways', async () => {
  const started = await startCall(callerToken, { calleeId: callee.id, kind: 'video' });
  const id = started.body.call.id;
  const accepted = await request(app)
    .post(`/api/calls/${id}/accept`)
    .set('Authorization', `Bearer ${calleeToken}`);
  assert.equal(accepted.body.call.status, 'accepted');
  const offer = await request(app)
    .post(`/api/calls/${id}/signals`)
    .set('Authorization', `Bearer ${callerToken}`)
    .send({ kind: 'offer', payload: { sdp: 'fake-offer' } });
  assert.equal(offer.status, 201);
  const answer = await request(app)
    .post(`/api/calls/${id}/signals`)
    .set('Authorization', `Bearer ${calleeToken}`)
    .send({ kind: 'answer', payload: { sdp: 'fake-answer' } });
  assert.equal(answer.status, 201);
  const ice = await request(app)
    .post(`/api/calls/${id}/signals`)
    .set('Authorization', `Bearer ${callerToken}`)
    .send({ kind: 'ice-candidate', payload: { candidate: 'candidate:1' } });
  assert.equal(ice.status, 201);
  const polled = await request(app)
    .get(`/api/calls/${id}/signals?after=0`)
    .set('Authorization', `Bearer ${calleeToken}`);
  assert.equal(polled.body.signals.length, 3);
  assert.deepEqual(
    polled.body.signals.map((s) => s.kind),
    ['offer', 'answer', 'ice-candidate']
  );
  const ended = await request(app).post(`/api/calls/${id}/end`).set('Authorization', `Bearer ${calleeToken}`);
  assert.equal(ended.body.call.status, 'ended');
});

test('the callee can decline a ringing call', async () => {
  const started = await startCall(callerToken, { calleeId: callee.id, kind: 'voice' });
  const res = await request(app)
    .post(`/api/calls/${started.body.call.id}/decline`)
    .set('Authorization', `Bearer ${calleeToken}`);
  assert.equal(res.body.call.status, 'declined');
});

test('a ringing call older than 60 seconds becomes missed on poll', async () => {
  const started = await startCall(callerToken, { calleeId: callee.id, kind: 'voice' });
  const id = started.body.call.id;
  await pool.query("UPDATE calls SET created_at = now() - interval '61 seconds' WHERE id = $1", [id]);
  const incoming = await request(app)
    .get('/api/calls/incoming')
    .set('Authorization', `Bearer ${calleeToken}`);
  assert.equal(incoming.body.calls.length, 0);
  const fetched = await request(app).get(`/api/calls/${id}`).set('Authorization', `Bearer ${callerToken}`);
  assert.equal(fetched.body.call.status, 'missed');
});

test('a non-participant cannot read a call or its signals', async () => {
  const started = await startCall(callerToken, { calleeId: callee.id, kind: 'voice' });
  const id = started.body.call.id;
  const fetched = await request(app).get(`/api/calls/${id}`).set('Authorization', `Bearer ${outsiderToken}`);
  assert.equal(fetched.status, 404);
  const signals = await request(app)
    .get(`/api/calls/${id}/signals`)
    .set('Authorization', `Bearer ${outsiderToken}`);
  assert.equal(signals.status, 404);
  const sent = await request(app)
    .post(`/api/calls/${id}/signals`)
    .set('Authorization', `Bearer ${outsiderToken}`)
    .send({ kind: 'offer', payload: { sdp: 'x' } });
  assert.equal(sent.status, 404);
  await request(app).post(`/api/calls/${id}/end`).set('Authorization', `Bearer ${callerToken}`);
});

test('only the callee can accept, and a second live call is refused as busy', async () => {
  const started = await startCall(callerToken, { calleeId: callee.id, kind: 'voice' });
  const id = started.body.call.id;
  const wrong = await request(app)
    .post(`/api/calls/${id}/accept`)
    .set('Authorization', `Bearer ${callerToken}`);
  assert.equal(wrong.status, 403);
  const busy = await startCall(callerToken, { calleeId: callee.id, kind: 'voice' });
  assert.equal(busy.status, 400);
  await request(app).post(`/api/calls/${id}/decline`).set('Authorization', `Bearer ${calleeToken}`);
});

test('calls cannot start with yourself or an unknown member', async () => {
  const self = await startCall(callerToken, { calleeId: caller.id, kind: 'voice' });
  assert.equal(self.status, 400);
  const unknown = await startCall(callerToken, { calleeId: 99999, kind: 'voice' });
  assert.equal(unknown.status, 400);
});

test('a call from a private chat requires that private chat', async () => {
  const priv = await request(app)
    .post('/api/conversations/private')
    .set('Authorization', `Bearer ${callerToken}`)
    .send({ memberId: callee.id });
  assert.equal(priv.status, 201);
  const ok = await startCall(callerToken, {
    calleeId: callee.id,
    kind: 'voice',
    conversationId: priv.body.conversation.id,
  });
  assert.equal(ok.status, 201);
  await request(app).post(`/api/calls/${ok.body.call.id}/end`).set('Authorization', `Bearer ${callerToken}`);
  const wrong = await startCall(callerToken, {
    calleeId: outsider.id,
    kind: 'voice',
    conversationId: priv.body.conversation.id,
  });
  assert.equal(wrong.status, 400);
});

test('call history lists my calls newest first', async () => {
  const started = await startCall(callerToken, { calleeId: callee.id, kind: 'voice' });
  await request(app).post(`/api/calls/${started.body.call.id}/end`).set('Authorization', `Bearer ${callerToken}`);
  const history = await request(app).get('/api/calls').set('Authorization', `Bearer ${calleeToken}`);
  assert.ok(history.body.calls.length >= 1);
  assert.equal(history.body.calls[0].other.login, 'caller');
});
