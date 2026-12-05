// System settings: superuser-only reads/writes of the single app_settings
// row, plus the settings any signed-in member needs to know (sign-up,
// video calls, upload limit, group-call limit) and the one unauthenticated
// fact the sign-in screen needs (whether sign-up is allowed).
const db = require('../db');
const { badRequest } = require('../utils/httpError');
const { getAppSettings, saveAppSettings } = require('../utils/settings');

const RETENTION_PERIODS = ['30 days', '90 days', '6 months', '1 year', 'forever'];
const UPLOAD_SIZES = [2, 5, 10, 25, 50];
const GROUP_CALL_LIMITS = [4, 6, 10, 15, 25];

// GET /api/admin/settings — superuser only.
async function getSystemSettings(req, res) {
  res.json({ settings: await getAppSettings() });
}

// PATCH /api/admin/settings — superuser only. The email-verification
// setting is stored but never enforced: this app collects no email
// addresses and sends no email, so verification cannot happen.
async function updateSystemSettings(req, res) {
  const body = req.body || {};
  if (typeof body.allowSignUp !== 'boolean') throw badRequest('Choose whether public sign-up is allowed.');
  if (typeof body.requireEmailVerification !== 'boolean') {
    throw badRequest('Choose whether email verification is required.');
  }
  if (!RETENTION_PERIODS.includes(body.retentionPeriod)) {
    throw badRequest('Choose a message retention period.');
  }
  if (!UPLOAD_SIZES.includes(body.maxUploadMb)) throw badRequest('Choose a max file upload size.');
  if (typeof body.videoCallsEnabled !== 'boolean') {
    throw badRequest('Choose whether video calls are enabled.');
  }
  if (!GROUP_CALL_LIMITS.includes(body.maxGroupCallParticipants)) {
    throw badRequest('Choose a max number of participants per group call.');
  }
  const saved = await saveAppSettings({
    allowSignUp: body.allowSignUp,
    requireEmailVerification: body.requireEmailVerification,
    retentionPeriod: body.retentionPeriod,
    maxUploadMb: body.maxUploadMb,
    videoCallsEnabled: body.videoCallsEnabled,
    maxGroupCallParticipants: body.maxGroupCallParticipants,
  });
  res.json({ settings: saved });
}

// GET /api/settings — any signed-in member. Only the settings that
// change what a member can do; nothing sensitive.
async function getMemberSettings(req, res) {
  const settings = await getAppSettings();
  res.json({
    settings: {
      allowSignUp: settings.allowSignUp,
      videoCallsEnabled: settings.videoCallsEnabled,
      maxUploadMb: settings.maxUploadMb,
      maxGroupCallParticipants: settings.maxGroupCallParticipants,
    },
  });
}

// GET /api/public-settings — no sign-in. Only whether the sign-in screen
// should offer account creation.
async function getPublicSettings(req, res) {
  const settings = await getAppSettings();
  res.json({ allowSignUp: settings.allowSignUp });
}

module.exports = { getSystemSettings, updateSystemSettings, getMemberSettings, getPublicSettings };
