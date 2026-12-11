import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { environment } from '../../environments/environment';
import { ChatMessage, Conversation, Member, PhotoItem, CallRecord, CallSignal, GroupCallRecord, GroupCallSignal, ReportItem, ReportReason, AdminOverview, AdminGroup, ServerPreferences, SystemSettings, MemberSettings, FamilyChild, FamilyConversation, SupervisorInfo } from './models';

@Injectable({ providedIn: 'root' })
export class ChatService {
  private http = inject(HttpClient);
  private base = environment.apiUrl;

  listConversations(tab: string, search: string) {
    const params = new URLSearchParams({ tab, search });
    return this.http.get<{ conversations: Conversation[] }>(
      `${this.base}/conversations?${params.toString()}`
    );
  }

  getConversation(id: number) {
    return this.http.get<{ conversation: Conversation }>(`${this.base}/conversations/${id}`);
  }

  createGroup(name: string, memberIds: number[]) {
    return this.http.post<{ conversation: Conversation }>(`${this.base}/conversations`, {
      name,
      memberIds,
    });
  }

  createPrivate(memberId: number) {
    return this.http.post<{ conversation: Conversation }>(`${this.base}/conversations/private`, {
      memberId,
    });
  }

  addMembers(id: number, memberIds: number[]) {
    return this.http.post<{ conversation: Conversation }>(
      `${this.base}/conversations/${id}/members`,
      { memberIds }
    );
  }

  leaveGroup(id: number) {
    return this.http.post<{ left: boolean; deleted: boolean }>(
      `${this.base}/conversations/${id}/leave`,
      {}
    );
  }

  deleteGroup(id: number) {
    return this.http.delete<{ removed: boolean }>(`${this.base}/conversations/${id}`);
  }

  listMessages(id: number) {
    return this.http.get<{ messages: ChatMessage[] }>(`${this.base}/conversations/${id}/messages`);
  }

  sendMessage(id: number, body: string, photoDataUrl: string | null, replyToId?: number | null) {
    return this.http.post<{ message: ChatMessage }>(
      `${this.base}/conversations/${id}/messages`,
      { body, photoDataUrl, replyToId: replyToId ?? null }
    );
  }

  markSeen(id: number) {
    return this.http.post<{ seen: boolean }>(`${this.base}/conversations/${id}/seen`, {});
  }

  toggleReaction(messageId: number, emoji: string) {
    return this.http.post<{ message: ChatMessage }>(
      `${this.base}/messages/${messageId}/reactions`,
      { emoji }
    );
  }

  listPhotos(id: number) {
    return this.http.get<{ photos: PhotoItem[] }>(`${this.base}/conversations/${id}/photos`);
  }

  listMembers() {
    return this.http.get<{ members: Member[] }>(`${this.base}/members`);
  }

  searchMembers(q: string) {
    return this.http.get<{ members: Member[] }>(
      `${this.base}/members/search?q=${encodeURIComponent(q)}`
    );
  }

  createCall(calleeId: number, kind: 'voice' | 'video', conversationId?: number | null) {
    return this.http.post<{ call: CallRecord }>(`${this.base}/calls`, {
      calleeId,
      kind,
      conversationId: conversationId ?? null,
    });
  }

  listCalls() {
    return this.http.get<{ calls: CallRecord[] }>(`${this.base}/calls`);
  }

  listIncomingCalls() {
    return this.http.get<{ calls: CallRecord[] }>(`${this.base}/calls/incoming`);
  }

  getCall(id: number) {
    return this.http.get<{ call: CallRecord }>(`${this.base}/calls/${id}`);
  }

  acceptCall(id: number) {
    return this.http.post<{ call: CallRecord }>(`${this.base}/calls/${id}/accept`, {});
  }

  declineCall(id: number) {
    return this.http.post<{ call: CallRecord }>(`${this.base}/calls/${id}/decline`, {});
  }

  endCall(id: number) {
    return this.http.post<{ call: CallRecord }>(`${this.base}/calls/${id}/end`, {});
  }

  listCallSignals(id: number, after: number) {
    return this.http.get<{ call: CallRecord; signals: CallSignal[] }>(
      `${this.base}/calls/${id}/signals?after=${after}`
    );
  }

  sendCallSignal(id: number, kind: string, payload: Record<string, unknown>) {
    return this.http.post<{ signal: CallSignal }>(`${this.base}/calls/${id}/signals`, {
      kind,
      payload,
    });
  }

  // ---------- Group calls (mesh WebRTC, signalling by polling) ----------
  createGroupCall(conversationId: number, kind: 'voice' | 'video') {
    return this.http.post<{ groupCall: GroupCallRecord }>(`${this.base}/group-calls`, {
      conversationId,
      kind,
    });
  }

  listGroupCalls() {
    return this.http.get<{ groupCalls: GroupCallRecord[] }>(`${this.base}/group-calls`);
  }

  listIncomingGroupCalls() {
    return this.http.get<{ groupCalls: GroupCallRecord[] }>(`${this.base}/group-calls/incoming`);
  }

  listActiveGroupCalls() {
    return this.http.get<{ groupCalls: GroupCallRecord[] }>(`${this.base}/group-calls/active`);
  }

  getGroupCall(id: number) {
    return this.http.get<{ groupCall: GroupCallRecord }>(`${this.base}/group-calls/${id}`);
  }

  joinGroupCall(id: number) {
    return this.http.post<{ groupCall: GroupCallRecord }>(`${this.base}/group-calls/${id}/join`, {});
  }

  declineGroupCall(id: number) {
    return this.http.post<{ groupCall: GroupCallRecord }>(`${this.base}/group-calls/${id}/decline`, {});
  }

  leaveGroupCall(id: number) {
    return this.http.post<{ groupCall: GroupCallRecord }>(`${this.base}/group-calls/${id}/leave`, {});
  }

  endGroupCall(id: number) {
    return this.http.post<{ groupCall: GroupCallRecord }>(`${this.base}/group-calls/${id}/end`, {});
  }

  listGroupCallSignals(id: number, after: number) {
    return this.http.get<{ groupCall: GroupCallRecord; signals: GroupCallSignal[] }>(
      `${this.base}/group-calls/${id}/signals?after=${after}`
    );
  }

  sendGroupCallSignal(id: number, kind: string, payload: Record<string, unknown>, recipientId?: number) {
    return this.http.post<{ signal: GroupCallSignal }>(`${this.base}/group-calls/${id}/signals`, {
      kind,
      payload,
      recipientId: recipientId ?? null,
    });
  }

  createMember(login: string, fullName: string, password: string, role: string) {
    return this.http.post<{ member: Member }>(`${this.base}/members`, {
      login,
      fullName,
      password,
      role,
    });
  }

  disableMember(id: number) {
    return this.http.post<{ member: Member }>(`${this.base}/members/${id}/disable`, {});
  }

  enableMember(id: number) {
    return this.http.post<{ member: Member }>(`${this.base}/members/${id}/enable`, {});
  }

  removeMember(id: number) {
    return this.http.delete<{ removed: boolean }>(`${this.base}/members/${id}`);
  }

  changePassword(currentPassword: string, newPassword: string) {
    return this.http.post<{ token: string; user: Member }>(
      `${this.base}/auth/change-password`,
      { currentPassword, newPassword }
    );
  }

  updateName(fullName: string) {
    return this.http.patch<{ user: Member }>(`${this.base}/members/me`, { fullName });
  }

  updateMe(body: { fullName?: string; readReceiptsEnabled?: boolean; showOnlineStatus?: boolean; messageAlertsEnabled?: boolean }) {
    return this.http.patch<{ user: Member }>(`${this.base}/members/me`, body);
  }

  updatePreferences(prefs: ServerPreferences) {
    return this.updateMe(prefs);
  }

  getAdminOverview() {
    return this.http.get<{ overview: AdminOverview }>(`${this.base}/admin/overview`);
  }

  listAdminGroups(q: string) {
    const params = new URLSearchParams({ q });
    return this.http.get<{ groups: AdminGroup[] }>(`${this.base}/admin/groups?${params.toString()}`);
  }

  deleteAdminGroup(id: number) {
    return this.http.delete<{ removed: boolean }>(`${this.base}/admin/groups/${id}`);
  }

  archiveAdminGroup(id: number) {
    return this.http.post<{ archived: boolean }>(`${this.base}/admin/groups/${id}/archive`, {});
  }

  restoreAdminGroup(id: number) {
    return this.http.post<{ archived: boolean }>(`${this.base}/admin/groups/${id}/restore`, {});
  }

  setMemberRole(id: number, role: string) {
    return this.http.patch<{ member: Member }>(`${this.base}/members/${id}/role`, { role });
  }

  getSystemSettings() {
    return this.http.get<{ settings: SystemSettings }>(`${this.base}/admin/settings`);
  }

  saveSystemSettings(settings: SystemSettings) {
    return this.http.patch<{ settings: SystemSettings }>(`${this.base}/admin/settings`, settings);
  }

  getMemberSettings() {
    return this.http.get<{ settings: MemberSettings }>(`${this.base}/settings`);
  }

  listFamilyMembers() {
    return this.http.get<{ supervisor: Member | null; children: FamilyChild[] }>(`${this.base}/family/members`);
  }

  searchFamily(q: string) {
    return this.http.get<{ members: (Member & { linked: boolean })[] }>(
      `${this.base}/family/search?q=${encodeURIComponent(q)}`
    );
  }

  linkFamilyMember(supervisedId: number) {
    return this.http.post<{ linked: boolean }>(`${this.base}/family/links`, { supervisedId });
  }

  unlinkFamilyMember(supervisedId: number) {
    return this.http.delete<{ removed: boolean }>(`${this.base}/family/links/${supervisedId}`);
  }

  getFamilyCheckIn(supervisedId: number) {
    return this.http.get<{ child: Member; conversations: FamilyConversation[]; flaggedCount: number; activeChats: number }>(
      `${this.base}/family/check-in/${supervisedId}`
    );
  }

  getFamilyCheckInMessages(supervisedId: number, conversationId: number) {
    return this.http.get<{ messages: ChatMessage[] }>(
      `${this.base}/family/check-in/${supervisedId}/messages/${conversationId}`
    );
  }

  setMessagingPaused(supervisedId: number, paused: boolean) {
    return this.http.post<{ messagingPaused: boolean }>(
      `${this.base}/family/check-in/${supervisedId}/pause`,
      { paused }
    );
  }

  blockFamilyContact(supervisedId: number, blockedUserId: number) {
    return this.http.post<{ blocked: boolean }>(`${this.base}/family/blocks`, { supervisedId, blockedUserId });
  }

  unblockFamilyContact(supervisedId: number, blockedUserId: number) {
    return this.http.delete<{ blocked: boolean }>(`${this.base}/family/blocks/${supervisedId}/${blockedUserId}`);
  }

  getMySupervisor() {
    return this.http.get<{ supervisor: SupervisorInfo | null }>(`${this.base}/family/my-supervisor`);
  }

  listReports(status: 'open' | 'resolved' | 'all') {
    return this.http.get<{ reports: ReportItem[]; openCount: number }>(
      `${this.base}/reports?status=${status}`
    );
  }

  createReport(messageId: number, reason: ReportReason, note: string | null) {
    return this.http.post<{ report: ReportItem; duplicate: boolean; message?: string }>(
      `${this.base}/reports`,
      { messageId, reason, note }
    );
  }

  dismissReport(id: number) {
    return this.http.post<{ report: ReportItem }>(`${this.base}/reports/${id}/dismiss`, {});
  }

  suspendReport(id: number) {
    return this.http.post<{ report: ReportItem }>(`${this.base}/reports/${id}/suspend`, {});
  }

  removeMessageReport(id: number) {
    return this.http.post<{ report: ReportItem }>(`${this.base}/reports/${id}/remove-message`, {});
  }

  deleteMessage(id: number) {
    return this.http.delete<{ removed: boolean }>(`${this.base}/messages/${id}`);
  }

  // Photos are fetched as authenticated blobs (a plain <img> request sends no
  // Authorization header, so the bare /api/uploads URL 401s). Object URLs
  // are cached per photo URL and revoked when the component is destroyed.
  // Photos stored on Cloudinary already carry a full https URL, so those
  // are fetched straight from the CDN with no auth header.
  fetchPhoto(photoUrl: string) {
    if (photoUrl.startsWith('http://') || photoUrl.startsWith('https://')) {
      return this.http.get(photoUrl, { responseType: 'blob' });
    }
    const origin = this.base.replace(/\/api$/, '');
    return this.http.get(`${origin}${photoUrl}`, { responseType: 'blob' });
  }

  photoSrc(photoUrl: string | null): string {
    if (!photoUrl) return '';
    if (photoUrl.startsWith('http://') || photoUrl.startsWith('https://')) return photoUrl;
    const origin = this.base.replace(/\/api$/, '');
    return `${origin}${photoUrl}`;
  }
}
