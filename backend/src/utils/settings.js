// App-wide system settings (one row in app_settings, id = 1) and the
// message-retention purge. Settings are read from the database on every
// use, so a superuser's save takes effect at once with no restart.
// When the table does not exist yet (a database that has not been migrated
// to 005), the defaults below apply and the purge does nothing.
const db = require('../db');

const DEFAULTS = {
  allowSignUp: true,
  requireEmailVerification: false,
  retentionPeriod: '1 year',
  maxUploadMb: 25,
  videoCallsEnabled: true,
  maxGroupCallParticipants: 25,
};

const RETENTION_INTERVALS = {
  '30 days': '30 days',
  '90 days': '90 days',
  '6 months': '6 months',
  '1 year': '1 year',
};

function shapeSettings(row) {
  if (!row) return { ...DEFAULTS };
  return {
    allowSignUp: row.allow_signup,
    requireEmailVerification: row.require_email_verification,
    retentionPeriod: row.retention_period,
    maxUploadMb: row.max_upload_mb,
    videoCallsEnabled: row.video_calls_enabled,
    maxGroupCallParticipants: row.max_group_call_participants,
  };
}

async function getAppSettings() {
  try {
    const result = await db.query('SELECT * FROM app_settings WHERE id = 1');
    return shapeSettings(result.rows[0]);
  } catch {
    return { ...DEFAULTS };
  }
}

async function saveAppSettings(patch) {
  const result = await db.query(
    `UPDATE app_settings
        SET allow_signup = $1, require_email_verification = $2, retention_period = $3,
            max_upload_mb = $4, video_calls_enabled = $5,
            max_group_call_participants = $6, updated_at = now()
      WHERE id = 1 RETURNING *`,
    [
      patch.allowSignUp,
      patch.requireEmailVerification,
      patch.retentionPeriod,
      patch.maxUploadMb,
      patch.videoCallsEnabled,
      patch.maxGroupCallParticipants,
    ]
  );
  return shapeSettings(result.rows[0]);
}

// Delete messages older than the retention period. "forever" disables the
// purge. Reactions and reads cascade; photo files are left on disk, as
// with message deletion elsewhere. Returns how many messages were removed.
async function purgeOldMessages() {
  const settings = await getAppSettings();
  const interval = RETENTION_INTERVALS[settings.retentionPeriod];
  if (!interval) return 0;
  const result = await db.query(
    'DELETE FROM messages WHERE created_at < now() - $1::interval',
    [interval]
  );
  return result.rowCount || 0;
}

// Group calls are direct mesh connections, so they work with at most 6
// people no matter what the setting says. The working cap is the setting
// capped at 6; a higher number does not raise it until a server-based
// call build is added.
function effectiveGroupCallCap(settings) {
  return Math.min(settings.maxGroupCallParticipants || 6, 6);
}

module.exports = {
  DEFAULTS,
  getAppSettings,
  saveAppSettings,
  purgeOldMessages,
  effectiveGroupCallCap,
  shapeSettings,
};
