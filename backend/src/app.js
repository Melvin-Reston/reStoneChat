// All API routes. Every route except /health, /auth/login and
// /auth/register needs a signed-in member.
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const { config } = require('./config');
const auth = require('./controllers/auth.controller');
const members = require('./controllers/members.controller');
const conversations = require('./controllers/conversations.controller');
const messages = require('./controllers/messages.controller');
const calls = require('./controllers/calls.controller');
const groupCalls = require('./controllers/groupCalls.controller');
const admin = require('./controllers/admin.controller');
const reports = require('./controllers/reports.controller');
const settings = require('./controllers/settings.controller');
const family = require('./controllers/family.controller');
const push = require('./controllers/push.controller');
const { requireAuth, requireRole } = require('./middleware/auth');
const { errorHandler } = require('./middleware/errorHandler');

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  app.use(cors({ origin: config.frontendUrl }));
  app.use(express.json({ limit: '3mb' }));

  const router = express.Router();

  router.get('/health', (req, res) => res.json({ status: 'ok' }));
  router.post('/auth/login', auth.login);
  router.post('/auth/register', auth.register);
  router.get('/public-settings', settings.getPublicSettings);
  router.get('/settings', requireAuth, settings.getMemberSettings);
  router.get('/push/public-key', requireAuth, push.publicKey);
  router.post('/push/subscriptions', requireAuth, push.subscribe);
  router.delete('/push/subscriptions', requireAuth, push.unsubscribe);
  router.post('/push/test', requireAuth, push.test);
  router.get('/auth/me', requireAuth, auth.me);
  router.post('/auth/change-password', requireAuth, auth.changePassword);

  router.get('/members', requireAuth, members.listMembers);
  router.get('/members/search', requireAuth, members.searchMembers);
  router.post('/members', requireAuth, requireRole('admin', 'superuser'), members.createMember);
  router.post('/members/:id/disable', requireAuth, requireRole('admin', 'superuser'), members.disableMember);
  router.post('/members/:id/enable', requireAuth, requireRole('admin', 'superuser'), members.enableMember);
  router.delete('/members/:id', requireAuth, requireRole('admin', 'superuser'), members.removeMember);
  router.patch('/members/:id/role', requireAuth, requireRole('superuser'), members.setMemberRole);
  router.patch('/members/me', requireAuth, members.updateMe);

  router.get('/conversations', requireAuth, conversations.listConversations);
  router.post('/conversations', requireAuth, conversations.createGroup);
  router.post('/conversations/private', requireAuth, conversations.createPrivate);
  router.get('/conversations/:id', requireAuth, conversations.getConversation);
  router.post('/conversations/:id/members', requireAuth, conversations.addMembers);
  router.post('/conversations/:id/leave', requireAuth, conversations.leaveGroup);
  router.delete('/conversations/:id', requireAuth, conversations.deleteGroup);
  router.get('/conversations/:id/photos', requireAuth, conversations.listPhotos);
  router.get('/conversations/:id/messages', requireAuth, messages.listMessages);
  router.post('/conversations/:id/messages', requireAuth, messages.sendMessage);
  router.post('/conversations/:id/seen', requireAuth, messages.markSeen);

  router.post('/messages/:messageId/reactions', requireAuth, messages.toggleReaction);
  router.delete('/messages/:id', requireAuth, messages.deleteMessage);
  router.get('/uploads/:name', requireAuth, messages.serveUpload);

  router.get('/admin/overview', requireAuth, requireRole('admin', 'superuser'), admin.overview);
  router.get('/admin/groups', requireAuth, requireRole('admin', 'superuser'), admin.listGroups);
  router.post('/admin/groups/:id/archive', requireAuth, requireRole('admin', 'superuser'), admin.archiveGroup);
  router.post('/admin/groups/:id/restore', requireAuth, requireRole('admin', 'superuser'), admin.restoreGroup);
  router.delete('/admin/groups/:id', requireAuth, requireRole('admin', 'superuser'), conversations.deleteGroup);

  router.get('/admin/settings', requireAuth, requireRole('superuser'), settings.getSystemSettings);
  router.patch('/admin/settings', requireAuth, requireRole('superuser'), settings.updateSystemSettings);

  router.get('/family/members', requireAuth, requireRole('superuser'), family.listFamilyMembers);
  router.get('/family/search', requireAuth, requireRole('superuser'), family.searchFamily);
  router.post('/family/links', requireAuth, requireRole('superuser'), family.linkFamilyMember);
  router.delete('/family/links/:supervisedId', requireAuth, requireRole('superuser'), family.unlinkFamilyMember);
  router.get('/family/check-in/:supervisedId', requireAuth, requireRole('superuser'), family.getCheckIn);
  router.get('/family/check-in/:supervisedId/messages/:conversationId', requireAuth, requireRole('superuser'), family.getCheckInMessages);
  router.post('/family/check-in/:supervisedId/pause', requireAuth, requireRole('superuser'), family.setMessagingPaused);
  router.post('/family/blocks', requireAuth, requireRole('superuser'), family.blockContact);
  router.delete('/family/blocks/:supervisedId/:blockedUserId', requireAuth, requireRole('superuser'), family.unblockContact);
  router.get('/family/my-supervisor', requireAuth, family.mySupervisor);

  router.post('/reports', requireAuth, reports.createReport);
  router.get('/reports', requireAuth, requireRole('admin', 'superuser'), reports.listReports);
  router.post('/reports/:id/dismiss', requireAuth, requireRole('admin', 'superuser'), reports.dismissReport);
  router.post('/reports/:id/suspend', requireAuth, requireRole('admin', 'superuser'), reports.suspendReport);
  router.post(
    '/reports/:id/remove-message',
    requireAuth,
    requireRole('admin', 'superuser'),
    reports.removeMessageReport
  );

  router.post('/calls', requireAuth, calls.createCall);
  router.get('/calls', requireAuth, calls.listCalls);
  router.get('/calls/incoming', requireAuth, calls.listIncoming);
  router.get('/calls/:id', requireAuth, calls.getCall);
  router.post('/calls/:id/accept', requireAuth, calls.acceptCall);
  router.post('/calls/:id/decline', requireAuth, calls.declineCall);
  router.post('/calls/:id/end', requireAuth, calls.endCall);
  router.get('/calls/:id/signals', requireAuth, calls.listSignals);
  router.post('/calls/:id/signals', requireAuth, calls.sendSignal);

  router.post('/group-calls', requireAuth, groupCalls.createGroupCall);
  router.get('/group-calls', requireAuth, groupCalls.listGroupCalls);
  router.get('/group-calls/incoming', requireAuth, groupCalls.listIncoming);
  router.get('/group-calls/active', requireAuth, groupCalls.listActive);
  router.get('/group-calls/:id', requireAuth, groupCalls.getGroupCall);
  router.post('/group-calls/:id/join', requireAuth, groupCalls.joinGroupCall);
  router.post('/group-calls/:id/decline', requireAuth, groupCalls.declineGroupCall);
  router.post('/group-calls/:id/leave', requireAuth, groupCalls.leaveGroupCall);
  router.post('/group-calls/:id/end', requireAuth, groupCalls.endGroupCall);
  router.get('/group-calls/:id/signals', requireAuth, groupCalls.listSignals);
  router.post('/group-calls/:id/signals', requireAuth, groupCalls.sendSignal);

  app.use('/api', router);
  app.use(errorHandler);
  return app;
}

module.exports = { createApp };
