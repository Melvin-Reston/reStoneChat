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

test('health is ok', async () => {
  const res = await request(app).get('/api/health');
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'ok');
});

test('login succeeds with the right password and returns a token', async () => {
  const res = await request(app).post('/api/auth/login').send({ login: 'member1', password: 'Member123' });
  assert.equal(res.status, 200);
  assert.ok(res.body.token);
  assert.equal(res.body.user.login, 'member1');
});

test('login fails with a wrong password', async () => {
  const res = await request(app).post('/api/auth/login').send({ login: 'member1', password: 'Wrong1234' });
  assert.equal(res.status, 401);
});

test('protected routes need a token', async () => {
  const res = await request(app).get('/api/members');
  assert.equal(res.status, 401);
});

test('disabled accounts cannot sign in', async () => {
  const adminToken = await loginAs(request(app), 'admin', 'Admin1234');
  await createUser({ login: 'off1', fullName: 'Off One', password: 'Off12345', status: 'disabled' });
  const res = await request(app).post('/api/auth/login').send({ login: 'off1', password: 'Off12345' });
  assert.equal(res.status, 401);
  void adminToken;
});

test('change password signs out old tokens', async () => {
  const token = await loginAs(request(app), 'member1', 'Member123');
  const res = await request(app)
    .post('/api/auth/change-password')
    .set('Authorization', `Bearer ${token}`)
    .send({ currentPassword: 'Member123', newPassword: 'Newpass123' });
  assert.equal(res.status, 200);
  assert.ok(res.body.token);
  const old = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`);
  assert.equal(old.status, 401);
});
