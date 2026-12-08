// Photos with Cloudinary configured: uploads go to Cloudinary (via a local
// stub here) and the message stores the Cloudinary URL instead of a local
// disk path. Env vars must be set before helpers (and therefore the app)
// are required, because config is read at require time.
process.env.CLOUDINARY_CLOUD_NAME = 'testcloud';
process.env.CLOUDINARY_UPLOAD_PRESET = 'testpreset';
process.env.CLOUDINARY_API_BASE = 'http://127.0.0.1:18081';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const request = require('supertest');
const { app, pool, resetDb, createUser, loginAs } = require('./helpers');

const TINY_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

let stub;
let lastUploadBody = '';
let failNextUpload = false;

test.before(async () => {
  stub = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/v1_1/testcloud/image/upload') {
      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        lastUploadBody = Buffer.concat(chunks).toString('utf8');
        if (failNextUpload) {
          failNextUpload = false;
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'Invalid upload preset' } }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            secure_url: 'http://127.0.0.1:18081/cdn/test-photo.png',
            public_id: 'test-photo',
          })
        );
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => stub.listen(18081, resolve));
  await resetDb();
  await createUser({ login: 'anna', fullName: 'Anna', password: 'Anna1234' });
  await createUser({ login: 'ben', fullName: 'Ben', password: 'Ben12345' });
});

test.after(async () => {
  await new Promise((resolve) => stub.close(resolve));
  await pool.end();
});

test('a photo sent with Cloudinary configured is stored as the Cloudinary URL', async () => {
  const token = await loginAs(request(app), 'anna', 'Anna1234');
  const ben = await loginAs(request(app), 'ben', 'Ben12345');
  void ben;
  const members = await request(app).get('/api/members/search?q=ben').set('Authorization', `Bearer ${token}`);
  const benId = members.body.members[0].id;
  const conv = await request(app)
    .post('/api/conversations/private')
    .set('Authorization', `Bearer ${token}`)
    .send({ memberId: benId });
  assert.equal(conv.status, 201);
  const convId = conv.body.conversation.id;

  const res = await request(app)
    .post(`/api/conversations/${convId}/messages`)
    .set('Authorization', `Bearer ${token}`)
    .send({ body: '', photoDataUrl: TINY_PNG });
  assert.equal(res.status, 201);
  assert.equal(res.body.message.photoUrl, 'http://127.0.0.1:18081/cdn/test-photo.png');
  assert.equal(res.body.message.kind, 'photo');
  assert.ok(lastUploadBody.includes('upload_preset'), 'upload sends the preset');
  assert.ok(lastUploadBody.includes('testpreset'), 'upload sends the right preset name');
  assert.ok(lastUploadBody.includes('data:image/png'), 'upload sends the photo data');
});

test('a failed Cloudinary upload saves no message', async () => {
  const token = await loginAs(request(app), 'anna', 'Anna1234');
  const list = await request(app).get('/api/conversations').set('Authorization', `Bearer ${token}`);
  const convId = list.body.conversations[0].id;
  const before = await request(app)
    .get(`/api/conversations/${convId}/messages`)
    .set('Authorization', `Bearer ${token}`);
  const beforeCount = before.body.messages.length;

  failNextUpload = true;
  const res = await request(app)
    .post(`/api/conversations/${convId}/messages`)
    .set('Authorization', `Bearer ${token}`)
    .send({ body: '', photoDataUrl: TINY_PNG });
  assert.equal(res.status, 502);

  const after = await request(app)
    .get(`/api/conversations/${convId}/messages`)
    .set('Authorization', `Bearer ${token}`);
  assert.equal(after.body.messages.length, beforeCount);
});
