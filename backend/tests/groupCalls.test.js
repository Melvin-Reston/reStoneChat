const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { app, pool, resetDb, createUser, loginAs } = require('./helpers');

const PW = 'Pass1234';
let users = {};
let tokens = {};

test.before(async () => {
  await resetDb();
  await createUser({ login: 'admin', fullName: 'Admin', password: 'Admin1234', role: 'admin' });
  for (const name of ['anna', 'ben', 'cara', 'dan', 'eli', 'fay', 'gus', 'out']) {
    users[name] = await createUser({
      login: name,
      fullName: name[0].toUpperCase() + name.slice(1),
      password: PW,
    });
    tokens[name] = await loginAs(request(app), name, PW);
  }
});

test.after(async () => {
  await pool.end();
});

async function makeGroup(token, name, memberIds) {
  const res = await request(app)
    .post('/api/conversations')
    .set('Authorization', `Bearer ${token}`)
    .send({ name, memberIds });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.conversation;
}

async function startGroup(token, conversationId, kind = 'voice') {
  return request(app)
    .post('/api/group-calls')
    .set('Authorization', `Bearer ${token}`)
    .send({ conversationId, kind });
}

test('a group call starts ringing with every member invited except the starter', async () => {
  const conv = await makeGroup(tokens.anna, 'Trio', [users.ben.id, users.cara.id]);
  const res = await startGroup(tokens.anna, conv.id, 'video');
  assert.equal(res.status, 201);
  assert.equal(res.body.groupCall.status, 'ringing');
  assert.equal(res.body.groupCall.kind, 'video');
  assert.equal(res.body.groupCall.participants.length, 3);
  const starter = res.body.groupCall.participants.find((p) => p.user.id === users.anna.id);
  const ben = res.body.groupCall.participants.find((p) => p.user.id === users.ben.id);
  assert.equal(starter.status, 'joined');
  assert.equal(ben.status, 'invited');
  const incoming = await request(app)
    .get('/api/group-calls/incoming')
    .set('Authorization', `Bearer ${tokens.ben}`);
  assert.equal(incoming.body.groupCalls.length, 1);
  assert.equal(incoming.body.groupCalls[0].id, res.body.groupCall.id);
  // A non-member cannot read the call at all.
  const peek = await request(app)
    .get(`/api/group-calls/${res.body.groupCall.id}`)
    .set('Authorization', `Bearer ${tokens.out}`);
  assert.equal(peek.status, 404);
  await request(app)
    .post(`/api/group-calls/${res.body.groupCall.id}/end`)
    .set('Authorization', `Bearer ${tokens.anna}`);
});

test('group calls cannot start from a private chat or a group with more than 6 members', async () => {
  const priv = await request(app)
    .post('/api/conversations/private')
    .set('Authorization', `Bearer ${tokens.anna}`)
    .send({ memberId: users.ben.id });
  assert.equal(priv.status, 201);
  const bad = await startGroup(tokens.anna, priv.body.conversation.id, 'voice');
  assert.equal(bad.status, 400);

  const big = await makeGroup(tokens.anna, 'Big class', [
    users.ben.id,
    users.cara.id,
    users.dan.id,
    users.eli.id,
    users.fay.id,
    users.gus.id,
  ]);
  assert.equal(big.members.length, 7);
  const refused = await startGroup(tokens.anna, big.id, 'voice');
  assert.equal(refused.status, 400);
  assert.equal(refused.body.code, 'TOO_MANY_MEMBERS');
  assert.match(refused.body.error, /up to 6 people/);
});

test('a second active group call in the same conversation is refused', async () => {
  const conv = await makeGroup(tokens.anna, 'Duo', [users.ben.id]);
  const first = await startGroup(tokens.anna, conv.id, 'voice');
  assert.equal(first.status, 201);
  const second = await startGroup(tokens.anna, conv.id, 'voice');
  assert.equal(second.status, 400);
  assert.equal(second.body.code, 'CALL_ACTIVE');
  await request(app)
    .post(`/api/group-calls/${first.body.groupCall.id}/end`)
    .set('Authorization', `Bearer ${tokens.anna}`);
});

test('joining activates the call, declining marks one member declined, and addressed signals stay private', async () => {
  const conv = await makeGroup(tokens.anna, 'Signal group', [users.ben.id, users.cara.id]);
  const started = await startGroup(tokens.anna, conv.id, 'voice');
  const id = started.body.groupCall.id;

  const joined = await request(app)
    .post(`/api/group-calls/${id}/join`)
    .set('Authorization', `Bearer ${tokens.ben}`);
  assert.equal(joined.status, 200);
  assert.equal(joined.body.groupCall.status, 'active');
  assert.equal(
    joined.body.groupCall.participants.find((p) => p.user.id === users.ben.id).status,
    'joined'
  );

  const declined = await request(app)
    .post(`/api/group-calls/${id}/decline`)
    .set('Authorization', `Bearer ${tokens.cara}`);
  assert.equal(declined.status, 200);
  assert.equal(
    declined.body.groupCall.participants.find((p) => p.user.id === users.cara.id).status,
    'declined'
  );

  // An invited-but-not-joined member cannot send signals.
  const early = await request(app)
    .post(`/api/group-calls/${id}/signals`)
    .set('Authorization', `Bearer ${tokens.cara}`)
    .send({ kind: 'offer', payload: { sdp: 'x' } });
  assert.equal(early.status, 400);

  // Addressed offer: Anna -> Ben. Ben reads it; Cara (a participant) cannot.
  const offer = await request(app)
    .post(`/api/group-calls/${id}/signals`)
    .set('Authorization', `Bearer ${tokens.anna}`)
    .send({ kind: 'offer', payload: { sdp: 'fake-offer' }, recipientId: users.ben.id });
  assert.equal(offer.status, 201);
  const benPoll = await request(app)
    .get(`/api/group-calls/${id}/signals?after=0`)
    .set('Authorization', `Bearer ${tokens.ben}`);
  assert.equal(benPoll.body.signals.length, 1);
  assert.equal(benPoll.body.signals[0].kind, 'offer');
  assert.equal(benPoll.body.signals[0].recipientId, users.ben.id);
  const caraPoll = await request(app)
    .get(`/api/group-calls/${id}/signals?after=0`)
    .set('Authorization', `Bearer ${tokens.cara}`);
  assert.equal(caraPoll.body.signals.length, 0);
  // A non-participant gets nothing at all.
  const outPoll = await request(app)
    .get(`/api/group-calls/${id}/signals?after=0`)
    .set('Authorization', `Bearer ${tokens.out}`);
  assert.equal(outPoll.status, 404);

  const answer = await request(app)
    .post(`/api/group-calls/${id}/signals`)
    .set('Authorization', `Bearer ${tokens.ben}`)
    .send({ kind: 'answer', payload: { sdp: 'fake-answer' }, recipientId: users.anna.id });
  assert.equal(answer.status, 201);
  const annaPoll = await request(app)
    .get(`/api/group-calls/${id}/signals?after=0`)
    .set('Authorization', `Bearer ${tokens.anna}`);
  assert.equal(annaPoll.body.signals.length, 2);
  assert.equal(annaPoll.body.signals[1].kind, 'answer');

  await request(app)
    .post(`/api/group-calls/${id}/end`)
    .set('Authorization', `Bearer ${tokens.anna}`);
});

test('leaving removes only that member; the call ends when the last one leaves', async () => {
  const conv = await makeGroup(tokens.anna, 'Leavers', [users.ben.id, users.cara.id]);
  const started = await startGroup(tokens.anna, conv.id, 'voice');
  const id = started.body.groupCall.id;
  await request(app).post(`/api/group-calls/${id}/join`).set('Authorization', `Bearer ${tokens.ben}`);
  await request(app).post(`/api/group-calls/${id}/join`).set('Authorization', `Bearer ${tokens.cara}`);

  const left = await request(app)
    .post(`/api/group-calls/${id}/leave`)
    .set('Authorization', `Bearer ${tokens.ben}`);
  assert.equal(left.status, 200);
  assert.equal(left.body.groupCall.status, 'active');
  assert.equal(
    left.body.groupCall.participants.find((p) => p.user.id === users.ben.id).status,
    'left'
  );

  await request(app).post(`/api/group-calls/${id}/leave`).set('Authorization', `Bearer ${tokens.cara}`);
  const after = await request(app)
    .get(`/api/group-calls/${id}`)
    .set('Authorization', `Bearer ${tokens.anna}`);
  // Anna is the only joined member left; when she leaves the call ends.
  assert.equal(after.body.groupCall.status, 'active');
  const annaLeft = await request(app)
    .post(`/api/group-calls/${id}/leave`)
    .set('Authorization', `Bearer ${tokens.anna}`);
  assert.equal(annaLeft.body.groupCall.status, 'ended');
});

test('only the starter can end a call for everyone', async () => {
  const conv = await makeGroup(tokens.anna, 'Enders', [users.ben.id]);
  const started = await startGroup(tokens.anna, conv.id, 'voice');
  const id = started.body.groupCall.id;
  const wrong = await request(app)
    .post(`/api/group-calls/${id}/end`)
    .set('Authorization', `Bearer ${tokens.ben}`);
  assert.equal(wrong.status, 403);
  const ended = await request(app)
    .post(`/api/group-calls/${id}/end`)
    .set('Authorization', `Bearer ${tokens.anna}`);
  assert.equal(ended.body.groupCall.status, 'ended');
});

test('a ringing group call older than 60 seconds becomes missed', async () => {
  const conv = await makeGroup(tokens.anna, 'No answer', [users.ben.id]);
  const started = await startGroup(tokens.anna, conv.id, 'voice');
  const id = started.body.groupCall.id;
  await pool.query("UPDATE group_calls SET created_at = now() - interval '61 seconds' WHERE id = $1", [id]);
  const incoming = await request(app)
    .get('/api/group-calls/incoming')
    .set('Authorization', `Bearer ${tokens.ben}`);
  assert.equal(incoming.body.groupCalls.length, 0);
  const fetched = await request(app)
    .get(`/api/group-calls/${id}`)
    .set('Authorization', `Bearer ${tokens.anna}`);
  assert.equal(fetched.body.groupCall.status, 'missed');
});

test('a member on a live 1-to-1 call cannot start or join a group call', async () => {
  const conv = await makeGroup(tokens.anna, 'Busy group', [users.ben.id, users.cara.id]);
  const oneToOne = await request(app)
    .post('/api/calls')
    .set('Authorization', `Bearer ${tokens.anna}`)
    .send({ calleeId: users.ben.id, kind: 'voice' });
  assert.equal(oneToOne.status, 201);
  const refused = await startGroup(tokens.anna, conv.id, 'voice');
  assert.equal(refused.status, 400);
  assert.equal(refused.body.code, 'BUSY');
  await request(app)
    .post(`/api/calls/${oneToOne.body.call.id}/end`)
    .set('Authorization', `Bearer ${tokens.anna}`);
});

test('a 6-member group call can have all 6 joined, and 1-to-1 calls still work afterwards', async () => {
  const conv = await makeGroup(tokens.anna, 'Six', [
    users.ben.id,
    users.cara.id,
    users.dan.id,
    users.eli.id,
    users.fay.id,
  ]);
  const started = await startGroup(tokens.anna, conv.id, 'video');
  const id = started.body.groupCall.id;
  for (const name of ['ben', 'cara', 'dan', 'eli', 'fay']) {
    const joined = await request(app)
      .post(`/api/group-calls/${id}/join`)
      .set('Authorization', `Bearer ${tokens[name]}`);
    assert.equal(joined.status, 200);
  }
  const state = await request(app)
    .get(`/api/group-calls/${id}`)
    .set('Authorization', `Bearer ${tokens.anna}`);
  assert.equal(
    state.body.groupCall.participants.filter((p) => p.status === 'joined').length,
    6
  );
  await request(app).post(`/api/group-calls/${id}/end`).set('Authorization', `Bearer ${tokens.anna}`);

  const oneToOne = await request(app)
    .post('/api/calls')
    .set('Authorization', `Bearer ${tokens.anna}`)
    .send({ calleeId: users.ben.id, kind: 'voice' });
  assert.equal(oneToOne.status, 201);
  await request(app)
    .post(`/api/calls/${oneToOne.body.call.id}/end`)
    .set('Authorization', `Bearer ${tokens.anna}`);
});
