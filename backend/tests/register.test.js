const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { app, pool, resetDb, createUser, loginAs } = require('./helpers');

test.before(async () => {
  await resetDb();
  await createUser({ login: 'admin', fullName: 'Admin', password: 'Admin1234', role: 'admin' });
  await createUser({ login: 'member1', fullName: 'Member One', password: 'Member123' });
});

test.after(async () => {
  await pool.end();
});

test('anyone can create their own account and sign straight in', async () => {
  const res = await request(app).post('/api/auth/register').send({
    login: 'newmember',
    fullName: 'New Member',
    password: 'Newpass123',
    confirmPassword: 'Newpass123',
  });
  assert.equal(res.status, 201);
  assert.ok(res.body.token);
  assert.equal(res.body.user.login, 'newmember');
  const me = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${res.body.token}`);
  assert.equal(me.status, 200);
});

test('duplicate logins are rejected', async () => {
  await request(app).post('/api/auth/register').send({
    login: 'taken1',
    fullName: 'Taken One',
    password: 'Taken1234',
    confirmPassword: 'Taken1234',
  });
  const res = await request(app).post('/api/auth/register').send({
    login: 'taken1',
    fullName: 'Taken Two',
    password: 'Taken1234',
    confirmPassword: 'Taken1234',
  });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /already taken/);
});

test('weak passwords are rejected on registration', async () => {
  const res = await request(app).post('/api/auth/register').send({
    login: 'weakreg',
    fullName: 'Weak Reg',
    password: 'short',
    confirmPassword: 'short',
  });
  assert.equal(res.status, 400);
});

test('mismatched passwords are rejected on registration', async () => {
  const res = await request(app).post('/api/auth/register').send({
    login: 'mismatch1',
    fullName: 'Mismatch One',
    password: 'Mismatch123',
    confirmPassword: 'Mismatch124',
  });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /do not match/);
});

test('a newly registered member sees no chats and no other members', async () => {
  const res = await request(app).post('/api/auth/register').send({
    login: 'lonely1',
    fullName: 'Lonely One',
    password: 'Lonely123',
    confirmPassword: 'Lonely123',
  });
  const token = res.body.token;
  const chats = await request(app).get('/api/conversations').set('Authorization', `Bearer ${token}`);
  assert.deepEqual(chats.body.conversations, []);
  const members = await request(app).get('/api/members').set('Authorization', `Bearer ${token}`);
  assert.deepEqual(
    members.body.members.map((m) => m.login),
    ['lonely1']
  );
});

test('member list shows only people shared in a conversation, admin sees all', async () => {
  const anna = await createUser({ login: 'anna2', fullName: 'Anna Two', password: 'Anna1234' });
  const ben = await createUser({ login: 'ben2', fullName: 'Ben Two', password: 'Ben12345' });
  await createUser({ login: 'carl2', fullName: 'Carl Two', password: 'Carl1234' });
  const annaToken = await loginAs(request(app), 'anna2', 'Anna1234');
  await request(app)
    .post('/api/conversations')
    .set('Authorization', `Bearer ${annaToken}`)
    .send({ name: 'Pair', memberIds: [ben.id] });
  const annaList = await request(app).get('/api/members').set('Authorization', `Bearer ${annaToken}`);
  assert.deepEqual(
    annaList.body.members.map((m) => m.login).sort(),
    ['anna2', 'ben2']
  );
  const adminToken = await loginAs(request(app), 'admin', 'Admin1234');
  const adminList = await request(app).get('/api/members').set('Authorization', `Bearer ${adminToken}`);
  assert.ok(adminList.body.members.some((m) => m.login === 'carl2'));
});

test('member search finds people by name or login, but needs 2 characters', async () => {
  const short = await request(app)
    .get('/api/members/search?q=a')
    .set('Authorization', `Bearer ${await loginAs(request(app), 'member1', 'Member123')}`);
  assert.deepEqual(short.body.members, []);
  const found = await request(app)
    .get('/api/members/search?q=member')
    .set('Authorization', `Bearer ${await loginAs(request(app), 'admin', 'Admin1234')}`);
  assert.ok(found.body.members.some((m) => m.login === 'member1'));
  assert.ok(!found.body.members.some((m) => m.login === 'admin'));
});

test('login still works for existing accounts after registration opens', async () => {
  const res = await request(app)
    .post('/api/auth/login')
    .send({ login: 'member1', password: 'Member123' });
  assert.equal(res.status, 200);
  assert.ok(res.body.token);
});
