const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { app, pool, resetDb, createUser, loginAs } = require('./helpers');

let adminToken;
let memberToken;

test.before(async () => {
  await resetDb();
  await createUser({ login: 'admin', fullName: 'Admin', password: 'Admin1234', role: 'admin' });
  await createUser({ login: 'member1', fullName: 'Member One', password: 'Member123' });
  adminToken = await loginAs(request(app), 'admin', 'Admin1234');
  memberToken = await loginAs(request(app), 'member1', 'Member123');
});

test.after(async () => {
  await pool.end();
});

test('admin creates a member account', async () => {
  const res = await request(app)
    .post('/api/members')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ login: 'member2', fullName: 'Member Two', password: 'Member123' });
  assert.equal(res.status, 201);
  assert.equal(res.body.member.fullName, 'Member Two');
  const signin = await request(app)
    .post('/api/auth/login')
    .send({ login: 'member2', password: 'Member123' });
  assert.equal(signin.status, 200);
});

test('a plain member cannot create accounts', async () => {
  const res = await request(app)
    .post('/api/members')
    .set('Authorization', `Bearer ${memberToken}`)
    .send({ login: 'nope1', fullName: 'Nope One', password: 'Nope1234' });
  assert.equal(res.status, 403);
});

test('weak passwords are refused', async () => {
  const res = await request(app)
    .post('/api/members')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ login: 'weak1', fullName: 'Weak One', password: 'short' });
  assert.equal(res.status, 400);
});

test('admin can disable and re-enable a member', async () => {
  const created = await request(app)
    .post('/api/members')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ login: 'member3', fullName: 'Member Three', password: 'Member123' });
  const id = created.body.member.id;
  const disabled = await request(app)
    .post(`/api/members/${id}/disable`)
    .set('Authorization', `Bearer ${adminToken}`);
  assert.equal(disabled.body.member.status, 'disabled');
  const signin = await request(app)
    .post('/api/auth/login')
    .send({ login: 'member3', password: 'Member123' });
  assert.equal(signin.status, 401);
  const enabled = await request(app)
    .post(`/api/members/${id}/enable`)
    .set('Authorization', `Bearer ${adminToken}`);
  assert.equal(enabled.body.member.status, 'active');
});

test('admin cannot disable their own account', async () => {
  const me = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${adminToken}`);
  const res = await request(app)
    .post(`/api/members/${me.body.user.id}/disable`)
    .set('Authorization', `Bearer ${adminToken}`);
  assert.equal(res.status, 403);
});
