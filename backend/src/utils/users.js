// Presence is computed only from real activity (last_seen_at).
// online: active in the last 5 minutes. away: active in the last hour. Otherwise offline.
// When a user has turned online status off (show_online_status = false), other
// members see them as offline with no last-seen time. The user's own view is
// unchanged: pass the viewer's id and a user viewing themself still sees the
// real presence. Rows selected without the settings columns (older code paths)
// are treated as if online status is on.
function presence(lastSeenAt) {
  if (!lastSeenAt) return 'offline';
  const age = Date.now() - new Date(lastSeenAt).getTime();
  if (age < 5 * 60 * 1000) return 'online';
  if (age < 60 * 60 * 1000) return 'away';
  return 'offline';
}

function publicUser(row, viewerId) {
  const showOnline = row.show_online_status !== false;
  const isSelf = viewerId !== undefined && viewerId !== null && Number(viewerId) === Number(row.id);
  const hidden = !showOnline && !isSelf;
  const lastSeenAt = hidden ? null : row.last_seen_at;
  return {
    id: row.id,
    login: row.login,
    fullName: row.full_name,
    role: row.role,
    status: row.status,
    presence: presence(lastSeenAt),
    lastSeenAt,
    createdAt: row.created_at,
    readReceiptsEnabled: row.read_receipts_enabled !== false,
    messageAlertsEnabled: row.message_alerts_enabled !== false,
    showOnlineStatus: showOnline,
    messagingPaused: row.messaging_paused === true,
  };
}

module.exports = { presence, publicUser };
