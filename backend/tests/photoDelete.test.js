// Deleting a photo message also deletes the stored photo itself:
// - Cloudinary URL → signed destroy against a local stub (no real API).
// - Local /api/uploads/<name> → the file is removed from disk.
// - No secrets configured, or a failed destroy → the message is still
//   deleted; the photo is simply left in storage.
// Env vars must be set before helpers (and therefore the app) are
// required, because config is read at require time.
process.env.CLOUDINARY_CLOUD_NAME = 'testcloud';
process.env.CLOUDINARY_UPLOAD_PRESET = 'testpreset';
process.env.CLOUDINARY_API_BASE = 'http://127.0.0.1:18082';
process.env.CLOUDINARY_API_KEY = 'testkey123';
process.env.CLOUDINARY_API_SECRET = 'testsecret456';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const request = require('supertest');
const { app, pool, resetDb, createUser, loginAs } = require('./helpers');
const { config } = require('../src/config');
const { extractCloudinaryPublicId } = require('../src/utils/photoDelete');

const TINY_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const UPLOADS_DIR = path.join(__dirname, '..', 'uploads');

let stub;
let destroyCalls = [];
let failNextDestroy = false;

function multipartField(body, name) {
  const match = new RegExp(`name="${name}"\\r\\n\\r\\n([^\\r]+)`).exec(body);
  return match ? match[1] : null;
}

test.before(async () => {
  stub = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      if (req.method === 'POST' && req.url === '/v1_1/testcloud/image/upload') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            secure_url:
              'https://res.cloudinary.com/testcloud/image/upload/v1710000000/del-photo.jpg',
            public_id: 'del-photo',
          })
        );
        return;
      }
      if (req.method === 'POST' && req.url === '/v1_1/testcloud/image/destroy') {
        destroyCalls.push({
          public_id: multipartField(body, 'public_id'),
          api_key: multipartField(body, 'api_key'),
          timestamp: multipartField(body, 'timestamp'),
          signature: multipartField(body, 'signature'),
        });
        if (failNextDestroy) {
          failNextDestroy = false;
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'Invalid signature' } }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ result: 'ok' }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });
  await new Promise((resolve) => stub.listen(18082, resolve));
  await resetDb();
  await createUser({ login: 'anna', fullName: 'Anna', password: 'Anna1234' });
  await createUser({ login: 'ben', fullName: 'Ben', password: 'Ben12345' });
  await createUser({ login: 'admin', fullName: 'Admin', password: 'Admin1234', role: 'admin' });
});

test.after(async () => {
  await new Promise((resolve) => stub.close(resolve));
  await pool.end();
});

test.beforeEach(() => {
  destroyCalls = [];
  failNextDestroy = false;
});

async function privateConversation(annaToken) {
  const members = await request(app)
    .get('/api/members/search?q=ben')
    .set('Authorization', `Bearer ${annaToken}`);
  const conv = await request(app)
    .post('/api/conversations/private')
    .set('Authorization', `Bearer ${annaToken}`)
    .send({ memberId: members.body.members[0].id });
  assert.ok(conv.status === 201 || conv.status === 200, 'private conversation');
  return conv.body.conversation.id;
}

async function sendCloudinaryPhoto(annaToken, convId) {
  const res = await request(app)
    .post(`/api/conversations/${convId}/messages`)
    .set('Authorization', `Bearer ${annaToken}`)
    .send({ body: '', photoDataUrl: TINY_PNG });
  assert.equal(res.status, 201);
  assert.equal(
    res.body.message.photoUrl,
    'https://res.cloudinary.com/testcloud/image/upload/v1710000000/del-photo.jpg'
  );
  return res.body.message.id;
}

test('deleting a Cloudinary photo message calls destroy with the right public_id', async () => {
  const annaToken = await loginAs(request(app), 'anna', 'Anna1234');
  const convId = await privateConversation(annaToken);
  const messageId = await sendCloudinaryPhoto(annaToken, convId);

  const res = await request(app)
    .delete(`/api/messages/${messageId}`)
    .set('Authorization', `Bearer ${annaToken}`);
  assert.equal(res.status, 200);
  assert.equal(res.body.removed, true);

  assert.equal(destroyCalls.length, 1);
  assert.equal(destroyCalls[0].public_id, 'del-photo');
  assert.equal(destroyCalls[0].api_key, 'testkey123');
  assert.ok(destroyCalls[0].timestamp, 'destroy sends a timestamp');
  const expected = crypto
    .createHash('sha1')
    .update(`public_id=del-photo&timestamp=${destroyCalls[0].timestamp}testsecret456`)
    .digest('hex');
  assert.equal(destroyCalls[0].signature, expected, 'destroy signature is the signed one');

  const list = await request(app)
    .get(`/api/conversations/${convId}/messages`)
    .set('Authorization', `Bearer ${annaToken}`);
  assert.equal(list.body.messages.find((m) => m.id === messageId), undefined);
});

test('a failed destroy still deletes the message', async () => {
  const annaToken = await loginAs(request(app), 'anna', 'Anna1234');
  const convId = await privateConversation(annaToken);
  const messageId = await sendCloudinaryPhoto(annaToken, convId);

  failNextDestroy = true;
  const res = await request(app)
    .delete(`/api/messages/${messageId}`)
    .set('Authorization', `Bearer ${annaToken}`);
  assert.equal(res.status, 200);
  assert.equal(res.body.removed, true);
  assert.equal(destroyCalls.length, 1, 'destroy was attempted');

  const list = await request(app)
    .get(`/api/conversations/${convId}/messages`)
    .set('Authorization', `Bearer ${annaToken}`);
  assert.equal(list.body.messages.find((m) => m.id === messageId), undefined);
});

test('without the API key and secret the message is still deleted and nothing is called', async () => {
  const annaToken = await loginAs(request(app), 'anna', 'Anna1234');
  const convId = await privateConversation(annaToken);
  const messageId = await sendCloudinaryPhoto(annaToken, convId);

  const savedKey = config.cloudinary.apiKey;
  const savedSecret = config.cloudinary.apiSecret;
  config.cloudinary.apiKey = '';
  config.cloudinary.apiSecret = '';
  try {
    const res = await request(app)
      .delete(`/api/messages/${messageId}`)
      .set('Authorization', `Bearer ${annaToken}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.removed, true);
  } finally {
    config.cloudinary.apiKey = savedKey;
    config.cloudinary.apiSecret = savedSecret;
  }
  assert.equal(destroyCalls.length, 0, 'no destroy without secrets');
});

test('deleting a local-disk photo message removes the file from disk', async () => {
  const annaToken = await loginAs(request(app), 'anna', 'Anna1234');
  const benToken = await loginAs(request(app), 'ben', 'Ben12345');
  const convId = await privateConversation(annaToken);
  const fileName = `local-del-${Date.now()}.png`;
  const filePath = path.join(UPLOADS_DIR, fileName);
  await fs.promises.mkdir(UPLOADS_DIR, { recursive: true });
  await fs.promises.writeFile(filePath, Buffer.from('fake-png-bytes'));
  const inserted = await pool.query(
    `INSERT INTO messages (conversation_id, sender_id, sender_name, body, photo_url, kind)
     VALUES ($1, (SELECT id FROM users WHERE login = 'anna'), 'Anna', NULL, $2, 'photo')
     RETURNING id`,
    [convId, `/api/uploads/${fileName}`]
  );
  const messageId = inserted.rows[0].id;
  assert.ok(fs.existsSync(filePath), 'file exists before delete');

  const res = await request(app)
    .delete(`/api/messages/${messageId}`)
    .set('Authorization', `Bearer ${annaToken}`);
  assert.equal(res.status, 200);
  assert.ok(!fs.existsSync(filePath), 'file is gone after delete');
  assert.equal(destroyCalls.length, 0, 'local file does not call Cloudinary');
  void benToken;
});

test('admin remove-message via a report also deletes the stored Cloudinary photo', async () => {
  const annaToken = await loginAs(request(app), 'anna', 'Anna1234');
  const benToken = await loginAs(request(app), 'ben', 'Ben12345');
  const adminToken = await loginAs(request(app), 'admin', 'Admin1234');
  const convId = await privateConversation(annaToken);
  const messageId = await sendCloudinaryPhoto(benToken, convId);

  const created = await request(app)
    .post('/api/reports')
    .set('Authorization', `Bearer ${annaToken}`)
    .send({ messageId, reason: 'Other' });
  assert.equal(created.status, 201);

  const res = await request(app)
    .post(`/api/reports/${created.body.report.id}/remove-message`)
    .set('Authorization', `Bearer ${adminToken}`);
  assert.equal(res.status, 200);
  assert.equal(res.body.report.resolution, 'message_removed');
  assert.equal(destroyCalls.length, 1);
  assert.equal(destroyCalls[0].public_id, 'del-photo');
});

test('deleting a text message calls no photo delete at all', async () => {
  const annaToken = await loginAs(request(app), 'anna', 'Anna1234');
  const convId = await privateConversation(annaToken);
  const sent = await request(app)
    .post(`/api/conversations/${convId}/messages`)
    .set('Authorization', `Bearer ${annaToken}`)
    .send({ body: 'Just words' });
  const res = await request(app)
    .delete(`/api/messages/${sent.body.message.id}`)
    .set('Authorization', `Bearer ${annaToken}`);
  assert.equal(res.status, 200);
  assert.equal(destroyCalls.length, 0);
});

test('public_id extraction handles folders, transformations and plain URLs', () => {
  assert.equal(
    extractCloudinaryPublicId(
      'https://res.cloudinary.com/testcloud/image/upload/v1710000000/del-photo.jpg'
    ),
    'del-photo'
  );
  assert.equal(
    extractCloudinaryPublicId(
      'https://res.cloudinary.com/testcloud/image/upload/w_400,h_300/v1710000000/folder/pic.png'
    ),
    'folder/pic'
  );
  assert.equal(
    extractCloudinaryPublicId(
      'https://res.cloudinary.com/testcloud/image/upload/v1710000000/a/b/c.webp'
    ),
    'a/b/c'
  );
  assert.equal(extractCloudinaryPublicId('https://example.com/other.png'), null);
  assert.equal(extractCloudinaryPublicId('/api/uploads/abc-123.png'), null);
  assert.equal(extractCloudinaryPublicId(null), null);
});
