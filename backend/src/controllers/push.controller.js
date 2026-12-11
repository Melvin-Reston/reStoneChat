// Web Push subscription endpoints. All need a signed-in member: a
// subscription always belongs to the user who registered it, and the
// endpoint is unique so a shared device re-registering under a new
// sign-in transfers ownership instead of notifying the previous user.
const db = require('../db');
const { badRequest } = require('../utils/httpError');
const { getPublicKey, sendTestPush } = require('../utils/push');

function validSubscription(body) {
  const sub = (body && body.subscription) || {};
  const endpoint = String(sub.endpoint || '');
  const p256dh = String((sub.keys && sub.keys.p256dh) || '');
  const auth = String((sub.keys && sub.keys.auth) || '');
  let url;
  try {
    url = new URL(endpoint);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || endpoint.length > 2048) return null;
  if (!p256dh || p256dh.length > 512 || !auth || auth.length > 512) return null;
  return { endpoint, p256dh, auth };
}

// GET /api/push/public-key — the VAPID public key the browser needs to
// subscribe. The private key never leaves the server.
async function publicKey(req, res) {
  res.json({ publicKey: await getPublicKey() });
}

// POST /api/push/subscriptions — register (or refresh) this device.
async function subscribe(req, res) {
  const sub = validSubscription(req.body);
  if (!sub) throw badRequest('That notification subscription could not be read.');
  const userAgent = String(req.body.userAgent || '').slice(0, 512) || null;
  await db.query(
    `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, user_agent)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (endpoint) DO UPDATE
        SET user_id = EXCLUDED.user_id,
            p256dh = EXCLUDED.p256dh,
            auth = EXCLUDED.auth,
            user_agent = EXCLUDED.user_agent,
            updated_at = now()`,
    [req.user.id, sub.endpoint, sub.p256dh, sub.auth, userAgent]
  );
  res.status(201).json({ subscribed: true });
}

// DELETE /api/push/subscriptions — forget this device for the signed-in
// user (notifications turned off, or signing out on a shared device).
async function unsubscribe(req, res) {
  const endpoint = String((req.body && req.body.endpoint) || '');
  if (!endpoint) throw badRequest('That notification subscription could not be read.');
  await db.query(
    'DELETE FROM push_subscriptions WHERE endpoint = $1 AND user_id = $2',
    [endpoint, req.user.id]
  );
  res.json({ unsubscribed: true });
}

// POST /api/push/test — send a test notification to my own devices.
async function test(req, res) {
  const sent = await sendTestPush(req.user.id);
  res.json({ sent });
}

module.exports = { publicKey, subscribe, unsubscribe, test };
