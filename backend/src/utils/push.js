// Web Push sending. Every function here is best-effort: a push failure
// (expired subscription, push service down, database not migrated yet)
// must never fail or delay sending a message or starting a call, so
// callers fire-and-forget and nothing here throws.
//
// VAPID keys: VAPID_PUBLIC_KEY + VAPID_PRIVATE_KEY from the environment
// win when both are set. Otherwise a key pair is generated once and
// stored in push_vapid_keys, so there is zero manual key setup. The
// private key is never sent to the frontend and never logged.
const webpush = require('web-push');
const db = require('../db');
const { config } = require('../config');

let cachedKeys = null;
// Test seam: tests replace the real sender so no push service is called.
let senderOverride = null;

function setPushSenderForTests(fn) {
  senderOverride = fn;
}

function vapidSubject() {
  if (process.env.VAPID_SUBJECT) return process.env.VAPID_SUBJECT;
  if (config.frontendUrl && config.frontendUrl.startsWith('https://')) {
    return config.frontendUrl;
  }
  return 'mailto:restone-chat@example.com';
}

async function getVapidKeys() {
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    return {
      publicKey: process.env.VAPID_PUBLIC_KEY,
      privateKey: process.env.VAPID_PRIVATE_KEY,
    };
  }
  if (cachedKeys) return cachedKeys;
  const existing = await db.query(
    'SELECT public_key, private_key FROM push_vapid_keys WHERE id = 1'
  );
  if (existing.rows[0]) {
    cachedKeys = {
      publicKey: existing.rows[0].public_key,
      privateKey: existing.rows[0].private_key,
    };
    return cachedKeys;
  }
  const generated = webpush.generateVAPIDKeys();
  // ON CONFLICT DO NOTHING + re-read keeps this safe if two requests
  // race to create the first key pair: both end up with the stored one.
  await db.query(
    `INSERT INTO push_vapid_keys (id, public_key, private_key)
     VALUES (1, $1, $2) ON CONFLICT (id) DO NOTHING`,
    [generated.publicKey, generated.privateKey]
  );
  const stored = await db.query(
    'SELECT public_key, private_key FROM push_vapid_keys WHERE id = 1'
  );
  cachedKeys = {
    publicKey: stored.rows[0].public_key,
    privateKey: stored.rows[0].private_key,
  };
  return cachedKeys;
}

async function getPublicKey() {
  const keys = await getVapidKeys();
  return keys.publicKey;
}

async function sendToRows(rows, payload, options = {}) {
  if (!rows.length) return 0;
  const keys = await getVapidKeys();
  const body = JSON.stringify(payload);
  let sent = 0;
  await Promise.all(
    rows.map(async (row) => {
      const subscription = {
        endpoint: row.endpoint,
        keys: { p256dh: row.p256dh, auth: row.auth },
      };
      const sendOptions = {
        TTL: options.ttl ?? 24 * 60 * 60,
        urgency: options.urgency || 'normal',
        vapidDetails: {
          subject: vapidSubject(),
          publicKey: keys.publicKey,
          privateKey: keys.privateKey,
        },
      };
      try {
        if (senderOverride) {
          await senderOverride(subscription, body, sendOptions);
        } else {
          await webpush.sendNotification(subscription, body, sendOptions);
        }
        sent += 1;
      } catch (error) {
        const status = error && error.statusCode;
        if (status === 404 || status === 410) {
          // The subscription is gone (app uninstalled, permission
          // revoked, endpoint rotated): forget it so we stop trying.
          await db
            .query('DELETE FROM push_subscriptions WHERE endpoint = $1', [row.endpoint])
            .catch(() => {});
        } else {
          console.error(`Web push failed (status ${status || 'unknown'}).`);
        }
      }
    })
  );
  return sent;
}

// Notify every device belonging to the given users, respecting each
// user's message-alerts setting. Returns how many pushes were accepted
// by the push service. Never throws.
async function notifyUsers(userIds, payload, options = {}) {
  try {
    const ids = [...new Set((userIds || []).map(Number).filter((id) => id > 0))];
    if (!ids.length) return 0;
    const result = await db.query(
      `SELECT ps.endpoint, ps.p256dh, ps.auth
         FROM push_subscriptions ps
         JOIN users u ON u.id = ps.user_id
        WHERE ps.user_id = ANY($1::int[])
          AND u.status = 'active'
          AND ($2::boolean OR COALESCE(u.message_alerts_enabled, true))`,
      [ids, options.ignorePreference === true]
    );
    return await sendToRows(result.rows, payload, options);
  } catch (error) {
    console.error(`Web push dispatch failed: ${error.message}`);
    return 0;
  }
}

function previewText(body) {
  const text = String(body || '').replace(/\s+/g, ' ').trim();
  return text.length > 120 ? `${text.slice(0, 117)}…` : text;
}

// New message: notify the other participants of the conversation.
async function notifyNewMessage({ conversationId, conversationKind, conversationName, senderId, senderName, kind, body }) {
  try {
    const members = await db.query(
      'SELECT user_id FROM conversation_members WHERE conversation_id = $1 AND user_id <> $2',
      [conversationId, senderId]
    );
    const isGroup = conversationKind === 'group';
    const preview = kind === 'photo' ? 'sent a photo' : previewText(body);
    const payload = {
      type: 'message',
      title: isGroup ? conversationName || 'Group chat' : senderName,
      body: isGroup
        ? kind === 'photo'
          ? `${senderName} sent a photo`
          : `${senderName}: ${preview}`
        : kind === 'photo'
          ? `${senderName} sent a photo`
          : preview,
      url: `/?chat=${conversationId}`,
      conversationId,
      tag: `restone-chat-${conversationId}`,
    };
    return await notifyUsers(members.rows.map((r) => r.user_id), payload, { urgency: 'high' });
  } catch (error) {
    console.error(`Web push message dispatch failed: ${error.message}`);
    return 0;
  }
}

// Incoming call: high urgency, short TTL so a stale ring does not
// arrive after the call has already been missed.
async function notifyIncomingCall({ userIds, callerName, kind, conversationId, groupName }) {
  const payload = {
    type: 'call',
    title: groupName || callerName,
    body: groupName
      ? `${callerName} started a ${kind === 'video' ? 'video' : 'voice'} call`
      : `Incoming ${kind === 'video' ? 'video' : 'voice'} call from ${callerName}`,
    url: conversationId ? `/?chat=${conversationId}` : '/',
    conversationId: conversationId || null,
    tag: `restone-call-${conversationId || callerName}`,
  };
  return notifyUsers(userIds, payload, { urgency: 'high', ttl: 60 });
}

// Test notification to the signed-in user's own devices. Bypasses the
// message-alerts setting: the user explicitly asked for this one.
async function sendTestPush(userId) {
  return notifyUsers(
    [userId],
    {
      type: 'test',
      title: 'Re-Stone Chat',
      body: 'Notifications are working on this device.',
      url: '/',
      conversationId: null,
      tag: 'restone-test',
    },
    { urgency: 'high', ignorePreference: true }
  );
}

module.exports = {
  getPublicKey,
  notifyUsers,
  notifyNewMessage,
  notifyIncomingCall,
  sendTestPush,
  setPushSenderForTests,
};
