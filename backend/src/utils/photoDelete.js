// Deleting the stored photo when its message is deleted, so deleted
// photos stop taking up storage.
//
// Two kinds of stored photo:
// - Local disk: the message stores `/api/uploads/<name>`. The file is
//   removed from the uploads directory.
// - Cloudinary: the message stores the Cloudinary secure URL. Deleting
//   from Cloudinary needs the Admin API, which is signed server-side
//   with an API key + API secret (CLOUDINARY_API_KEY /
//   CLOUDINARY_API_SECRET). Uploads stay unsigned — only deletion
//   needs the secret, and the secret never leaves the server.
//
// This helper NEVER throws and NEVER fails the message deletion: a
// missing configuration, a network error, or a failed destroy is
// logged server-side and the stored photo is simply left in place.
// Call it only after the message row was actually deleted.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { config } = require('../config');

const LOCAL_NAME = /^[A-Za-z0-9-]+\.(png|jpg|webp|gif)$/;

// Extract the Cloudinary public_id from a stored photo URL. Real
// upload URLs look like:
//   https://res.cloudinary.com/<cloud>/image/upload/v1234567890/<id>.jpg
// or, with a folder and/or a transformation:
//   https://res.cloudinary.com/<cloud>/image/upload/w_400/v123/folder/<id>.png
// The version segment (v<digits>) marks where the public_id starts;
// a transformation segment sits before it. Returns null when the URL
// is not a Cloudinary delivery URL.
function extractCloudinaryPublicId(photoUrl) {
  let parsed;
  try {
    parsed = new URL(String(photoUrl || ''));
  } catch {
    return null;
  }
  const marker = '/image/upload/';
  const markerAt = parsed.pathname.indexOf(marker);
  if (parsed.hostname !== 'res.cloudinary.com' && markerAt === -1) return null;
  let segments;
  if (markerAt !== -1) {
    segments = parsed.pathname.slice(markerAt + marker.length).split('/').filter(Boolean);
  } else {
    // A res.cloudinary.com URL without the delivery marker: only the
    // last segment can be trusted as the public_id.
    segments = parsed.pathname.split('/').filter(Boolean).slice(-1);
  }
  // Drop everything up to and including the version segment.
  const versionAt = segments.findIndex((s) => /^v\d+$/.test(s));
  if (versionAt !== -1) {
    segments = segments.slice(versionAt + 1);
  } else {
    // No version: drop leading transformation segments (they contain
    // commas, e.g. w_400,h_300, or look like w_400 / c_fill).
    while (segments.length > 1 && (segments[0].includes(',') || /^[a-z]+_[^/]*$/.test(segments[0]))) {
      segments = segments.slice(1);
    }
  }
  if (!segments.length) return null;
  const joined = segments.join('/');
  const withoutExt = joined.replace(/\.[A-Za-z0-9]+$/, '');
  return withoutExt || null;
}

// Destroy one image on Cloudinary via the signed Admin API.
// Signature: SHA-1 of the signed parameters (alphabetical) + secret:
//   sha1(`public_id=<id>&timestamp=<ts><api_secret>`)
// Returns true when Cloudinary confirmed the destroy (or the image
// was already gone); false otherwise. Never throws.
async function destroyCloudinaryPhoto(publicId) {
  const { cloudName, apiKey, apiSecret, apiBase } = config.cloudinary;
  if (!cloudName || !apiKey || !apiSecret) {
    console.warn(
      '[photo-delete] Cloudinary delete is not configured ' +
        '(CLOUDINARY_API_KEY / CLOUDINARY_API_SECRET unset); stored photo left in Cloudinary.'
    );
    return false;
  }
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = crypto
    .createHash('sha1')
    .update(`public_id=${publicId}&timestamp=${timestamp}${apiSecret}`)
    .digest('hex');
  const form = new FormData();
  form.append('public_id', publicId);
  form.append('api_key', apiKey);
  form.append('timestamp', String(timestamp));
  form.append('signature', signature);
  let res;
  try {
    res = await fetch(`${apiBase}/v1_1/${cloudName}/image/destroy`, { method: 'POST', body: form });
  } catch (err) {
    console.error('[photo-delete] Cloudinary destroy request failed:', err.message);
    return false;
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error('[photo-delete] Cloudinary destroy failed:', JSON.stringify(data));
    return false;
  }
  if (data.result && data.result !== 'ok' && data.result !== 'not found') {
    console.error('[photo-delete] Cloudinary destroy failed:', JSON.stringify(data));
    return false;
  }
  return true;
}

// Remove the stored photo behind a deleted message, if there is one.
// Text messages (no photo URL) do nothing. Never throws.
async function deleteStoredPhoto(photoUrl) {
  try {
    if (!photoUrl) return;
    const url = String(photoUrl);
    if (url.startsWith('/api/uploads/')) {
      const name = path.basename(url);
      if (!LOCAL_NAME.test(name)) return;
      try {
        await fs.promises.unlink(path.join(config.uploadsDir, name));
      } catch (err) {
        if (err.code !== 'ENOENT') {
          console.error('[photo-delete] Could not remove local photo file:', err.message);
        }
      }
      return;
    }
    const publicId = extractCloudinaryPublicId(url);
    if (publicId) await destroyCloudinaryPhoto(publicId);
    // Any other URL format is left alone: nothing we know how to delete.
  } catch (err) {
    console.error('[photo-delete] Unexpected error while deleting a stored photo:', err.message);
  }
}

module.exports = { deleteStoredPhoto, extractCloudinaryPublicId, destroyCloudinaryPhoto };
