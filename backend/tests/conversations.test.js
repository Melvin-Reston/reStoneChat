const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { app, pool, resetDb, createUser, loginAs } = require('./helpers');

let adminToken;
let memberA;
let memberB;
let outsiderToken;

test.before(async () => {
  await resetDb();
  await createUser({ login: 'admin', fullName: 'Admin', password: 'Admin1234', role: 'admin' });
  memberA = await createUser({ login: 'anna', fullName: 'Anna', password: 'Anna1234' });
  memberB = await createUser({ login: 'ben', fullName: 'Ben', password: 'Ben12345' });
  const outsider = await createUser({ login: 'outsider', fullName: 'Outsider', password: 'Out12345' });
  void outsider;
  adminToken = await loginAs(request(app), 'admin', 'Admin1234');
  outsiderToken = await loginAs(request(app), 'outsider', 'Out12345');
  void adminToken;
});

test.after(async () => {
  await pool.end();
});

async function tokenFor(login, password) {
  return loginAs(request(app), login, password);
}

test('a member can create a group chat with members', async () => {
  const token = await tokenFor('anna', 'Anna1234');
  const res = await request(app)
    .post('/api/conversations')
    .set('Authorization', `Bearer ${token}`)
    .send({ name: 'Weekend Plans', memberIds: [memberB.id] });
  assert.equal(res.status, 201);
  assert.equal(res.body.conversation.kind, 'group');
  assert.equal(res.body.conversation.members.length, 2);
});

test('a group needs a name and at least one other member', async () => {
  const token = await tokenFor('anna', 'Anna1234');
  const res = await request(app)
    .post('/api/conversations')
    .set('Authorization', `Bearer ${token}`)
    .send({ name: '', memberIds: [] });
  assert.equal(res.status, 400);
});

test('private chat creation reuses the existing private chat', async () => {
  const token = await tokenFor('anna', 'Anna1234');
  const first = await request(app)
    .post('/api/conversations/private')
    .set('Authorization', `Bearer ${token}`)
    .send({ memberId: memberB.id });
  const second = await request(app)
    .post('/api/conversations/private')
    .set('Authorization', `Bearer ${token}`)
    .send({ memberId: memberB.id });
  assert.equal(first.status, 201);
  assert.equal(second.status, 200);
  assert.equal(first.body.conversation.id, second.body.conversation.id);
  assert.equal(first.body.conversation.kind, 'private');
});

test('list tabs filter groups and private chats', async () => {
  const token = await tokenFor('anna', 'Anna1234');
  await request(app)
    .post('/api/conversations')
    .set('Authorization', `Bearer ${token}`)
    .send({ name: 'Filter Group', memberIds: [memberB.id] });
  const groups = await request(app)
    .get('/api/conversations?tab=groups')
    .set('Authorization', `Bearer ${token}`);
  assert.ok(groups.body.conversations.every((c) => c.kind === 'group'));
  assert.ok(groups.body.conversations.length >= 1);
  const privates = await request(app)
    .get('/api/conversations?tab=private')
    .set('Authorization', `Bearer ${token}`);
  assert.ok(privates.body.conversations.every((c) => c.kind === 'private'));
});

test('search finds a chat by name', async () => {
  const token = await tokenFor('anna', 'Anna1234');
  const res = await request(app)
    .get('/api/conversations?search=Filter%20Group')
    .set('Authorization', `Bearer ${token}`);
  assert.ok(res.body.conversations.some((c) => c.name === 'Filter Group'));
});

test('a member cannot open a chat they are not in', async () => {
  const token = await tokenFor('anna', 'Anna1234');
  const created = await request(app)
    .post('/api/conversations')
    .set('Authorization', `Bearer ${token}`)
    .send({ name: 'Closed Group', memberIds: [memberB.id] });
  const res = await request(app)
    .get(`/api/conversations/${created.body.conversation.id}`)
    .set('Authorization', `Bearer ${outsiderToken}`);
  assert.equal(res.status, 404);
});

test('members can be added to a group, but not to a private chat', async () => {
  const token = await tokenFor('anna', 'Anna1234');
  const group = await request(app)
    .post('/api/conversations')
    .set('Authorization', `Bearer ${token}`)
    .send({ name: 'Add Test', memberIds: [memberB.id] });
  const extra = await createUser({ login: 'extra', fullName: 'Extra', password: 'Extra123' });
  const added = await request(app)
    .post(`/api/conversations/${group.body.conversation.id}/members`)
    .set('Authorization', `Bearer ${token}`)
    .send({ memberIds: [extra.id] });
  assert.equal(added.status, 200);
  assert.equal(added.body.conversation.members.length, 3);
  const priv = await request(app)
    .post('/api/conversations/private')
    .set('Authorization', `Bearer ${token}`)
    .send({ memberId: memberB.id });
  const bad = await request(app)
    .post(`/api/conversations/${priv.body.conversation.id}/members`)
    .set('Authorization', `Bearer ${token}`)
    .send({ memberIds: [extra.id] });
  assert.equal(bad.status, 400);
});

test('duplicate group names are refused (exact, case, and whitespace), archived names may be reused', async () => {
  const token = await tokenFor('anna', 'Anna1234');
  const admin = await tokenFor('admin', 'Admin1234');
  const base = await request(app)
    .post('/api/conversations')
    .set('Authorization', `Bearer ${token}`)
    .send({ name: 'Duplicate Check Group', memberIds: [memberB.id] });
  assert.equal(base.status, 201);
  for (const name of ['Duplicate Check Group', 'duplicate check group', '  Duplicate Check Group  ']) {
    const dup = await request(app)
      .post('/api/conversations')
      .set('Authorization', `Bearer ${token}`)
      .send({ name, memberIds: [memberB.id] });
    assert.equal(dup.status, 400, name);
    assert.equal(dup.body.error, 'A group with that name already exists.');
  }
  // Different names are still allowed.
  const other = await request(app)
    .post('/api/conversations')
    .set('Authorization', `Bearer ${token}`)
    .send({ name: 'Duplicate Check Group Two', memberIds: [memberB.id] });
  assert.equal(other.status, 201);
  // Archiving frees the name for reuse.
  const archived = await request(app)
    .post(`/api/admin/groups/${base.body.conversation.id}/archive`)
    .set('Authorization', `Bearer ${admin}`)
    .send({});
  assert.equal(archived.status, 200);
  const reuse = await request(app)
    .post('/api/conversations')
    .set('Authorization', `Bearer ${token}`)
    .send({ name: 'Duplicate Check Group', memberIds: [memberB.id] });
  assert.equal(reuse.status, 201);
});

async function makeGroup(token, name, memberIds) {
  const res = await request(app)
    .post('/api/conversations')
    .set('Authorization', `Bearer ${token}`)
    .send({ name, memberIds });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.conversation;
}

async function listIds(token, tab) {
  const res = await request(app)
    .get(`/api/conversations?tab=${tab || 'all'}`)
    .set('Authorization', `Bearer ${token}`);
  assert.equal(res.status, 200);
  return res.body.conversations.map((c) => c.id);
}

test('a member can leave a group; the group stays for the others', async () => {
  const anna = await tokenFor('anna', 'Anna1234');
  const ben = await tokenFor('ben', 'Ben12345');
  const group = await makeGroup(anna, 'Leave Stays Group', [memberB.id]);
  const res = await request(app)
    .post(`/api/conversations/${group.id}/leave`)
    .set('Authorization', `Bearer ${ben}`)
    .send({});
  assert.equal(res.status, 200);
  assert.equal(res.body.left, true);
  assert.equal(res.body.deleted, false);
  assert.ok(!(await listIds(ben)).includes(group.id));
  assert.ok((await listIds(anna)).includes(group.id));
});

test('when the last member leaves, the group is deleted', async () => {
  const anna = await tokenFor('anna', 'Anna1234');
  const ben = await tokenFor('ben', 'Ben12345');
  const group = await makeGroup(anna, 'Last Leaves Group', [memberB.id]);
  await request(app)
    .post(`/api/conversations/${group.id}/leave`)
    .set('Authorization', `Bearer ${ben}`)
    .send({});
  const res = await request(app)
    .post(`/api/conversations/${group.id}/leave`)
    .set('Authorization', `Bearer ${anna}`)
    .send({});
  assert.equal(res.status, 200);
  assert.equal(res.body.deleted, true);
  assert.ok(!(await listIds(anna)).includes(group.id));
  const gone = await request(app)
    .get(`/api/conversations/${group.id}`)
    .set('Authorization', `Bearer ${anna}`);
  assert.equal(gone.status, 404);
});

test('a non-member cannot leave a group, and a private chat cannot be left', async () => {
  const anna = await tokenFor('anna', 'Anna1234');
  const group = await makeGroup(anna, 'Leave Guards Group', [memberB.id]);
  const outsider = await request(app)
    .post(`/api/conversations/${group.id}/leave`)
    .set('Authorization', `Bearer ${outsiderToken}`)
    .send({});
  assert.equal(outsider.status, 404);
  const priv = await request(app)
    .post('/api/conversations/private')
    .set('Authorization', `Bearer ${anna}`)
    .send({ memberId: memberB.id });
  const bad = await request(app)
    .post(`/api/conversations/${priv.body.conversation.id}/leave`)
    .set('Authorization', `Bearer ${anna}`)
    .send({});
  assert.equal(bad.status, 400);
});

test('the creator can delete a group for everyone, messages included', async () => {
  const anna = await tokenFor('anna', 'Anna1234');
  const ben = await tokenFor('ben', 'Ben12345');
  const group = await makeGroup(anna, 'Creator Deletes Group', [memberB.id]);
  await request(app)
    .post(`/api/conversations/${group.id}/messages`)
    .set('Authorization', `Bearer ${anna}`)
    .send({ body: 'bye for now' });
  const res = await request(app)
    .delete(`/api/conversations/${group.id}`)
    .set('Authorization', `Bearer ${anna}`);
  assert.equal(res.status, 200);
  assert.equal(res.body.removed, true);
  assert.ok(!(await listIds(anna)).includes(group.id));
  assert.ok(!(await listIds(ben)).includes(group.id));
  const messages = await request(app)
    .get(`/api/conversations/${group.id}/messages`)
    .set('Authorization', `Bearer ${anna}`);
  assert.equal(messages.status, 404);
});

test('a member who did not create the group cannot delete it, but an admin can', async () => {
  const anna = await tokenFor('anna', 'Anna1234');
  const ben = await tokenFor('ben', 'Ben12345');
  const admin = await tokenFor('admin', 'Admin1234');
  const group = await makeGroup(anna, 'Admin Deletes Group', [memberB.id]);
  const denied = await request(app)
    .delete(`/api/conversations/${group.id}`)
    .set('Authorization', `Bearer ${ben}`);
  assert.equal(denied.status, 403);
  const removed = await request(app)
    .delete(`/api/admin/groups/${group.id}`)
    .set('Authorization', `Bearer ${admin}`);
  assert.equal(removed.status, 200);
  assert.equal(removed.body.removed, true);
  assert.ok(!(await listIds(anna)).includes(group.id));
});

test('deleting a group that does not exist is a 404, a private chat cannot be deleted', async () => {
  const anna = await tokenFor('anna', 'Anna1234');
  const missing = await request(app)
    .delete('/api/conversations/999999')
    .set('Authorization', `Bearer ${anna}`);
  assert.equal(missing.status, 404);
  const priv = await request(app)
    .post('/api/conversations/private')
    .set('Authorization', `Bearer ${anna}`)
    .send({ memberId: memberB.id });
  const bad = await request(app)
    .delete(`/api/conversations/${priv.body.conversation.id}`)
    .set('Authorization', `Bearer ${anna}`);
  assert.equal(bad.status, 400);
});
