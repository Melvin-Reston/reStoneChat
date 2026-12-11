export type Presence = 'online' | 'away' | 'offline';

export interface Member {
  id: number;
  login: string;
  fullName: string;
  role: 'superuser' | 'admin' | 'member';
  status: 'active' | 'disabled';
  presence: Presence;
  lastSeenAt: string | null;
  createdAt: string;
  readReceiptsEnabled: boolean;
  showOnlineStatus: boolean;
  messageAlertsEnabled?: boolean;
  messagingPaused?: boolean;
}

export interface LastMessage {
  id: number;
  senderId: number;
  senderName: string;
  body: string | null;
  photoUrl: string | null;
  kind: 'text' | 'photo';
  createdAt: string;
}

export interface Conversation {
  id: number;
  kind: 'group' | 'private';
  name: string | null;
  createdBy: number;
  archived?: boolean;
  members: Member[];
  unreadCount: number;
  lastMessage: LastMessage | null;
  createdAt: string;
  updatedAt: string;
}

export interface Reaction {
  emoji: string;
  count: number;
  mine: boolean;
  userIds: number[];
}

export interface ChatMessage {
  id: number;
  conversationId: number;
  senderId: number;
  senderName: string;
  body: string | null;
  photoUrl: string | null;
  kind: 'text' | 'photo';
  replyToId: number | null;
  replyTo: {
    id: number;
    senderName: string | null;
    kind: 'text' | 'photo' | null;
    body: string | null;
    available: boolean;
  } | null;
  reactions: Reaction[];
  seenBy: number[];
  createdAt: string;
}

export interface PhotoItem {
  id: number;
  senderId: number;
  senderName: string;
  body: string | null;
  photoUrl: string | null;
  kind: 'text' | 'photo';
  createdAt: string;
}

export interface CallRecord {
  id: number;
  conversationId: number | null;
  callerId: number;
  calleeId: number;
  kind: 'voice' | 'video';
  status: 'ringing' | 'accepted' | 'declined' | 'ended' | 'missed';
  other: Member | null;
  caller: Member | null;
  createdAt: string;
  updatedAt: string;
  endedAt: string | null;
}

export interface CallSignal {
  id: number;
  senderId: number;
  kind: 'offer' | 'answer' | 'ice-candidate' | 'hangup';
  payload: Record<string, unknown>;
  createdAt: string;
}

export type GroupCallStatus = 'ringing' | 'active' | 'ended' | 'missed';
export type GroupParticipantStatus = 'invited' | 'joined' | 'declined' | 'left';

export interface GroupCallParticipant {
  user: Member;
  status: GroupParticipantStatus;
  joinedAt: string | null;
  leftAt: string | null;
}

export interface GroupCallRecord {
  id: number;
  conversationId: number;
  conversationName: string | null;
  conversationKind: 'group' | 'private' | null;
  starterId: number;
  starter: Member | null;
  kind: 'voice' | 'video';
  status: GroupCallStatus;
  participants: GroupCallParticipant[];
  createdAt: string;
  updatedAt: string;
  endedAt: string | null;
}

export interface GroupCallSignal {
  id: number;
  senderId: number;
  recipientId: number | null;
  kind: 'offer' | 'answer' | 'ice-candidate' | 'hangup' | 'join' | 'leave';
  payload: Record<string, unknown>;
  createdAt: string;
}

export type ReportReason = 'Spam links' | 'Off-topic / spam' | 'Impersonation' | 'Other';
export type ReportStatus = 'open' | 'resolved';
export type ReportResolution = 'dismissed' | 'suspended' | 'message_removed' | null;

export interface ReportItem {
  id: number;
  messageId: number | null;
  conversationId: number;
  conversationName: string;
  reporterId: number;
  reporterName: string;
  reportedUserId: number;
  reportedUserName: string;
  reason: ReportReason;
  note: string | null;
  status: ReportStatus;
  resolution: ReportResolution;
  resolvedByName: string | null;
  resolvedAt: string | null;
  messageBody: string | null;
  messageKind: 'text' | 'photo' | null;
  messageDeleted: boolean;
  createdAt: string;
}

export interface AdminOverview {
  activeUsers: number;
  joinedThisWeek: number;
  activeGroups: number;
  groupsCreatedToday: number;
  ongoingCalls: number;
  ongoingVideoCalls: number;
  ongoingAudioCalls: number;
  openReports: number;
}

export interface AdminGroup {
  id: number;
  name: string | null;
  memberCount: number;
  createdAt: string;
  lastMessageAt: string | null;
  creatorName: string | null;
  archived: boolean;
}

export interface ServerPreferences {
  readReceiptsEnabled: boolean;
  showOnlineStatus: boolean;
  messageAlertsEnabled?: boolean;
}

export type SystemRetentionPeriod = '30 days' | '90 days' | '6 months' | '1 year' | 'forever';

export interface SystemSettings {
  allowSignUp: boolean;
  requireEmailVerification: boolean;
  retentionPeriod: SystemRetentionPeriod;
  maxUploadMb: number;
  videoCallsEnabled: boolean;
  maxGroupCallParticipants: number;
}

export interface MemberSettings {
  allowSignUp: boolean;
  videoCallsEnabled: boolean;
  maxUploadMb: number;
  maxGroupCallParticipants: number;
}

export interface FamilyChild {
  member: Member;
  familyRole: string;
  alertCount: number;
  conversationCount: number;
  blocked: { id: number; login: string; fullName: string }[];
}

export interface FamilyConversation {
  id: number;
  kind: 'group' | 'private';
  name: string | null;
  archived: boolean;
  members: Member[];
  lastMessage: LastMessage | null;
  flagged: boolean;
  flagKind: 'unknown' | 'report' | null;
}

export interface SupervisorInfo {
  id: number;
  login: string;
  fullName: string;
}

