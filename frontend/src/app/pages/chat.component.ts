import { ChangeDetectorRef, Component, ElementRef, HostListener, OnDestroy, OnInit, ViewChild, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { AuthService } from '../core/auth.service';
import { ChatService } from '../core/chat.service';
import { PushService, PushStatus } from '../core/push.service';
import { ChatMessage, Conversation, Member, PhotoItem, CallRecord, GroupCallParticipant, GroupCallRecord, ReportItem, ReportReason, AdminOverview, AdminGroup, SystemSettings, MemberSettings, FamilyChild, FamilyConversation } from '../core/models';
import { avatarGradient as gradientForId, avatarTextColor as textColorForId, initials as initialsFor } from '../core/avatar';

const EMOJIS = [
  '😀', '😂', '😊', '😍', '🥰', '😘', '😉', '😎',
  '🤗', '😢', '😭', '😮', '😴', '🤔', '🙏', '👍',
  '👏', '❤️', '💔', '🔥', '🎉', '🎂', '🌹', '☀️',
  '🌙', '⭐', '🍕', '☕', '🏠', '🚗', '🐶', '🐱',
];
const QUICK_EMOJIS = ['❤️', '😂', '😊', '👍', '🙏', '🎉', '😋', '🥰'];
const REACT_EMOJIS = ['❤️', '😂', '😮', '😢', '🙏', '👍'];
const REPORT_REASONS: ReportReason[] = ['Spam links', 'Off-topic / spam', 'Impersonation', 'Other'];

// One rendered message bubble with every display value precomputed.
// The template used to call dayKey/dayLabel/isGrouped/gradientForMember/
// initials/isEmojiOnly/timeLabel/seenTicks/canDeleteMessage for every
// bubble on every change-detection cycle, and the 3-second poll replaced
// the whole messages array with fresh objects, so Angular destroyed and
// recreated every bubble DOM node (photos included) on every poll and
// re-evaluated all of it on every keypress in the composer. On a phone in
// a long chat that made typing lag badly. Now: trackBy reuses the DOM
// nodes, polls that return identical data change nothing, and the
// template only reads plain fields.
interface MessageView {
  msg: ChatMessage;
  showDay: boolean;
  dayLabel: string;
  grouped: boolean;
  mine: boolean;
  emojiOnly: boolean;
  timeLabel: string;
  ticks: string;
  senderInitials: string;
  senderGradient: string;
  senderTextColor: string;
  canDelete: boolean;
}

@Component({
  selector: 'app-chat',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './chat.component.html',
})
export class ChatComponent implements OnInit, OnDestroy {
  private auth = inject(AuthService);
  private chat = inject(ChatService);
  private push = inject(PushService);
  private router = inject(Router);
  private cd = inject(ChangeDetectorRef);

  // Angular 22 defaults to zoneless change detection, so async callbacks
  // (HTTP, polling) do not always refresh the view on their own. Force a
  // check after async state changes; harmless if the view is already fresh.
  private refreshView() {
    try {
      this.cd.detectChanges();
    } catch {
      // View already destroyed (navigated away).
    }
  }

  @ViewChild('messagesEl') messagesEl?: ElementRef<HTMLDivElement>;
  @ViewChild('composerEl') composerEl?: ElementRef<HTMLTextAreaElement>;
  @ViewChild('sendBtnEl') sendBtnEl?: ElementRef<HTMLButtonElement>;

  me: Member | null = null;
  view: 'chats' | 'family' | 'photos' | 'calls' | 'settings' | 'admin' = 'chats';
  settingsBackTarget: 'chats' | 'admin' = 'chats';
  tab: 'all' | 'groups' | 'private' = 'all';
  search = '';
  conversations: Conversation[] = [];
  members: Member[] = [];
  selected: Conversation | null = null;
  messages: ChatMessage[] = [];
  messageViews: MessageView[] = [];
  photos: PhotoItem[] = [];
  allPhotos: PhotoItem[] = [];
  loading = false;
  error = '';
  toast = '';

  composerText = '';
  photoDataUrl: string | null = null;
  photoName = '';
  // The message the composer is replying to (set by swiping a bubble).
  replyTo: ChatMessage | null = null;
  emojiPickerOpen = false;
  reactMenuFor: number | null = null;
  sending = false;
  detailsOpen = false;
  avatarMenuOpen = false;
  // Admin ⋯ row menus (Users + Groups tables): one open at a time.
  rowMenuFor: { kind: 'user' | 'group'; id: number } | null = null;
  rowMenuUpward = false;
  callMenuOpen = false;

  showNewChat = false;
  newChatMode: 'group' | 'private' = 'group';
  newGroupName = '';
  pickedMemberIds: number[] = [];
  newChatError = '';

  showAddMembers = false;
  addPickedIds: number[] = [];
  addError = '';

  showCreateMember = false;
  createLogin = '';
  createName = '';
  createPassword = '';
  createRole = 'member';
  createError = '';
  createBusy = false;

  callMuted = false;
  callCameraOff = false;
  callSpeakerOn = true;
  callElapsedLabel = '00:00';
  groupCallElapsedLabel = '00:00';
  screenSharing = false;
  private callStartedAt: number | null = null;
  private callTimer: ReturnType<typeof setInterval> | null = null;
  private groupCallStartedAt: number | null = null;
  private groupCallTimer: ReturnType<typeof setInterval> | null = null;
  private screenStream: MediaStream | null = null;
  private savedCameraTrack: MediaStreamTrack | null = null;

  // Group calls (mesh WebRTC, one peer connection per other joined participant).
  // The offerer for a pair is the member with the lower user id, so two
  // members joining at the same time never both offer to each other.
  activeGroupCall: {
    id: number;
    kind: 'voice' | 'video';
    conversationId: number;
    conversationName: string;
    starterId: number;
    status: 'ringing' | 'connecting' | 'connected';
    participants: GroupCallParticipant[];
  } | null = null;
  incomingGroupCall: GroupCallRecord | null = null;
  activeGroupCallForSelected: GroupCallRecord | null = null;
  groupCallError = '';
  private groupPeers = new Map<number, { pc: RTCPeerConnection; stream: MediaStream | null; connected: boolean }>();
  private groupLocalStream: MediaStream | null = null;
  private groupLastSignalId = 0;
  private groupPollTimer: ReturnType<typeof setInterval> | null = null;
  private groupCallEndSent = false;

  // Real 1-to-1 calls (WebRTC, signalling by polling). Group calls come later.
  activeCall: {
    id: number;
    kind: 'voice' | 'video';
    direction: 'outgoing' | 'incoming';
    peer: Member;
    conversationId: number | null;
    status: 'ringing' | 'connecting' | 'connected';
  } | null = null;
  incomingCall: CallRecord | null = null;
  callError = '';
  callHistory: CallRecord[] = [];
  private peerConnection: RTCPeerConnection | null = null;
  private localStream: MediaStream | null = null;
  private remoteStream: MediaStream | null = null;
  private lastSignalId = 0;
  private callPollTimer: ReturnType<typeof setInterval> | null = null;
  private incomingTimer: ReturnType<typeof setInterval> | null = null;
  private callEndSent = false;

  // Member search (find someone to add or chat with, even if no shared chat yet).
  newChatSearch = '';
  addSearch = '';
  searchResults: Member[] = [];

  settingsName = '';
  currentPassword = '';
  newPassword = '';
  settingsError = '';
  settingsDone = '';
  showEditProfile = false;

  // Message alerts are a server-side account setting (so push can
  // respect them); the ringtone stays device-local.
  messageAlertsEnabled = true;
  callRingtoneEnabled = true;
  // Web Push state on THIS device, shown in Account & Settings.
  pushStatus: PushStatus = 'off';
  pushBusy = false;
  pushTestBusy = false;
  private pushEnsuredForUserId: number | null = null;
  private alertsReconciled = false;
  // Chat to open from a notification tap (/?chat=<id>), once loaded.
  private pendingChatId: number | null = null;
  // Server-side preferences, from the signed-in user record.
  readReceiptsEnabled = true;
  showOnlineStatus = true;
  private audioCtx: AudioContext | null = null;
  private notifiedConversations = new Map<number, number>();
  private notificationsInitialised = false;

  // Admin console (admin/superuser; all figures come from the API).
  adminDenied = false;
  adminTab: 'overview' | 'users' | 'groups' | 'reports' | 'system-settings' | 'family' = 'overview';
  adminReturnTab: 'overview' | 'users' | 'groups' | 'reports' | 'system-settings' | 'family' = 'overview';
  adminOverview: AdminOverview | null = null;
  adminGroups: AdminGroup[] = [];
  adminGroupSearch = '';
  adminGroupFilter: 'all' | 'active' | 'archived' = 'all';
  adminUserSearch = '';
  adminUserFilter: 'all' | 'active' | 'suspended' = 'all';
  reports: ReportItem[] = [];
  reportFilter: 'open' | 'resolved' | 'all' = 'open';
  openReportsCount = 0;
  adminError = '';
  private adminPollTimer: ReturnType<typeof setInterval> | null = null;

  // System settings (superuser only) and the member-visible settings that
  // gate video calls and photo size.
  systemSettings: SystemSettings | null = null;
  systemSettingsError = '';
  systemSettingsSaved = false;
  memberSettings: MemberSettings = {
    allowSignUp: true,
    videoCallsEnabled: true,
    maxUploadMb: 25,
    maxGroupCallParticipants: 25,
  };
  // Family & Check-in (superuser only).
  familySupervisor: Member | null = null;
  familyChildren: FamilyChild[] = [];
  familyError = '';
  familySearch = '';
  familySearchResults: (Member & { linked: boolean })[] = [];
  familyCandidate: (Member & { linked: boolean }) | null = null;
  selectedChild: FamilyChild | null = null;
  checkIn: { child: Member; conversations: FamilyConversation[]; flaggedCount: number; activeChats: number } | null = null;
  checkInMessages: ChatMessage[] = [];
  checkInSelectedConversation: FamilyConversation | null = null;
  checkInError = '';

  // ---------- Role helpers ----------
  isAdminOrSuper(): boolean {
    return this.me?.role === 'admin' || this.me?.role === 'superuser';
  }

  isSuperuser(): boolean {
    return this.me?.role === 'superuser';
  }

  roleLabel(m: Member): string {
    if (m.role === 'superuser') return 'Super user';
    if (m.role === 'admin') return 'Admin';
    return 'Member';
  }

  videoCallsEnabled(): boolean {
    return this.memberSettings.videoCallsEnabled !== false;
  }

  maxUploadMb(): number {
    return this.memberSettings.maxUploadMb || 25;
  }

  // Moderation reports (report a message from the message menu).
  reportMenuFor: number | null = null;
  showReportDialog = false;
  reportTarget: ChatMessage | null = null;
  reportReason: ReportReason = 'Spam links';
  reportNote = '';
  reportError = '';
  reportBusy = false;
  reportReasons = REPORT_REASONS;
  private pickedCache = new Map<number, Member>();

  private listTimer: ReturnType<typeof setInterval> | null = null;
  private messagesTimer: ReturnType<typeof setInterval> | null = null;
  private lastMessageCount = 0;
  // Signatures of what is already on screen. A poll that returns the same
  // signature changes nothing: no array replacement, no change detection.
  private messagesSig = '';
  private conversationsSig = '';
  private membersSig = '';
  private photosSig = '';
  private allPhotosSig = '';
  private callHistorySig = '';
  private searchTimer: ReturnType<typeof setTimeout> | null = null;

  emojis = EMOJIS;
  quickEmojis = QUICK_EMOJIS;
  reactEmojis = REACT_EMOJIS;

  ngOnInit() {
    this.loadDevicePrefs();
    try {
      const chatParam = Number(new URLSearchParams(window.location.search).get('chat'));
      if (Number.isInteger(chatParam) && chatParam > 0) this.pendingChatId = chatParam;
    } catch {
      // No deep link; open on the chat list as usual.
    }
    void this.push.ensureRegistration();
    void this.refreshPushStatus();
    this.me = this.auth.currentUser;
    if (this.me) {
      this.syncPrefsFromMe(this.me);
      this.settingsName = this.me.fullName;
    }
    // Always refresh who I am from the server: a role or name change made
    // elsewhere (Admin console, another session) only took effect on the
    // next sign-in, because the stored login user kept the old values —
    // so a freshly promoted admin saw no Delete option until re-login.
    // The subscription keeps this.me fresh whenever the answer arrives.
    this.auth.loadMe();
    this.auth.user$.subscribe((u) => {
      const identityChanged = (u?.id ?? null) !== (this.me?.id ?? null) || u?.role !== this.me?.role;
      this.me = u;
      if (u) {
        this.syncPrefsFromMe(u);
        this.settingsName = u.fullName;
        this.reconcileAlertsPreference(u);
        // Already-granted permission + alerts on: silently make sure
        // this device is registered for push (no prompt can appear).
        if (
          u.messageAlertsEnabled !== false &&
          this.messageAlertsEnabled &&
          this.pushEnsuredForUserId !== u.id
        ) {
          this.pushEnsuredForUserId = u.id;
          void this.push.ensureRegistered().then(() => this.refreshPushStatus());
        }
      }
      // Bubble fields (mine, ticks, Delete) depend on who I am; if the
      // signed-in user only arrived after the messages, rebuild them.
      if (identityChanged && this.messages.length > 0) {
        this.rebuildMessageViews();
        this.refreshView();
      }
    });
    this.refreshAll(false);
    this.loadMemberSettings();
    this.listTimer = setInterval(() => this.refreshAll(true), 5000);
    this.messagesTimer = setInterval(() => {
      if (this.selected && this.view === 'chats') this.loadMessages(true);
    }, 3000);
    this.checkIncoming();
    this.checkGroupCalls();
    this.incomingTimer = setInterval(() => {
      this.checkIncoming();
      this.checkGroupCalls();
    }, 3000);
  }

  ngOnDestroy() {
    if (this.listTimer) clearInterval(this.listTimer);
    if (this.messagesTimer) clearInterval(this.messagesTimer);
    if (this.incomingTimer) clearInterval(this.incomingTimer);
    this.clearPressTimer();
    this.onMsgPressEnd();
    this.stopAdminPolling();
    this.stopCallTimer();
    this.stopGroupCallTimer();
    this.stopCallPolling();
    this.stopCallMedia();
    this.stopGroupPolling();
    this.stopGroupMedia();
    this.clearPhotoRetryTimers();
    this.revokePhotoUrls();
  }

  refreshAll(quiet: boolean) {
    this.loadConversations(quiet);
    this.loadMembers();
    if (this.view === 'photos') this.loadAllPhotos();
    if (this.view === 'calls') this.loadCallHistory();
  }

  loadMemberSettings() {
    this.chat.getMemberSettings().subscribe({
      next: (res) => {
        this.memberSettings = res.settings;
        this.refreshView();
      },
      error: () => {},
    });
  }

  loadConversations(quiet: boolean) {
    this.chat.listConversations(this.tab, this.search).subscribe({
      next: (res) => {
        for (const conv of res.conversations) {
          const lastId = conv.lastMessage?.id;
          if (
            this.notificationsInitialised &&
            lastId &&
            this.notifiedConversations.get(conv.id) !== lastId
          ) {
            this.notifyNewMessage(conv);
          }
          if (lastId) this.notifiedConversations.set(conv.id, lastId);
        }
        this.notificationsInitialised = true;
        if (this.pendingChatId) {
          const target = res.conversations.find((c) => c.id === this.pendingChatId);
          this.pendingChatId = null;
          if (target) {
            this.conversations = res.conversations;
            this.conversationsSig = this.conversationsSignature(res.conversations);
            this.selectConversation(target);
            return;
          }
        }
        const sig = this.conversationsSignature(res.conversations);
        if (sig === this.conversationsSig) return; // nothing on screen changed
        this.conversationsSig = sig;
        this.conversations = res.conversations;
        if (this.selected) {
          const fresh = res.conversations.find((c) => c.id === this.selected!.id);
          if (fresh) {
            const memberIdsChanged =
              fresh.members.map((m) => m.id).join(',') !== this.selected.members.map((m) => m.id).join(',');
            this.selected = fresh;
            // Seen ticks depend on who is in the chat.
            if (memberIdsChanged && this.messages.length > 0) this.rebuildMessageViews();
          }
        }
        this.refreshView();
      },
      error: () => {
        if (!quiet) this.error = 'Could not load your chats. Check the backend is running.';
      },
    });
  }

  loadMembers() {
    this.chat.listMembers().subscribe({
      next: (res) => {
        const sig = this.membersSignature(res.members);
        if (sig === this.membersSig) return;
        this.membersSig = sig;
        this.members = res.members;
        this.refreshView();
      },
      error: () => {},
    });
  }

  // ---------- Settings preferences (device-local + server-side) ----------
  private loadDevicePrefs() {
    try {
      const alerts = localStorage.getItem('restone_message_alerts');
      if (alerts !== null) this.messageAlertsEnabled = alerts === 'true';
      const ringtone = localStorage.getItem('restone_call_ringtone');
      if (ringtone !== null) this.callRingtoneEnabled = ringtone === 'true';
    } catch {
      // Storage unavailable: keep the ON defaults for this session.
    }
  }

  private saveDevicePrefs() {
    try {
      localStorage.setItem('restone_message_alerts', String(this.messageAlertsEnabled));
      localStorage.setItem('restone_call_ringtone', String(this.callRingtoneEnabled));
    } catch {
      // Storage unavailable: the toggles still work for this session.
    }
  }

  private syncPrefsFromMe(u: Member) {
    this.settingsName = u.fullName;
    this.readReceiptsEnabled = u.readReceiptsEnabled !== false;
    this.showOnlineStatus = u.showOnlineStatus !== false;
    if (u.messageAlertsEnabled !== undefined) {
      this.messageAlertsEnabled = u.messageAlertsEnabled !== false;
    }
  }

  // Message alerts used to be device-local. If this device had them
  // turned off before the server setting existed, carry that choice to
  // the account once instead of silently turning alerts back on.
  private reconcileAlertsPreference(u: Member) {
    if (this.alertsReconciled) return;
    this.alertsReconciled = true;
    try {
      if (localStorage.getItem('restone_alerts_synced') === 'true') return;
      const local = localStorage.getItem('restone_message_alerts');
      localStorage.setItem('restone_alerts_synced', 'true');
      if (local === 'false' && u.messageAlertsEnabled !== false) {
        this.messageAlertsEnabled = false;
        this.chat.updateMe({ messageAlertsEnabled: false }).subscribe({
          next: (res) => {
            this.auth.setUser(res.user);
            this.me = res.user;
          },
          error: () => {},
        });
      }
    } catch {
      // Storage unavailable: the server setting stands.
    }
  }

  async refreshPushStatus() {
    this.pushStatus = await this.push.status();
    this.refreshView();
  }

  pushStatusText(): string {
    switch (this.pushStatus) {
      case 'enabled':
        return 'Notifications are on for this device.';
      case 'blocked':
        return 'Notifications are blocked in this browser. Allow notifications for this site in the browser settings, then come back here.';
      case 'ios-not-installed':
        return 'On iPhone or iPad, add Re-Stone Chat to your Home Screen first, then open it from there to turn on notifications.';
      case 'unsupported':
        return 'This browser does not support notifications.';
      default:
        return 'Notifications are not set up on this device yet.';
    }
  }

  // The Enable button in Settings: turn the account setting on and
  // subscribe this device (the tap lets the browser ask permission).
  async enablePushOnDevice() {
    if (this.pushBusy) return;
    this.pushBusy = true;
    try {
      this.messageAlertsEnabled = true;
      this.saveDevicePrefs();
      this.saveAlertsPreference(true);
      this.pushStatus = await this.push.enable();
      if (this.pushStatus === 'enabled') {
        this.showToast('Notifications are on for this device.');
      } else if (this.pushStatus === 'blocked') {
        this.showToast('Notifications are blocked in this browser settings.');
      } else if (this.pushStatus === 'ios-not-installed') {
        this.showToast('Add Re-Stone Chat to your Home Screen first, then open it from there.');
      } else if (this.pushStatus === 'unsupported') {
        this.showToast('This browser does not support notifications.');
      }
    } finally {
      this.pushBusy = false;
      this.refreshView();
    }
  }

  async sendTestNotification() {
    if (this.pushTestBusy) return;
    this.pushTestBusy = true;
    try {
      const sent = await this.push.sendTest();
      this.showToast(
        sent > 0
          ? 'Test notification sent. It should appear in a few seconds.'
          : 'No device is subscribed yet. Enable notifications on this device first.'
      );
    } catch {
      this.showToast('Could not send the test notification. Check the connection and try again.');
    } finally {
      this.pushTestBusy = false;
      this.refreshView();
    }
  }

  private saveAlertsPreference(enabled: boolean) {
    this.chat.updateMe({ messageAlertsEnabled: enabled }).subscribe({
      next: (res) => {
        this.auth.setUser(res.user);
        this.me = res.user;
      },
      error: (err) => {
        this.messageAlertsEnabled = !enabled;
        this.saveDevicePrefs();
        this.showToast(err?.error?.error || 'Could not save that setting.');
        this.refreshView();
      },
    });
  }

  toggleMessageAlerts() {
    this.messageAlertsEnabled = !this.messageAlertsEnabled;
    this.saveDevicePrefs();
    const enabled = this.messageAlertsEnabled;
    if (enabled) {
      // Start the permission request straight from the tap, before any
      // network call, so the browser still counts it as user-initiated.
      void this.enablePushOnDevice();
    } else {
      void this.push.disable().then(() => this.refreshPushStatus());
      this.saveAlertsPreference(false);
    }
    this.refreshView();
  }

  toggleCallRingtone() {
    this.callRingtoneEnabled = !this.callRingtoneEnabled;
    this.saveDevicePrefs();
    if (this.callRingtoneEnabled) this.playChime();
    this.refreshView();
  }

  toggleReadReceipts() {
    const next = !this.readReceiptsEnabled;
    this.readReceiptsEnabled = next;
    this.chat
      .updatePreferences({ readReceiptsEnabled: next, showOnlineStatus: this.showOnlineStatus })
      .subscribe({
        next: (res) => {
          this.auth.setUser(res.user);
          this.me = res.user;
          this.syncPrefsFromMe(res.user);
          this.showToast('Your settings were saved.');
          this.refreshView();
        },
        error: (err) => {
          this.readReceiptsEnabled = !next;
          this.showToast(err?.error?.error || 'Could not save that setting.');
          this.refreshView();
        },
      });
  }

  toggleOnlineStatus() {
    const next = !this.showOnlineStatus;
    this.showOnlineStatus = next;
    this.chat
      .updatePreferences({ readReceiptsEnabled: this.readReceiptsEnabled, showOnlineStatus: next })
      .subscribe({
        next: (res) => {
          this.auth.setUser(res.user);
          this.me = res.user;
          this.syncPrefsFromMe(res.user);
          this.showToast('Your settings were saved.');
          this.refreshView();
        },
        error: (err) => {
          this.showOnlineStatus = !next;
          this.showToast(err?.error?.error || 'Could not save that setting.');
          this.refreshView();
        },
      });
  }

  // Short chime for an incoming call, made with Web Audio (no audio file).
  playChime() {
    if (!this.callRingtoneEnabled) return;
    try {
      const AC =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      if (!this.audioCtx) this.audioCtx = new AC();
      const ctx = this.audioCtx;
      if (ctx.state === 'suspended') void ctx.resume();
      const now = ctx.currentTime;
      [880, 1174.66].forEach((freq, i) => {
        const off = i * 0.22;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, now + off);
        gain.gain.exponentialRampToValueAtTime(0.18, now + off + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + off + 0.2);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + off);
        osc.stop(now + off + 0.22);
      });
    } catch {
      // Sound unavailable: the call banner still shows.
    }
  }

  // Desktop notification for a new message from someone else, only while
  // the tab is not focused. Clicking it focuses the app.
  private notifyNewMessage(conv: Conversation) {
    if (!this.messageAlertsEnabled || !this.me) return;
    // Push already notifies this device; do not pop a second one.
    if (this.pushStatus === 'enabled') return;
    if (typeof document !== 'undefined' && !document.hidden) return;
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    const last = conv.lastMessage;
    if (!last || last.senderId === this.me.id) return;
    try {
      const note = new Notification(last.senderName, {
        body: last.kind === 'photo' ? 'Photo message' : (last.body || '').slice(0, 120),
        tag: `restone-${conv.id}-${last.id}`,
      });
      note.onclick = () => {
        try {
          window.focus();
        } catch {
          // Focusing failed; the notification still closes.
        }
        note.close();
      };
    } catch {
      // Notifications unavailable in this browser.
    }
  }

  totalUnread(): number {
    return this.conversations.reduce((n, c) => n + c.unreadCount, 0);
  }

  // ---------- Display helpers (real data only) ----------
  displayName(conv: Conversation): string {
    if (conv.kind === 'group') return conv.name || 'Group chat';
    const other = conv.members.find((m) => m.id !== this.me?.id);
    return other ? other.fullName : 'Private chat';
  }

  displayInitials(conv: Conversation): string {
    return initialsFor(this.displayName(conv));
  }

  displayGradient(conv: Conversation): string {
    if (conv.kind === 'group') return gradientForId(0, true);
    const other = conv.members.find((m) => m.id !== this.me?.id);
    return gradientForId(other ? other.id : conv.id, false);
  }

  subtitle(conv: Conversation): string {
    if (conv.kind === 'group') {
      const online = conv.members.filter((m) => m.presence === 'online').length;
      return `${conv.members.length} members · ${online} online`;
    }
    const other = conv.members.find((m) => m.id !== this.me?.id);
    if (!other) return 'Private chat';
    if (other.presence === 'online') return 'Online';
    if (other.presence === 'away') return 'Away';
    return 'Offline';
  }

  isOnline(conv: Conversation): boolean {
    if (conv.kind !== 'private') return false;
    const other = conv.members.find((m) => m.id !== this.me?.id);
    return other?.presence === 'online';
  }

  memberGradient(m: Member): string {
    return gradientForId(m.id, false);
  }

  groupGradient(id: number): string {
    return gradientForId(id, true);
  }

  memberTextColor(m: Member): string {
    return textColorForId(m.id, false);
  }

  displayTextColor(conv: Conversation): string {
    if (conv.kind === 'group') return '#0B4D2E';
    const other = conv.members.find((m) => m.id !== this.me?.id);
    return textColorForId(other ? other.id : conv.id, false);
  }

  textColorForMember(id: number): string {
    return textColorForId(id, false);
  }

  gradientForMember(id: number): string {
    return gradientForId(id, false);
  }

  initials(name: string): string {
    return initialsFor(name);
  }

  // ---------- Drawer and menus (professional layout) ----------
  toggleDetails() {
    this.detailsOpen = !this.detailsOpen;
    if (this.detailsOpen) this.loadPhotos();
    this.refreshView();
  }

  closeDetails() {
    this.detailsOpen = false;
    this.refreshView();
  }

  toggleAvatarMenu() {
    this.avatarMenuOpen = !this.avatarMenuOpen;
    this.callMenuOpen = false;
    this.refreshView();
  }

  toggleCallMenu() {
    this.callMenuOpen = !this.callMenuOpen;
    this.avatarMenuOpen = false;
    this.refreshView();
  }

  closeMenus() {
    this.avatarMenuOpen = false;
    this.callMenuOpen = false;
  }

  // ---------- Admin ⋯ row menus ----------
  toggleRowMenu(kind: 'user' | 'group', id: number, event: MouseEvent): void {
    event.stopPropagation();
    if (this.rowMenuFor?.kind === kind && this.rowMenuFor.id === id) {
      this.rowMenuFor = null;
      this.refreshView();
      return;
    }
    const btn = event.currentTarget as HTMLElement | null;
    const rect = btn?.getBoundingClientRect();
    this.rowMenuUpward = !!rect && rect.bottom > window.innerHeight - 180;
    this.rowMenuFor = { kind, id };
    this.refreshView();
  }

  rowMenuOpen(kind: 'user' | 'group', id: number): boolean {
    return this.rowMenuFor?.kind === kind && this.rowMenuFor.id === id;
  }

  closeRowMenus(): void {
    if (this.rowMenuFor) {
      this.rowMenuFor = null;
      this.refreshView();
    }
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent): void {
    const target = event.target as HTMLElement;
    // The tap that ends a long-press must not close the reaction picker
    // it just opened (the click after pointerup lands on the bubble,
    // outside the picker).
    if (this.longPressFiredAt && Date.now() - this.longPressFiredAt < 1000) return;
    const inside = (selector: string): boolean => !!target.closest && !!target.closest(selector);
    if (!inside('.row-menu-wrap')) this.closeRowMenus();
    // Outside-click close for the avatar / call menus (the toggle buttons and
    // the menus themselves handle their own clicks, so they are excluded).
    if (!inside('.avatar-menu-wrap, .call-menu, .me-avatar-btn, .call-pill')) {
      const wasOpen = this.avatarMenuOpen || this.callMenuOpen;
      this.closeMenus();
      if (wasOpen) this.refreshView();
    }
    // Outside-click close for the small popups: the per-message reaction
    // picker, the per-message Report menu, and the composer emoji picker.
    // The modals already close on their backdrop; these three had no
    // outside-click handling, so once open they could only be closed by
    // pressing the same button again. Their toggle buttons and the popups
    // themselves are excluded, so opening one does not instantly close it.
    let popupsChanged = false;
    if (this.reactMenuFor !== null && !inside('.react-menu, .react-add')) {
      this.reactMenuFor = null;
      popupsChanged = true;
    }
    if (this.reportMenuFor !== null && !inside('.msg-menu, .msg-menu-btn')) {
      this.reportMenuFor = null;
      popupsChanged = true;
    }
    if (this.emojiPickerOpen && !inside('.emoji-picker, .emoji-btn')) {
      this.emojiPickerOpen = false;
      popupsChanged = true;
    }
    if (popupsChanged) this.refreshView();
  }

  openViewFromMenu(view: 'family' | 'photos' | 'calls' | 'settings') {
    this.closeMenus();
    this.switchView(view);
  }

  headerSubtitle(conv: Conversation): string {
    if (conv.kind === 'group') return this.subtitle(conv);
    const other = conv.members.find((m) => m.id !== this.me?.id);
    const presence = other?.presence === 'online' ? 'Online' : other?.presence === 'away' ? 'Away' : 'Offline';
    return `${presence} · Direct message`;
  }

  openAddPeopleFromCall() {
    const call = this.activeGroupCall;
    if (!call) return;
    const conv = this.conversations.find((c) => c.id === call.conversationId);
    if (conv) this.selected = conv;
    this.openAddMembers();
  }

  // ---------- Call timer (real elapsed time once connected) ----------
  private formatElapsed(ms: number): string {
    const total = Math.floor(ms / 1000);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const mm = String(m).padStart(2, '0');
    const ss = String(s).padStart(2, '0');
    return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
  }

  private ensureCallTimer() {
    if (!this.activeCall || this.activeCall.status !== 'connected' || this.callStartedAt) return;
    this.callStartedAt = Date.now();
    this.callElapsedLabel = '00:00';
    this.callTimer = setInterval(() => {
      if (this.callStartedAt) {
        this.callElapsedLabel = this.formatElapsed(Date.now() - this.callStartedAt);
        this.refreshView();
      }
    }, 1000);
  }

  private stopCallTimer() {
    if (this.callTimer) clearInterval(this.callTimer);
    this.callTimer = null;
    this.callStartedAt = null;
    this.callElapsedLabel = '00:00';
  }

  private ensureGroupCallTimer() {
    if (!this.activeGroupCall || this.activeGroupCall.status !== 'connected' || this.groupCallStartedAt) return;
    this.groupCallStartedAt = Date.now();
    this.groupCallElapsedLabel = '00:00';
    this.groupCallTimer = setInterval(() => {
      if (this.groupCallStartedAt) {
        this.groupCallElapsedLabel = this.formatElapsed(Date.now() - this.groupCallStartedAt);
        this.refreshView();
      }
    }, 1000);
  }

  private stopGroupCallTimer() {
    if (this.groupCallTimer) clearInterval(this.groupCallTimer);
    this.groupCallTimer = null;
    this.groupCallStartedAt = null;
    this.groupCallElapsedLabel = '00:00';
  }

  callDisplayKind(): 'voice' | 'video' {
    if (!this.activeCall) return 'voice';
    if (this.activeCall.kind === 'voice') return 'voice';
    return this.callCameraOff ? 'voice' : 'video';
  }

  groupDisplayKind(): 'voice' | 'video' {
    if (!this.activeGroupCall) return 'voice';
    if (this.activeGroupCall.kind === 'voice') return 'voice';
    return this.callCameraOff ? 'voice' : 'video';
  }

  callStatusLine(): string {
    if (!this.activeCall) return '';
    if (this.activeCall.status !== 'connected') return this.callStatusText();
    const label = this.callDisplayKind() === 'video' ? 'Video call' : this.activeCall.kind === 'video' ? 'Audio call' : 'Voice call';
    return `${label} · ${this.callElapsedLabel}`;
  }

  groupCallStatusLine(): string {
    const call = this.activeGroupCall;
    if (!call) return '';
    const joined = call.participants.filter((p) => p.status === 'joined').length;
    if (call.status !== 'connected') return this.groupCallStatusText();
    const label = this.groupDisplayKind() === 'video' ? 'Group video' : 'Group audio';
    return `${label} · ${joined} in call · ${this.groupCallElapsedLabel}`;
  }

  setCallMode(mode: 'video' | 'audio') {
    if (this.activeCall) {
      if (this.screenSharing) {
        this.showToast('Stop screen sharing to switch between video and audio.');
        return;
      }
      this.callCameraOff = mode === 'audio';
      if (this.localStream) {
        for (const track of this.localStream.getVideoTracks()) track.enabled = !this.callCameraOff;
      }
      this.attachMedia();
      this.refreshView();
      return;
    }
    if (this.activeGroupCall) {
      if (this.screenSharing) {
        this.showToast('Stop screen sharing to switch between video and audio.');
        return;
      }
      this.callCameraOff = mode === 'audio';
      if (this.groupLocalStream) {
        for (const track of this.groupLocalStream.getVideoTracks()) track.enabled = !this.callCameraOff;
      }
      this.attachGroupMedia();
      this.refreshView();
    }
  }

  joinedLabel(iso: string): string {
    return new Date(iso).toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: 'Asia/Manila',
    });
  }

  // ---------- Screen share (replace the outgoing video track; restore camera on stop) ----------
  async toggleScreenShare() {
    if (this.screenSharing) {
      await this.stopScreenShare();
      return;
    }
    const mediaDevices = navigator.mediaDevices as MediaDevices & {
      getDisplayMedia?: (constraints: DisplayMediaStreamOptions) => Promise<MediaStream>;
    };
    if (!mediaDevices?.getDisplayMedia) {
      this.showToast('Screen sharing is not available in this browser.');
      return;
    }
    let stream: MediaStream;
    try {
      stream = await mediaDevices.getDisplayMedia({ video: true, audio: false });
    } catch {
      this.showToast('Screen sharing was cancelled or is not available.');
      return;
    }
    const track = stream.getVideoTracks()[0];
    if (!track) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    const localStream = this.activeCall ? this.localStream : this.groupLocalStream;
    const pcs: RTCPeerConnection[] = this.activeCall
      ? this.peerConnection
        ? [this.peerConnection]
        : []
      : [...this.groupPeers.values()].map((e) => e.pc);
    if (pcs.length === 0) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    this.savedCameraTrack = localStream?.getVideoTracks()[0] || null;
    try {
      for (const pc of pcs) {
        const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
        if (sender) await sender.replaceTrack(track);
      }
    } catch {
      stream.getTracks().forEach((t) => t.stop());
      this.showToast('Could not start screen sharing. The call is still connected.');
      return;
    }
    this.screenStream = stream;
    this.screenSharing = true;
    this.callCameraOff = false;
    track.onended = () => void this.stopScreenShare();
    setTimeout(() => {
      const screen = document.querySelector('.call-screen');
      const local = screen?.querySelector('video.local-video') as HTMLVideoElement | null;
      if (local) local.srcObject = stream;
    }, 60);
    this.refreshView();
  }

  private async stopScreenShare() {
    if (!this.screenSharing) return;
    this.screenSharing = false;
    const displayTrack = this.screenStream?.getVideoTracks()[0];
    this.screenStream = null;
    displayTrack?.stop();
    const pcs: RTCPeerConnection[] = this.activeCall
      ? this.peerConnection
        ? [this.peerConnection]
        : []
      : [...this.groupPeers.values()].map((e) => e.pc);
    try {
      for (const pc of pcs) {
        const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
        if (sender && this.savedCameraTrack) await sender.replaceTrack(this.savedCameraTrack);
      }
    } catch {
      // Camera restore failed; the call itself stays up, tracks re-attach below.
    }
    this.savedCameraTrack = null;
    if (this.activeCall) this.attachMedia();
    if (this.activeGroupCall) this.attachGroupMedia();
    this.refreshView();
  }

  presenceClass(m: Member): string {
    return m.presence;
  }

  previewText(conv: Conversation): string {
    const last = conv.lastMessage;
    if (!last) return 'No messages yet';
    if (last.kind === 'photo') return last.body ? `📷 ${last.body}` : '📷 Photo';
    return last.body || '';
  }

  timeLabel(iso: string): string {
    const d = new Date(iso);
    const today = new Date();
    const sameDay =
      d.toLocaleDateString('en-GB', { timeZone: 'Asia/Manila' }) ===
      today.toLocaleDateString('en-GB', { timeZone: 'Asia/Manila' });
    if (sameDay) {
      return d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Manila' });
    }
    return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Asia/Manila' });
  }

  dayLabel(iso: string): string {
    const d = new Date(iso);
    const today = new Date();
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const fmt = (x: Date) => x.toLocaleDateString('en-GB', { timeZone: 'Asia/Manila' });
    if (fmt(d) === fmt(today)) return 'Today';
    if (fmt(d) === fmt(yesterday)) return 'Yesterday';
    return d.toLocaleDateString('en-GB', {
      weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Manila',
    });
  }

  dayKey(iso: string): string {
    return new Date(iso).toLocaleDateString('en-GB', { timeZone: 'Asia/Manila' });
  }

  isEmojiOnly(text: string | null): boolean {
    if (!text) return false;
    const t = text.trim();
    return t.length > 0 && t.length <= 6 && /^[\p{Extended_Pictographic}\uFE0F\u200D\s]+$/u.test(t);
  }

  isGrouped(index: number): boolean {
    if (index === 0) return false;
    const prev = this.messages[index - 1];
    const cur = this.messages[index];
    if (prev.senderId !== cur.senderId) return false;
    return new Date(cur.createdAt).getTime() - new Date(prev.createdAt).getTime() < 5 * 60 * 1000;
  }

  seenTicks(msg: ChatMessage): string {
    if (!this.selected) return '';
    const others = this.selected.members.filter((m) => m.id !== this.me?.id);
    if (others.length === 0) return '✓✓';
    const seen = others.every((m) => msg.seenBy.includes(m.id));
    return seen ? '✓✓' : '✓';
  }

  // ---------- Lag fix: trackBy, poll signatures, precomputed bubbles ----------
  trackById(_index: number, item: { id: number }): number {
    return item.id;
  }

  trackByMessageView(_index: number, view: MessageView): number {
    return view.msg.id;
  }

  trackByReaction(_index: number, r: { emoji: string }): string {
    return r.emoji;
  }

  trackByValue(_index: number, value: string): string {
    return value;
  }

  trackByFamilyChild(_index: number, child: FamilyChild): number {
    return child.member.id;
  }

  // Everything about a message that can change on screen after it is sent:
  // who has seen it, its reactions, and whether a quoted original is still
  // available. Body, photo, sender and time never change.
  private messageSig(msg: ChatMessage): string {
    const reactions = msg.reactions.map((r) => `${r.emoji}x${r.count}${r.mine ? '!' : ''}`).join(',');
    const seen = [...msg.seenBy].sort((a, b) => a - b).join('.');
    const quote = msg.replyTo ? (msg.replyTo.available ? 'q' : 'x') : '';
    return `${msg.id}:${seen}:${reactions}:${quote}`;
  }

  private messagesSignature(list: ChatMessage[]): string {
    return list.map((m) => this.messageSig(m)).join('|');
  }

  private conversationsSignature(list: Conversation[]): string {
    return list
      .map((c) => {
        const members = c.members.map((m) => `${m.id}${m.presence[0]}${m.fullName}`).join(',');
        const last = c.lastMessage ? `${c.lastMessage.id}:${c.lastMessage.body || ''}:${c.lastMessage.kind}` : '';
        return `${c.id}:${c.kind}:${c.name || ''}:${c.archived ? 'a' : ''}:${c.unreadCount}:${last}:${members}`;
      })
      .join('|');
  }

  private membersSignature(list: Member[]): string {
    return list.map((m) => `${m.id}:${m.fullName}:${m.login}:${m.role}:${m.status}:${m.presence}`).join('|');
  }

  // Time labels never change for a given message, so format each once.
  // The day-divider label ("Today"/"Yesterday") is computed fresh on each
  // rebuild so it cannot go stale across midnight.
  private labelCache = new Map<number, { time: string; dayKey: string; forDay: string }>();

  private labelsFor(msg: ChatMessage): { time: string; dayKey: string } {
    // timeLabel depends on whether the message is from today, so a cached
    // label is only reused within the same day it was computed.
    const today = this.dayKey(new Date().toISOString());
    let labels = this.labelCache.get(msg.id);
    if (!labels || labels.forDay !== today) {
      labels = { time: this.timeLabel(msg.createdAt), dayKey: this.dayKey(msg.createdAt), forDay: today };
      if (this.labelCache.size > 1000) this.labelCache.clear();
      this.labelCache.set(msg.id, labels);
    }
    return labels;
  }

  // Rebuild the precomputed bubble fields from this.messages. Called only
  // when the messages (or who I am / who is in the chat) actually changed,
  // never per keypress or per unchanged poll.
  private rebuildMessageViews(): void {
    const views: MessageView[] = [];
    for (let i = 0; i < this.messages.length; i++) {
      const msg = this.messages[i];
      const labels = this.labelsFor(msg);
      const prev = i > 0 ? this.messages[i - 1] : null;
      views.push({
        msg,
        showDay: !prev || labels.dayKey !== this.labelsFor(prev).dayKey,
        dayLabel: this.dayLabel(msg.createdAt),
        grouped: this.isGrouped(i),
        mine: msg.senderId === this.me?.id,
        emojiOnly: msg.kind === 'text' && this.isEmojiOnly(msg.body),
        timeLabel: labels.time,
        ticks: this.seenTicks(msg),
        senderInitials: initialsFor(msg.senderName),
        senderGradient: gradientForId(msg.senderId, false),
        senderTextColor: textColorForId(msg.senderId, false),
        canDelete: this.canDeleteMessage(msg),
      });
    }
    this.messageViews = views;
  }

  // ---------- Photo previews (authenticated blob object URLs) ----------
  private photoObjectUrls = new Map<string, string>();
  private photoFetchPending = new Set<string>();
  private photoFetchFailed = new Set<string>();
  // A photo fetch can fail once while the server is waking up (free hosting
  // sleeps after idle), so a failed fetch is retried a few times instead of
  // giving up forever. Only after the retries is it marked failed, and the
  // user can tap the failed photo to try again.
  private photoFetchRetries = new Map<string, number>();
  private photoRetryTimers = new Map<string, number>();
  enlargedPhotoUrl: string | null = null;

  photoObjectUrl(url: string | null): string {
    if (!url) return '';
    // Photos stored on Cloudinary carry a full https URL: the browser
    // loads them straight from the CDN, no auth fetch needed.
    if (url.startsWith('http://') || url.startsWith('https://')) {
      return this.photoFetchFailed.has(url) ? '' : url;
    }
    const cached = this.photoObjectUrls.get(url);
    if (cached) return cached;
    if (this.photoFetchFailed.has(url)) return '';
    if (!this.photoFetchPending.has(url)) {
      this.photoFetchPending.add(url);
      this.chat.fetchPhoto(url).subscribe({
        next: (blob) => {
          this.photoFetchPending.delete(url);
          this.photoFetchRetries.delete(url);
          this.photoObjectUrls.set(url, URL.createObjectURL(blob));
          this.refreshView();
        },
        error: () => {
          this.photoFetchPending.delete(url);
          const retries = this.photoFetchRetries.get(url) ?? 0;
          if (retries < 3) {
            this.photoFetchRetries.set(url, retries + 1);
            const delay = [3000, 8000, 15000][retries];
            const timer = window.setTimeout(() => {
              this.photoRetryTimers.delete(url);
              this.photoFetchPending.delete(url);
              this.refreshView();
            }, delay);
            this.photoRetryTimers.set(url, timer);
          } else {
            this.photoFetchFailed.add(url);
          }
          this.refreshView();
        },
      });
    }
    return '';
  }

  photoFailedFor(url: string | null): boolean {
    return !!url && this.photoFetchFailed.has(url);
  }

  // A <img> that loads straight from the CDN has no fetch promise to
  // fail, so its error event marks it failed the same way, and tapping
  // it retries.
  markPhotoFailed(url: string | null): void {
    if (!url || this.photoFetchFailed.has(url)) return;
    this.photoFetchFailed.add(url);
    this.refreshView();
  }

  retryPhoto(url: string | null): void {
    if (!url) return;
    const timer = this.photoRetryTimers.get(url);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.photoRetryTimers.delete(url);
    }
    this.photoFetchFailed.delete(url);
    this.photoFetchRetries.delete(url);
    this.photoFetchPending.delete(url);
    this.refreshView();
  }

  clearPhotoRetryTimers(): void {
    for (const timer of this.photoRetryTimers.values()) clearTimeout(timer);
    this.photoRetryTimers.clear();
  }

  openPhotoOverlay(url: string | null): void {
    if (!url || this.photoFetchFailed.has(url)) return;
    this.enlargedPhotoUrl = url;
    this.refreshView();
  }

  // A photo tap right after a long-press is the end of that long-press,
  // not a tap to enlarge, so it is ignored for a moment.
  onPhotoClick(url: string | null): void {
    if (Date.now() < this.suppressPhotoClickUntil) return;
    this.openPhotoOverlay(url);
  }

  // Keyboard equivalent of tapping a thumbnail: Enter or Space enlarges it.
  onPhotoKeydown(url: string | null, event: KeyboardEvent): void {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    this.onPhotoClick(url);
  }

  closePhotoOverlay(): void {
    this.enlargedPhotoUrl = null;
    this.refreshView();
  }

  private revokePhotoUrls(): void {
    for (const objectUrl of this.photoObjectUrls.values()) URL.revokeObjectURL(objectUrl);
    this.photoObjectUrls.clear();
  }

  @HostListener('document:keydown', ['$event'])
  onDocumentKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Escape') return;
    if (this.enlargedPhotoUrl) this.closePhotoOverlay();
    if (this.senderCard) this.closeSenderCard();
    if (this.seenByMsg) this.closeSeenBy();
    this.closeRowMenus();
    if (this.avatarMenuOpen || this.callMenuOpen) {
      this.closeMenus();
      this.refreshView();
    }
    if (this.reactMenuFor !== null || this.reportMenuFor !== null || this.emojiPickerOpen) {
      this.reactMenuFor = null;
      this.reportMenuFor = null;
      this.emojiPickerOpen = false;
      this.refreshView();
    }
  }

  // ---------- Selecting and loading messages ----------
  selectConversation(conv: Conversation) {
    this.selected = conv;
    this.setChatUrl(conv.id);
    this.view = 'chats';
    this.detailsOpen = false;
    this.closeMenus();
    this.messages = [];
    this.messageViews = [];
    this.messagesSig = '';
    this.photosSig = '';
    this.lastMessageCount = 0;
    this.loadMessages(false);
    this.loadPhotos();
  }

  backToList() {
    this.selected = null;
    this.setChatUrl(null);
    this.detailsOpen = false;
  }

  loadMessages(quiet: boolean) {
    if (!this.selected) return;
    const id = this.selected.id;
    this.chat.listMessages(id).subscribe({
      next: (res) => {
        if (!this.selected || this.selected.id !== id) return;
        // Mark seen only when there is something new to mark, instead of
        // on every 3-second poll. The seen state on the server ends up
        // exactly the same.
        const unseen = res.messages.some(
          (m) => m.senderId !== this.me?.id && !m.seenBy.includes(this.me?.id as number)
        );
        if (unseen) this.chat.markSeen(id).subscribe({ error: () => {} });
        const sig = this.messagesSignature(res.messages);
        if (sig === this.messagesSig) return; // identical to what is on screen
        this.messagesSig = sig;
        const grew = res.messages.length > this.lastMessageCount;
        // Reuse the existing object for every unchanged message, so only
        // genuinely changed bubbles get new bindings.
        const oldById = new Map(this.messages.map((m) => [m.id, m]));
        this.messages = res.messages.map((m) => {
          const old = oldById.get(m.id);
          return old && this.messageSig(old) === this.messageSig(m) ? old : m;
        });
        this.lastMessageCount = res.messages.length;
        this.rebuildMessageViews();
        if (grew) this.scrollToBottom();
        this.refreshView();
      },
      error: () => {
        if (!quiet) this.error = 'Could not load messages.';
      },
    });
  }

  loadPhotos() {
    if (!this.selected) return;
    this.chat.listPhotos(this.selected.id).subscribe({
      next: (res) => {
        const sig = res.photos.map((p) => p.id).join('|');
        if (sig === this.photosSig) return;
        this.photosSig = sig;
        this.photos = res.photos;
        this.refreshView();
      },
      error: () => {
        if (this.photos.length > 0) {
          this.photos = [];
          this.photosSig = '';
          this.refreshView();
        }
      },
    });
  }

  loadAllPhotos() {
    const convs = this.conversations;
    if (convs.length === 0) {
      if (this.allPhotos.length > 0) {
        this.allPhotos = [];
        this.allPhotosSig = '';
        this.refreshView();
      }
      return;
    }
    // Collect every conversation's photos first, then update once, instead
    // of clearing the grid and refilling it response by response.
    const collected: PhotoItem[] = [];
    let remaining = convs.length;
    const done = () => {
      if (--remaining > 0) return;
      const sig = collected.map((p) => p.id).join('|');
      if (sig === this.allPhotosSig) return;
      this.allPhotosSig = sig;
      this.allPhotos = collected;
      this.refreshView();
    };
    for (const conv of convs) {
      this.chat.listPhotos(conv.id).subscribe({
        next: (res) => {
          collected.push(...res.photos);
          done();
        },
        error: () => done(),
      });
    }
  }

  private scrollToBottom() {
    setTimeout(() => {
      const el = this.messagesEl?.nativeElement;
      if (el) el.scrollTop = el.scrollHeight;
    }, 30);
  }

  // ---------- Sending ----------
  // The composer deliberately does NOT use [(ngModel)]: in this zoneless
  // app every ngModel keypress ran change detection over the whole page,
  // including every message bubble, which is what delayed the keyboard.
  // Typing only stores the text and toggles the Send button directly.
  onComposerInput(event: Event): void {
    this.composerText = (event.target as HTMLTextAreaElement).value;
    this.syncSendButton();
  }

  private syncSendButton(): void {
    const btn = this.sendBtnEl?.nativeElement;
    if (btn) btn.disabled = this.sending || (!this.composerText.trim() && !this.photoDataUrl);
  }

  onComposerKey(event: KeyboardEvent) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      this.sendMessage();
    }
  }

  onPhotoPicked(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files && input.files[0];
    if (!file) return;
    const limit = this.maxUploadMb() * 1024 * 1024;
    if (file.size > limit) {
      this.showToast(`Photos must be ${this.maxUploadMb()} MB or smaller.`);
      input.value = '';
      return;
    }
    input.value = '';
    // Animated GIFs are sent untouched so the animation survives.
    if (file.type === 'image/gif') {
      this.readFileAsDataUrl(file);
      return;
    }
    // Large photos are compressed in the browser before upload (see
    // compressPhoto); the composer preview shows the compressed version,
    // which is exactly what will be sent.
    this.compressPhoto(file)
      .then((dataUrl) => {
        this.photoDataUrl = dataUrl;
        this.photoName = file.name;
        this.refreshView();
      })
      .catch(() => {
        // If compression fails for any reason, fall back to the original.
        this.readFileAsDataUrl(file);
      });
  }

  private readFileAsDataUrl(file: File): void {
    this.readFileAsDataUrlPromise(file)
      .then((dataUrl) => {
        this.photoDataUrl = dataUrl;
        this.photoName = file.name;
        // The FileReader callback is async; without an explicit refresh the
        // composer preview would only appear when a later poll runs.
        this.refreshView();
      })
      .catch(() => this.showToast('That photo could not be read.'));
  }

  private readFileAsDataUrlPromise(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('Could not read that photo.'));
      reader.readAsDataURL(file);
    });
  }

  // Shrink a photo before it leaves the phone, so storage (Cloudinary and
  // the local-disk fallback alike) holds a small file instead of the
  // full-size camera original. Rules: a photo that is already small
  // (at most 500 KB and longest side at most 1600px) is sent untouched;
  // otherwise, if the longest side is over 1600px it is downscaled to
  // 1600px (aspect kept), and it is encoded as JPEG at quality 0.82 on a
  // white background (flattening any alpha). Phone-camera rotation is
  // honoured via createImageBitmap with imageOrientation 'from-image',
  // with a plain Image fallback, so a rotated photo ends up upright.
  private async compressPhoto(file: File): Promise<string> {
    const bitmap = await this.loadPhotoBitmap(file);
    try {
      const longest = Math.max(bitmap.width, bitmap.height);
      if (file.size <= 500 * 1024 && longest <= 1600) {
        return await this.readFileAsDataUrlPromise(file);
      }
      const scale = longest > 1600 ? 1600 / longest : 1;
      const width = Math.max(1, Math.round(bitmap.width * scale));
      const height = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('No canvas available.');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(bitmap, 0, 0, width, height);
      return canvas.toDataURL('image/jpeg', 0.82);
    } finally {
      bitmap.close();
    }
  }

  private async loadPhotoBitmap(file: File): Promise<ImageBitmap> {
    if (typeof createImageBitmap === 'function') {
      try {
        return await createImageBitmap(file, { imageOrientation: 'from-image' });
      } catch {
        // Fall through to the plain Image fallback below.
      }
    }
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error('Could not read that photo.'));
        image.src = url;
      });
      return await createImageBitmap(img);
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  clearPhoto() {
    this.photoDataUrl = null;
    this.photoName = '';
    this.syncSendButton();
  }

  addEmoji(emoji: string) {
    this.composerText += emoji;
    const ta = this.composerEl?.nativeElement;
    if (ta) ta.value = this.composerText;
    this.emojiPickerOpen = false;
    this.syncSendButton();
    this.refreshView();
  }

  toggleEmojiPicker() {
    this.emojiPickerOpen = !this.emojiPickerOpen;
    this.refreshView();
  }

  sendMessage() {
    if (!this.selected || this.sending) return;
    const body = this.composerText.trim();
    if (!body && !this.photoDataUrl) return;
    this.sending = true;
    this.syncSendButton();
    this.chat.sendMessage(this.selected.id, body, this.photoDataUrl, this.replyTo?.id ?? null).subscribe({
      next: () => {
        this.composerText = '';
        const ta = this.composerEl?.nativeElement;
        if (ta) ta.value = '';
        this.replyTo = null;
        this.clearPhoto();
        this.emojiPickerOpen = false;
        this.sending = false;
        this.syncSendButton();
        this.loadMessages(true);
        this.loadConversations(true);
        this.loadPhotos();
        this.refreshView();
      },
      error: (err) => {
        this.sending = false;
        this.syncSendButton();
        this.showToast(err?.error?.error || 'Could not send that message.');
      },
    });
  }

  // ---------- Long-press a message to react / swipe right to reply ----------
  // The per-message 😊 button is hidden on phones, so on a phone the way
  // to react is to press and hold the message bubble for half a second.
  // Moving the finger (scrolling) or lifting it sooner cancels the press.
  // A mostly-horizontal swipe to the right (past 60px, clearly beating any
  // vertical movement) instead starts a reply to that message. The bubble
  // follows the finger while swiping; a swipe never opens reactions, and a
  // press-and-hold without horizontal movement never starts a reply.
  private pressTimer: number | null = null;
  private pressStartX = 0;
  private pressStartY = 0;
  private pressMsg: ChatMessage | null = null;
  private pressEl: HTMLElement | null = null;
  private swipeTriggered = false;
  private longPressFiredAt = 0;
  private suppressPhotoClickUntil = 0;
  // The gesture is tracked on window, not on the bubble: a swipe travels
  // past a short bubble's edge, and the bubble's own pointerleave would
  // end it before the 60px threshold. Window listeners also keep the
  // gesture alive when the pointer is released outside the bubble.
  // setPointerCapture was tried and reverted: it retargets the click to
  // the bubble, so in-bubble buttons (photo, read ticks, reply quote)
  // never received their click.
  private onWindowPressMoveBound = (event: PointerEvent): void => this.onMsgPressMove(event);
  private onWindowPressEndBound = (): void => this.onMsgPressEnd();

  onMsgPressStart(msg: ChatMessage, event: PointerEvent): void {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    this.pressStartX = event.clientX;
    this.pressStartY = event.clientY;
    this.pressMsg = msg;
    this.pressEl = event.currentTarget as HTMLElement | null;
    this.swipeTriggered = false;
    window.addEventListener('pointermove', this.onWindowPressMoveBound);
    window.addEventListener('pointerup', this.onWindowPressEndBound);
    window.addEventListener('pointercancel', this.onWindowPressEndBound);
    this.clearPressTimer();
    this.pressTimer = window.setTimeout(() => {
      this.pressTimer = null;
      this.longPressFiredAt = Date.now();
      this.suppressPhotoClickUntil = Date.now() + 700;
      this.reactMenuFor = msg.id;
      this.reportMenuFor = null;
      this.refreshView();
    }, 500);
  }

  onMsgPressMove(event: PointerEvent): void {
    if (!this.pressMsg) return;
    const dx = event.clientX - this.pressStartX;
    const dy = event.clientY - this.pressStartY;
    if (this.pressTimer !== null && (Math.abs(dx) > 10 || Math.abs(dy) > 10)) {
      this.clearPressTimer();
    }
    if (dx > 0 && dx > Math.abs(dy)) {
      // Rightward, mostly-horizontal swipe: the bubble follows the finger.
      if (this.pressEl) this.pressEl.style.transform = `translateX(${Math.min(dx, 56)}px)`;
      if (dx >= 60 && !this.swipeTriggered) {
        this.swipeTriggered = true;
        this.clearPressTimer();
        // A swipe ending on a photo must not also open the enlarge overlay.
        this.suppressPhotoClickUntil = Date.now() + 700;
        this.startReply(this.pressMsg);
        this.clearSwipeVisual();
      }
    } else {
      this.clearSwipeVisual();
    }
  }

  onMsgPressEnd(): void {
    window.removeEventListener('pointermove', this.onWindowPressMoveBound);
    window.removeEventListener('pointerup', this.onWindowPressEndBound);
    window.removeEventListener('pointercancel', this.onWindowPressEndBound);
    this.clearPressTimer();
    this.clearSwipeVisual();
    this.pressMsg = null;
    this.pressEl = null;
  }

  private clearSwipeVisual(): void {
    if (this.pressEl) this.pressEl.style.transform = '';
  }

  private clearPressTimer(): void {
    if (this.pressTimer !== null) {
      clearTimeout(this.pressTimer);
      this.pressTimer = null;
    }
  }

  // ---------- Replying to a message ----------
  startReply(msg: ChatMessage): void {
    this.replyTo = msg;
    this.refreshView();
  }

  cancelReply(): void {
    this.replyTo = null;
    this.refreshView();
  }

  replyToName(): string {
    if (!this.replyTo) return '';
    return this.replyTo.senderId === this.me?.id ? 'You' : this.replyTo.senderName;
  }

  replyQuoteText(msg: ChatMessage): string {
    if (msg.kind === 'photo') return 'Photo';
    return msg.body || '';
  }

  // Tapping a reply's quote jumps to the original message when it is
  // loaded on screen; when it is not, nothing happens (no error).
  scrollToOriginal(id: number): void {
    const el = document.getElementById(`msg-${id}`);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    // The highlight is a bound class, so it stays applied until its timer
    // ends even if a poll re-renders in between.
    this.flashMsgId = id;
    this.refreshView();
    window.setTimeout(() => {
      if (this.flashMsgId === id) {
        this.flashMsgId = null;
        this.refreshView();
      }
    }, 1300);
  }

  // Id of the message briefly highlighted after tapping a reply quote.
  flashMsgId: number | null = null;

  // ---------- Sender card (who sent this message, group chats) ----------
  // The avatar beside an incoming group message opens this card. The name
  // comes from the member list when known, falling back to the name on the
  // message; the login is shown only when the member record has it.
  senderCard: { id: number; name: string; login: string | null } | null = null;

  openSenderCard(msg: ChatMessage): void {
    const member = this.members.find((m) => m.id === msg.senderId);
    this.senderCard = {
      id: msg.senderId,
      name: member?.fullName || msg.senderName,
      login: member?.login || null,
    };
    this.refreshView();
  }

  closeSenderCard(): void {
    this.senderCard = null;
    this.refreshView();
  }

  // ---------- Seen by (who saw my message) ----------
  // The read ticks on an own message open this popup. It lists only who
  // the server reports in seenBy — readers who opted out of read receipts
  // are already excluded there. No per-reader time is shown: the server
  // returns reader ids only, not when each read it.
  seenByMsg: ChatMessage | null = null;

  openSeenBy(msg: ChatMessage): void {
    if (this.longPressFiredAt && Date.now() - this.longPressFiredAt < 1000) return;
    this.seenByMsg = msg;
    this.refreshView();
  }

  closeSeenBy(): void {
    this.seenByMsg = null;
    this.refreshView();
  }

  seenByNames(msg: ChatMessage): string[] {
    const names: string[] = [];
    for (const id of msg.seenBy || []) {
      const member = this.members.find((m) => m.id === id);
      if (member) names.push(member.fullName);
    }
    return names;
  }

  toggleReaction(msg: ChatMessage, emoji: string) {
    this.reactMenuFor = null;
    this.chat.toggleReaction(msg.id, emoji).subscribe({
      next: (res) => {
        const i = this.messages.findIndex((m) => m.id === msg.id);
        if (i >= 0) {
          this.messages[i] = res.message;
          this.messagesSig = this.messagesSignature(this.messages);
          this.rebuildMessageViews();
        }
        this.refreshView();
      },
      error: () => this.showToast('Could not add that reaction.'),
    });
  }

  // ---------- Deleting a message (for everyone) ----------
  // The author can delete their own message; an admin or superuser can
  // delete any message. A regular member never sees Delete on someone
  // else's message. Deleting a photo message also deletes the stored
  // photo itself (Cloudinary destroy when configured, local file
  // removed from disk); the message is always deleted even if the
  // photo removal fails (see README, Fix 5).
  canDeleteMessage(msg: ChatMessage): boolean {
    if (!this.me) return false;
    return msg.senderId === this.me.id || this.me.role === 'admin' || this.me.role === 'superuser';
  }

  askDeleteMessage(msg: ChatMessage): void {
    this.reactMenuFor = null;
    const prompt =
      msg.kind === 'photo'
        ? 'Delete this photo? It cannot be undone.'
        : 'Delete this message? It cannot be undone.';
    if (!window.confirm(prompt)) return;
    this.chat.deleteMessage(msg.id).subscribe({
      next: () => {
        this.messages = this.messages.filter((m) => m.id !== msg.id);
        this.messagesSig = this.messagesSignature(this.messages);
        this.lastMessageCount = this.messages.length;
        this.rebuildMessageViews();
        if (this.replyTo?.id === msg.id) this.replyTo = null;
        if (this.enlargedPhotoUrl && msg.photoUrl && this.enlargedPhotoUrl === msg.photoUrl) {
          this.enlargedPhotoUrl = null;
        }
        this.refreshView();
      },
      error: (err) => this.showToast(err?.error?.error || 'Could not delete that message.'),
    });
  }

  // ---------- New chat ----------
  openNewChat() {
    this.showNewChat = true;
    this.newChatMode = 'group';
    this.newGroupName = '';
    this.pickedMemberIds = [];
    this.pickedCache.clear();
    this.newChatError = '';
    this.newChatSearch = '';
    this.searchResults = [];
  }

  togglePick(id: number) {
    this.pickedMemberIds = this.pickedMemberIds.includes(id)
      ? this.pickedMemberIds.filter((x) => x !== id)
      : [...this.pickedMemberIds, id];
    const found = this.combinedPickMembers().find((m) => m.id === id);
    if (found) this.pickedCache.set(id, found);
  }

  // The search box filters the visible member list by name/login. It never
  // bypasses the privacy rules: the base list is the visible-members list
  // plus the privacy-safe search endpoint results. Selected members stay
  // visible (with their checkbox) even when the search would filter them
  // out; clearing the search restores the full visible list.
  filteredPickMembers(): Member[] {
    const base = this.combinedPickMembers();
    for (const m of base) {
      if (this.pickedMemberIds.includes(m.id)) this.pickedCache.set(m.id, m);
    }
    const q = this.newChatSearch.trim().toLowerCase();
    let list = q
      ? base.filter(
          (m) => m.fullName.toLowerCase().includes(q) || m.login.toLowerCase().includes(q)
        )
      : base;
    const ids = new Set(list.map((m) => m.id));
    const out = [...list];
    for (const id of this.pickedMemberIds) {
      const cached = this.pickedCache.get(id);
      if (cached && !ids.has(id)) {
        out.push(cached);
        ids.add(id);
      }
    }
    return out;
  }

  createNewChat() {
    this.newChatError = '';
    if (this.newChatMode === 'group') {
      if (!this.newGroupName.trim()) {
        this.newChatError = 'Give the group a name.';
        this.refreshView();
        return;
      }
      if (this.pickedMemberIds.length === 0) {
        this.newChatError = 'Add at least one member to the group.';
        this.refreshView();
        return;
      }
      this.chat.createGroup(this.newGroupName.trim(), this.pickedMemberIds).subscribe({
        next: (res) => {
          this.showNewChat = false;
          this.loadConversations(true);
          this.selectConversation(res.conversation);
          this.refreshView();
        },
        // Refresh the view here: this component is zoneless, so without an
        // explicit detectChanges the backend's refusal (e.g. a duplicate
        // group name) would only appear when a later poll happens to run.
        error: (err) => {
          this.newChatError = err?.error?.error || 'Could not create that group.';
          this.refreshView();
        },
      });
    }
  }

  startPrivate(member: Member) {
    this.chat.createPrivate(member.id).subscribe({
      next: (res) => {
        this.showNewChat = false;
        this.loadConversations(true);
        this.selectConversation(res.conversation);
        this.refreshView();
      },
      error: (err) => {
        this.newChatError = err?.error?.error || 'Could not start that chat.';
        this.refreshView();
      },
    });
  }

  openAddMembers() {
    if (!this.selected) return;
    this.addPickedIds = [];
    this.addError = '';
    this.addSearch = '';
    this.searchResults = [];
    this.showAddMembers = true;
  }

  toggleAddPick(id: number) {
    this.addPickedIds = this.addPickedIds.includes(id)
      ? this.addPickedIds.filter((x) => x !== id)
      : [...this.addPickedIds, id];
  }

  addMembersToGroup() {
    if (!this.selected) return;
    if (this.addPickedIds.length === 0) {
      this.addError = 'Choose at least one member to add.';
      return;
    }
    this.chat.addMembers(this.selected.id, this.addPickedIds).subscribe({
      next: (res) => {
        this.showAddMembers = false;
        this.selected = res.conversation;
        this.loadConversations(true);
        this.refreshView();
      },
      error: (err) => (this.addError = err?.error?.error || 'Could not add those members.'),
    });
  }

  // ---------- Leaving and deleting a group ----------
  // The group can be left from its info panel (where the members are
  // listed), and deleted from there or from Group management. Only the
  // person who created the group, or an admin, can delete it.
  canDeleteGroup(): boolean {
    return (
      !!this.selected &&
      this.selected.kind === 'group' &&
      (this.isAdminOrSuper() || this.selected.createdBy === this.me?.id)
    );
  }

  leaveGroup() {
    const conv = this.selected;
    if (!conv || conv.kind !== 'group') return;
    if (
      !window.confirm(
        `Leave "${this.displayName(conv)}"? You will stop seeing its messages. A member can add you back later.`
      )
    )
      return;
    this.chat.leaveGroup(conv.id).subscribe({
      next: () => {
        this.closeDetails();
        this.selected = null;
        this.setChatUrl(null);
        this.messages = [];
        this.loadConversations(true);
        this.showToast('You left the group.');
        this.refreshView();
      },
      error: (err) => this.showToast(err?.error?.error || 'Could not leave that group.'),
    });
  }

  deleteGroup() {
    const conv = this.selected;
    if (!conv || conv.kind !== 'group' || !this.canDeleteGroup()) return;
    if (
      !window.confirm(
        `Delete "${this.displayName(conv)}" for everyone? Its messages and photos will be gone for all members. This cannot be undone.`
      )
    )
      return;
    this.chat.deleteGroup(conv.id).subscribe({
      next: () => {
        this.closeDetails();
        this.selected = null;
        this.setChatUrl(null);
        this.messages = [];
        this.loadConversations(true);
        this.showToast('Group deleted.');
        this.refreshView();
      },
      error: (err) => this.showToast(err?.error?.error || 'Could not delete that group.'),
    });
  }

  availableMembers(): Member[] {
    if (!this.selected) return this.members;
    const inChat = new Set(this.selected.members.map((m) => m.id));
    return this.members.filter((m) => !inChat.has(m.id) && m.status === 'active');
  }

  // ---------- Member admin ----------
  createMember() {
    this.createError = '';
    if (!this.createLogin.trim() || !this.createName.trim() || !this.createPassword) {
      this.createError = 'Enter a name, a login, and a password.';
      return;
    }
    this.createBusy = true;
    this.chat.createMember(this.createLogin.trim(), this.createName.trim(), this.createPassword, this.createRole).subscribe({
      next: () => {
        this.createBusy = false;
        this.showCreateMember = false;
        this.createLogin = '';
        this.createName = '';
        this.createPassword = '';
        this.loadMembers();
        this.showToast('Member account created.');
        this.refreshView();
      },
      error: (err) => {
        this.createBusy = false;
        this.createError = err?.error?.error || 'Could not create that account.';
      },
    });
  }

  setMemberStatus(member: Member, enable: boolean) {
    const call = enable ? this.chat.enableMember(member.id) : this.chat.disableMember(member.id);
    call.subscribe({
      next: () => {
        this.loadMembers();
        this.refreshView();
      },
      error: (err) => this.showToast(err?.error?.error || 'Could not change that account.'),
    });
  }

  removeMember(member: Member) {
    if (!window.confirm(`Remove ${member.fullName}? They will lose access, and their sent messages will stay under their name.`)) return;
    this.chat.removeMember(member.id).subscribe({
      next: () => {
        this.loadMembers();
        this.loadConversations(true);
        this.refreshView();
      },
      error: (err) => this.showToast(err?.error?.error || 'Could not remove that account.'),
    });
  }

  // ---------- Settings ----------
  saveSettings() {
    this.settingsError = '';
    this.settingsDone = '';
    if (!this.settingsName.trim()) {
      this.settingsError = 'Enter a name.';
      return;
    }
    this.chat.updateName(this.settingsName.trim()).subscribe({
      next: (res) => {
        this.auth.setUser(res.user);
        this.me = res.user;
        this.syncPrefsFromMe(res.user);
        this.settingsDone = 'Your name was saved.';
        this.refreshView();
      },
      error: (err) => (this.settingsError = err?.error?.error || 'Could not save your name.'),
    });
  }

  changePassword() {
    this.settingsError = '';
    this.settingsDone = '';
    this.chat.changePassword(this.currentPassword, this.newPassword).subscribe({
      next: (res) => {
        localStorage.setItem('familychat_token', res.token);
        this.auth.setUser(res.user);
        this.me = res.user;
        this.syncPrefsFromMe(res.user);
        this.currentPassword = '';
        this.newPassword = '';
        this.settingsDone = 'Your password was changed.';
        this.refreshView();
      },
      error: (err) => (this.settingsError = err?.error?.error || 'Could not change your password.'),
    });
  }

  // Keep ?chat=<id> in the address bar while a chat is open, so the
  // service worker knows which chat is on screen (and stays quiet for
  // it) and notification taps can deep-link back to it.
  private setChatUrl(conversationId: number | null) {
    try {
      const url = new URL(window.location.href);
      if (conversationId) url.searchParams.set('chat', String(conversationId));
      else url.searchParams.delete('chat');
      window.history.replaceState(null, '', url.toString());
    } catch {
      // URL unavailable: notifications still open the app.
    }
  }

  async signOut() {
    // Stop this device getting my notifications once I sign out (shared
    // device), but never let a sleeping API hold up signing out.
    this.pushEnsuredForUserId = null;
    await Promise.race([
      this.push.removeThisDeviceFromServer(),
      new Promise((resolve) => setTimeout(resolve, 1500)),
    ]);
    this.auth.signOut();
    this.router.navigate(['/login']);
  }

  // ---------- Member search ----------
  onNewChatSearch() {
    this.runMemberSearch(this.newChatSearch);
  }

  onAddSearch() {
    this.runMemberSearch(this.addSearch);
  }

  private runMemberSearch(q: string) {
    if (q.trim().length < 2) {
      this.searchResults = [];
      this.refreshView();
      return;
    }
    this.chat.searchMembers(q.trim()).subscribe({
      next: (res) => {
        this.searchResults = res.members;
        this.refreshView();
      },
      error: () => {
        this.searchResults = [];
      },
    });
  }

  combinedPickMembers(): Member[] {
    const seen = new Set<number>();
    const out: Member[] = [];
    for (const m of [...this.members, ...this.searchResults]) {
      if (!seen.has(m.id)) {
        seen.add(m.id);
        out.push(m);
      }
    }
    return out.filter((m) => m.id !== this.me?.id && m.status === 'active');
  }

  combinedAddMembers(): Member[] {
    return this.combinedPickMembers().filter(
      (m) => !this.selected?.members.some((x) => x.id === m.id)
    );
  }

  loadCallHistory() {
    this.chat.listCalls().subscribe({
      next: (res) => {
        const sig = res.calls.map((c) => `${c.id}:${c.status}:${c.endedAt || ''}`).join('|');
        if (sig === this.callHistorySig) return;
        this.callHistorySig = sig;
        this.callHistory = res.calls;
        this.refreshView();
      },
      error: () => {},
    });
  }

  callStatusLabel(call: CallRecord): string {
    const when = this.timeLabel(call.createdAt);
    const who = call.callerId === this.me?.id ? 'You called' : 'Called you';
    const what =
      call.status === 'missed'
        ? 'Missed call'
        : call.status === 'declined'
          ? 'Declined'
          : call.status === 'ended' || call.status === 'accepted'
            ? 'Call ended'
            : 'Ringing';
    return `${who} · ${call.kind === 'video' ? 'Video' : 'Voice'} · ${what} · ${when}`;
  }

  // ---------- Calls: real 1-to-1 voice + video (WebRTC, polling signals) ----------
  openCall(kind: 'voice' | 'video', conv: Conversation | null, member: Member | null) {
    if (kind === 'video' && !this.videoCallsEnabled()) {
      this.showToast('Video calls are turned off by the system settings.');
      return;
    }
    if (conv && conv.kind === 'group') {
      void this.startGroupCall(kind, conv);
      return;
    }
    const peer = member || (conv ? conv.members.find((m) => m.id !== this.me?.id) || null : null);
    if (!peer || peer.id === this.me?.id) return;
    if (this.activeCall || this.incomingCall) {
      this.showToast('You are already on a call.');
      return;
    }
    const conversationId = conv && conv.kind === 'private' ? conv.id : null;
    void this.startOutgoingCall(kind, peer, conversationId);
  }

  private async startOutgoingCall(kind: 'voice' | 'video', peer: Member, conversationId: number | null) {
    this.callError = '';
    const stream = await this.getCallMedia(kind);
    if (!stream) return;
    this.localStream = stream;
    this.chat.createCall(peer.id, kind, conversationId).subscribe({
      next: (res) => {
        this.activeCall = {
          id: res.call.id,
          kind,
          direction: 'outgoing',
          peer,
          conversationId,
          status: 'ringing',
        };
        this.callEndSent = false;
        this.lastSignalId = 0;
        void this.setupPeerConnection(true);
        this.startCallPolling();
        this.attachMedia();
        this.refreshView();
      },
      error: (err) => {
        this.stopCallMedia();
        this.showToast(err?.error?.error || 'Could not start that call.');
      },
    });
  }

  checkIncoming() {
    if (this.activeCall || this.incomingCall || this.activeGroupCall || this.incomingGroupCall) return;
    this.chat.listIncomingCalls().subscribe({
      next: (res) => {
        if (this.activeCall || this.incomingCall || this.activeGroupCall || this.incomingGroupCall) return;
        const first = res.calls[0];
        if (first && first.caller) {
          this.incomingCall = first;
          this.playChime();
          this.refreshView();
        }
      },
      error: () => {},
    });
  }

  async acceptIncoming() {
    const incoming = this.incomingCall;
    if (!incoming || !incoming.caller) return;
    this.callError = '';
    const stream = await this.getCallMedia(incoming.kind);
    if (!stream) {
      // Permission denied: decline cleanly so the caller stops ringing.
      this.chat.declineCall(incoming.id).subscribe({ error: () => {} });
      this.incomingCall = null;
      return;
    }
    this.localStream = stream;
    this.chat.acceptCall(incoming.id).subscribe({
      next: (res) => {
        this.incomingCall = null;
        this.activeCall = {
          id: res.call.id,
          kind: res.call.kind,
          direction: 'incoming',
          peer: res.call.caller as Member,
          conversationId: res.call.conversationId,
          status: 'connecting',
        };
        this.callEndSent = false;
        this.lastSignalId = 0;
        void this.setupPeerConnection(false);
        this.startCallPolling();
        this.attachMedia();
        this.refreshView();
      },
      error: () => {
        this.stopCallMedia();
        this.incomingCall = null;
        this.showToast('That call is no longer ringing.');
      },
    });
  }

  declineIncoming() {
    const incoming = this.incomingCall;
    this.incomingCall = null;
    if (incoming) {
      this.chat.declineCall(incoming.id).subscribe({ error: () => {} });
    }
    this.refreshView();
  }

  private async getCallMedia(kind: 'voice' | 'video'): Promise<MediaStream | null> {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      this.showToast('Calls need a secure page (localhost or https) to use your microphone or camera.');
      return null;
    }
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: kind === 'video',
      });
    } catch {
      this.showToast(
        kind === 'video'
          ? 'Could not use your microphone or camera. Check the browser permission, then try again.'
          : 'Could not use your microphone. Check the browser permission, then try again.'
      );
      return null;
    }
  }

  private async setupPeerConnection(isCaller: boolean) {
    if (!this.activeCall) return;
    const pc = new RTCPeerConnection({
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
    });
    this.peerConnection = pc;
    if (this.localStream) {
      for (const track of this.localStream.getTracks()) pc.addTrack(track, this.localStream);
    }
    pc.onicecandidate = (event) => {
      if (event.candidate && this.activeCall) {
        const candidate = event.candidate.toJSON();
        this.chat
          .sendCallSignal(this.activeCall.id, 'ice-candidate', { candidate })
          .subscribe({ error: () => {} });
      }
    };
    pc.ontrack = (event) => {
      this.remoteStream = event.streams[0] || new MediaStream([event.track]);
      if (this.activeCall) this.activeCall.status = 'connected';
      this.ensureCallTimer();
      this.attachMedia();
      this.refreshView();
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected' && this.activeCall) {
        this.activeCall.status = 'connected';
        this.refreshView();
      }
      if ((pc.connectionState === 'disconnected' || pc.connectionState === 'failed') && this.activeCall) {
        this.callError = 'The connection was lost.';
        this.refreshView();
      }
    };
    if (isCaller) {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      if (this.activeCall) {
        this.chat
          .sendCallSignal(this.activeCall.id, 'offer', { sdp: offer.sdp, type: offer.type })
          .subscribe({ error: () => {} });
      }
    }
  }

  private startCallPolling() {
    this.stopCallPolling();
    this.callPollTimer = setInterval(() => void this.pollCall(), 1000);
  }

  private stopCallPolling() {
    if (this.callPollTimer) clearInterval(this.callPollTimer);
    this.callPollTimer = null;
  }

  private async pollCall() {
    const call = this.activeCall;
    if (!call) return;
    this.chat.getCall(call.id).subscribe({
      next: async (res) => {
        if (!this.activeCall || this.activeCall.id !== call.id) return;
        const status = res.call.status;
        if (status === 'declined') {
          this.closeCallLocally('Call declined.');
          return;
        }
        if (status === 'ended') {
          this.closeCallLocally('Call ended.');
          return;
        }
        if (status === 'missed') {
          this.closeCallLocally('No answer.');
          return;
        }
        if (status === 'accepted' && call.status === 'ringing') {
          call.status = 'connecting';
          this.refreshView();
        }
        this.ensureCallTimer();
        this.chat.listCallSignals(call.id, this.lastSignalId).subscribe({
          next: async (sigRes) => {
            for (const signal of sigRes.signals) {
              this.lastSignalId = Math.max(this.lastSignalId, signal.id);
              await this.handleSignal(signal.kind, signal.payload, signal.senderId);
            }
          },
          error: () => {},
        });
      },
      error: () => {},
    });
  }

  private async handleSignal(
    kind: string,
    payload: Record<string, unknown>,
    senderId: number
  ) {
    const call = this.activeCall;
    if (!call || senderId === this.me?.id) return;
    const pc = this.peerConnection;
    if (!pc) return;
    try {
      if (kind === 'offer' && typeof payload['sdp'] === 'string') {
        await pc.setRemoteDescription({ type: 'offer', sdp: payload['sdp'] as string });
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        this.chat
          .sendCallSignal(call.id, 'answer', { sdp: answer.sdp, type: answer.type })
          .subscribe({ error: () => {} });
      } else if (kind === 'answer' && typeof payload['sdp'] === 'string') {
        await pc.setRemoteDescription({ type: 'answer', sdp: payload['sdp'] as string });
      } else if (kind === 'ice-candidate' && payload['candidate']) {
        await pc.addIceCandidate(payload['candidate'] as RTCIceCandidateInit);
      } else if (kind === 'hangup') {
        this.closeCallLocally('Call ended.');
      }
    } catch {
      // A stale or out-of-order signal: ignore it rather than dropping the call.
    }
  }

  private attachMedia() {
    const attach = () => {
      const overlay = document.querySelector('.call-overlay.live-call');
      if (!overlay) return;
      const local = overlay.querySelector('video.local-video') as HTMLVideoElement | null;
      if (local && this.localStream) local.srcObject = this.localStream;
      const remote = overlay.querySelector('video.remote-video') as HTMLVideoElement | null;
      if (remote && this.remoteStream) {
        remote.srcObject = this.remoteStream;
        remote.volume = this.callSpeakerOn ? 1 : 0;
      }
      const voiceAudio = overlay.querySelector('audio.remote-audio') as HTMLAudioElement | null;
      if (voiceAudio && this.remoteStream) voiceAudio.srcObject = this.remoteStream;
    };
    // Re-attach twice: the tile elements are re-created when the call view
    // switches (video/audio mode, polling render), which drops srcObject.
    setTimeout(attach, 60);
    setTimeout(attach, 400);
  }

  toggleCallMute() {
    this.callMuted = !this.callMuted;
    if (this.localStream) {
      for (const track of this.localStream.getAudioTracks()) track.enabled = !this.callMuted;
    }
    this.refreshView();
  }

  toggleCallCamera() {
    if (this.screenSharing) {
      this.showToast('Stop screen sharing to turn the camera on or off.');
      return;
    }
    this.callCameraOff = !this.callCameraOff;
    if (this.localStream) {
      for (const track of this.localStream.getVideoTracks()) track.enabled = !this.callCameraOff;
    }
    this.attachMedia();
    this.refreshView();
  }

  toggleCallSpeaker() {
    this.callSpeakerOn = !this.callSpeakerOn;
    const overlay = document.querySelector('.call-overlay.live-call');
    const remote = overlay?.querySelector('video.remote-video') as HTMLVideoElement | null;
    if (remote) remote.volume = this.callSpeakerOn ? 1 : 0;
    this.refreshView();
  }

  hasRemoteStream(): boolean {
    return this.remoteStream !== null;
  }

  hasLocalStream(): boolean {
    return this.localStream !== null;
  }

  callStatusText(): string {
    if (!this.activeCall) return '';
    if (this.activeCall.status === 'ringing') return this.activeCall.direction === 'outgoing' ? 'Calling…' : 'Connecting…';
    if (this.activeCall.status === 'connecting') return 'Connecting…';
    return 'In call';
  }

  endCall() {
    if (!this.activeCall) return;
    const id = this.activeCall.id;
    this.closeCallLocally('');
    if (!this.callEndSent) {
      this.callEndSent = true;
      this.chat.endCall(id).subscribe({ error: () => {} });
    }
  }

  private closeCallLocally(toast: string) {
    this.stopCallPolling();
    this.stopCallTimer();
    if (this.screenStream) {
      this.screenStream.getTracks().forEach((t) => t.stop());
      this.screenStream = null;
    }
    this.screenSharing = false;
    this.savedCameraTrack = null;
    this.stopCallMedia();
    this.activeCall = null;
    this.callError = '';
    this.loadCallHistory();
    if (toast) this.showToast(toast);
    this.refreshView();
  }

  private stopCallMedia() {
    if (this.localStream) {
      for (const track of this.localStream.getTracks()) track.stop();
      this.localStream = null;
    }
    if (this.screenStream) {
      this.screenStream.getTracks().forEach((t) => t.stop());
      this.screenStream = null;
    }
    this.screenSharing = false;
    this.savedCameraTrack = null;
    this.remoteStream = null;
    if (this.peerConnection) {
      try {
        this.peerConnection.close();
      } catch {
        // Already closed.
      }
      this.peerConnection = null;
    }
  }

  // ---------- Group calls: mesh WebRTC, one peer connection per participant ----------
  // Signalling reuses the REST + polling pattern. The offerer for a pair is
  // the member with the lower user id, so two members joining at the same
  // time never both offer to each other.

  checkGroupCalls() {
    if (this.activeCall || this.activeGroupCall || this.incomingCall || this.incomingGroupCall) return;
    this.chat.listIncomingGroupCalls().subscribe({
      next: (res) => {
        if (this.activeCall || this.activeGroupCall || this.incomingCall || this.incomingGroupCall) return;
        const first = res.groupCalls[0];
        if (first) {
          this.incomingGroupCall = first;
          this.playChime();
          this.refreshView();
        }
      },
      error: () => {},
    });
    this.refreshGroupBanner();
  }

  private refreshGroupBanner() {
    this.chat.listActiveGroupCalls().subscribe({
      next: (res) => {
        const selectedId = this.selected?.id;
        const next =
          selectedId && this.view === 'chats'
            ? res.groupCalls.find((g) => g.conversationId === selectedId && g.status === 'active') || null
            : null;
        const changed =
          (next?.id ?? null) !== (this.activeGroupCallForSelected?.id ?? null) ||
          (next?.kind ?? null) !== (this.activeGroupCallForSelected?.kind ?? null);
        this.activeGroupCallForSelected = next;
        if (changed) this.refreshView();
      },
      error: () => {},
    });
  }

  async startGroupCall(kind: 'voice' | 'video', conv: Conversation) {
    if (this.activeCall || this.activeGroupCall || this.incomingCall || this.incomingGroupCall) {
      this.showToast('You are already on a call.');
      return;
    }
    this.groupCallError = '';
    this.callMuted = false;
    this.callCameraOff = false;
    const stream = await this.getCallMedia(kind);
    if (!stream) return;
    this.groupLocalStream = stream;
    this.chat.createGroupCall(conv.id, kind).subscribe({
      next: (res) => {
        this.activeGroupCall = {
          id: res.groupCall.id,
          kind,
          conversationId: conv.id,
          conversationName: this.displayName(conv),
          starterId: res.groupCall.starterId,
          status: 'ringing',
          participants: res.groupCall.participants,
        };
        this.groupCallEndSent = false;
        this.groupLastSignalId = 0;
        this.startGroupPolling();
        this.attachGroupMedia();
        this.refreshView();
      },
      error: (err) => {
        this.stopGroupMedia();
        this.showToast(err?.error?.error || 'Could not start that group call.');
      },
    });
  }

  async acceptIncomingGroupCall() {
    const incoming = this.incomingGroupCall;
    if (!incoming) return;
    await this.joinGroupCallRecord(incoming, true);
  }

  declineIncomingGroupCall() {
    const incoming = this.incomingGroupCall;
    this.incomingGroupCall = null;
    if (incoming) {
      this.chat.declineGroupCall(incoming.id).subscribe({ error: () => {} });
    }
    this.refreshView();
  }

  joinGroupCallFromBanner() {
    const record = this.activeGroupCallForSelected;
    if (!record) return;
    void this.joinGroupCallRecord(record, false);
  }

  private async joinGroupCallRecord(record: GroupCallRecord, declineOnDeny: boolean) {
    if (this.activeCall || this.activeGroupCall || this.incomingCall) {
      this.showToast('You are already on a call.');
      return;
    }
    this.groupCallError = '';
    this.callMuted = false;
    this.callCameraOff = false;
    const stream = await this.getCallMedia(record.kind);
    if (!stream) {
      if (declineOnDeny) {
        this.chat.declineGroupCall(record.id).subscribe({ error: () => {} });
        this.incomingGroupCall = null;
      }
      return;
    }
    this.groupLocalStream = stream;
    this.incomingGroupCall = null;
    this.chat.joinGroupCall(record.id).subscribe({
      next: (res) => {
        this.activeGroupCall = {
          id: res.groupCall.id,
          kind: res.groupCall.kind,
          conversationId: res.groupCall.conversationId,
          conversationName: res.groupCall.conversationName || 'Group chat',
          starterId: res.groupCall.starterId,
          status: 'connecting',
          participants: res.groupCall.participants,
        };
        this.groupCallEndSent = false;
        this.groupLastSignalId = 0;
        void this.syncGroupPeers(res.groupCall.participants);
        this.startGroupPolling();
        this.attachGroupMedia();
        this.refreshView();
      },
      error: (err) => {
        this.stopGroupMedia();
        this.showToast(err?.error?.error || 'Could not join that group call.');
      },
    });
  }

  private startGroupPolling() {
    this.stopGroupPolling();
    this.groupPollTimer = setInterval(() => void this.pollGroupCall(), 1000);
  }

  private stopGroupPolling() {
    if (this.groupPollTimer) clearInterval(this.groupPollTimer);
    this.groupPollTimer = null;
  }

  private async pollGroupCall() {
    const call = this.activeGroupCall;
    if (!call) return;
    this.chat.getGroupCall(call.id).subscribe({
      next: async (res) => {
        if (!this.activeGroupCall || this.activeGroupCall.id !== call.id) return;
        const record = res.groupCall;
        if (record.status === 'ended') {
          this.closeGroupCallLocally('Group call ended.');
          return;
        }
        if (record.status === 'missed') {
          this.closeGroupCallLocally('No answer.');
          return;
        }
        call.participants = record.participants;
        const joined = record.participants.filter((p) => p.status === 'joined');
        await this.syncGroupPeers(record.participants);
        if (joined.length > 1) this.updateGroupStatus();
        this.ensureGroupCallTimer();
        this.refreshView();
        // Re-attach after the render above: tile elements are replaced
        // whenever the participant list changes, which drops srcObject.
        this.attachGroupMedia();
        this.chat.listGroupCallSignals(call.id, this.groupLastSignalId).subscribe({
          next: async (sigRes) => {
            for (const signal of sigRes.signals) {
              this.groupLastSignalId = Math.max(this.groupLastSignalId, signal.id);
              await this.handleGroupSignal(signal);
            }
          },
          error: () => {},
        });
      },
      error: () => {},
    });
  }

  private updateGroupStatus() {
    const call = this.activeGroupCall;
    if (!call) return;
    const joined = call.participants.filter((p) => p.status === 'joined').length;
    const anyConnected = [...this.groupPeers.values()].some((p) => p.connected);
    call.status = anyConnected ? 'connected' : joined > 1 ? 'connecting' : 'ringing';
  }

  private async syncGroupPeers(participants: GroupCallParticipant[]) {
    const joinedIds = participants
      .filter((p) => p.status === 'joined' && p.user.id !== this.me?.id)
      .map((p) => p.user.id);
    for (const peerId of joinedIds) {
      // Offer only when I am the lower id for this pair; the other side waits.
      await this.ensureGroupPeer(peerId, (this.me?.id ?? 0) < peerId);
    }
    for (const [peerId, entry] of [...this.groupPeers.entries()]) {
      if (!joinedIds.includes(peerId)) {
        try {
          entry.pc.close();
        } catch {
          // Already closed.
        }
        this.groupPeers.delete(peerId);
      }
    }
    this.attachGroupMedia();
  }

  private async ensureGroupPeer(peerId: number, shouldOffer: boolean) {
    let entry = this.groupPeers.get(peerId);
    if (entry) return entry;
    const pc = new RTCPeerConnection({
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
    });
    entry = { pc, stream: null, connected: false };
    this.groupPeers.set(peerId, entry);
    if (this.groupLocalStream) {
      for (const track of this.groupLocalStream.getTracks()) {
        pc.addTrack(track, this.groupLocalStream);
      }
    }
    pc.onicecandidate = (event) => {
      if (event.candidate && this.activeGroupCall) {
        const candidate = event.candidate.toJSON();
        this.chat
          .sendGroupCallSignal(this.activeGroupCall.id, 'ice-candidate', { candidate }, peerId)
          .subscribe({ error: () => {} });
      }
    };
    pc.ontrack = (event) => {
      entry!.stream = event.streams[0] || new MediaStream([event.track]);
      entry!.connected = true;
      this.updateGroupStatus();
      this.ensureGroupCallTimer();
      this.attachGroupMedia();
      this.refreshView();
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') {
        entry!.connected = true;
        this.updateGroupStatus();
        this.refreshView();
      }
      if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
        entry!.connected = false;
        this.groupCallError = 'The connection to one participant was lost.';
        this.refreshView();
      }
    };
    if (shouldOffer) {
      try {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        if (this.activeGroupCall) {
          this.chat
            .sendGroupCallSignal(this.activeGroupCall.id, 'offer', { sdp: offer.sdp, type: offer.type }, peerId)
            .subscribe({ error: () => {} });
        }
      } catch {
        // The other side offered first; answer when its offer arrives.
      }
    }
    return entry;
  }

  private async handleGroupSignal(signal: {
    kind: string;
    payload: Record<string, unknown>;
    senderId: number;
  }) {
    const call = this.activeGroupCall;
    if (!call || signal.senderId === this.me?.id) return;
    const entry = await this.ensureGroupPeer(signal.senderId, false);
    const pc = entry.pc;
    try {
      if (signal.kind === 'offer' && typeof signal.payload['sdp'] === 'string') {
        await pc.setRemoteDescription({ type: 'offer', sdp: signal.payload['sdp'] as string });
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        this.chat
          .sendGroupCallSignal(call.id, 'answer', { sdp: answer.sdp, type: answer.type }, signal.senderId)
          .subscribe({ error: () => {} });
      } else if (signal.kind === 'answer' && typeof signal.payload['sdp'] === 'string') {
        await pc.setRemoteDescription({ type: 'answer', sdp: signal.payload['sdp'] as string });
      } else if (signal.kind === 'ice-candidate' && signal.payload['candidate']) {
        await pc.addIceCandidate(signal.payload['candidate'] as RTCIceCandidateInit);
      } else if (signal.kind === 'hangup') {
        try {
          pc.close();
        } catch {
          // Already closed.
        }
        this.groupPeers.delete(signal.senderId);
        this.refreshView();
      }
    } catch {
      // A stale or out-of-order signal: ignore it rather than dropping the call.
    }
  }

  trackGroupTile(_index: number, tile: { id: number; member: Member; isMe: boolean }): number {
    return tile.id;
  }

  groupCallTiles(): { id: number; member: Member; isMe: boolean }[] {
    const call = this.activeGroupCall;
    if (!call || !this.me) return [];
    const tiles: { id: number; member: Member; isMe: boolean }[] = [
      { id: this.me.id, member: this.me, isMe: true },
    ];
    for (const p of call.participants) {
      if (p.status === 'joined' && p.user.id !== this.me.id) {
        tiles.push({ id: p.user.id, member: p.user, isMe: false });
      }
    }
    return tiles;
  }

  tileHasStream(tile: { id: number; isMe: boolean }): boolean {
    if (tile.isMe) return this.groupLocalStream !== null;
    return this.groupPeers.get(tile.id)?.stream !== null;
  }

  groupCallStatusText(): string {
    const call = this.activeGroupCall;
    if (!call) return '';
    const joined = call.participants.filter((p) => p.status === 'joined').length;
    if (call.status === 'ringing') return 'Calling… Waiting for others to join.';
    if (call.status === 'connecting') return `Connecting… ${joined} in the call`;
    return `In call · ${joined} people`;
  }

  private attachGroupMedia() {
    const attach = () => {
      const overlay = document.querySelector('.call-overlay.group-call');
      if (!overlay) return;
      const local = overlay.querySelector('video.local-video') as HTMLVideoElement | null;
      if (local && this.groupLocalStream) local.srcObject = this.groupLocalStream;
      overlay.querySelectorAll('video.remote-video').forEach((el) => {
        const video = el as HTMLVideoElement;
        const peerId = Number(video.getAttribute('data-peer-id'));
        const stream = this.groupPeers.get(peerId)?.stream;
        if (stream) {
          video.srcObject = stream;
          video.volume = this.callSpeakerOn ? 1 : 0;
        }
      });
      overlay.querySelectorAll('audio.remote-audio').forEach((el) => {
        const audio = el as HTMLAudioElement;
        const peerId = Number(audio.getAttribute('data-peer-id'));
        const stream = this.groupPeers.get(peerId)?.stream;
        if (stream) audio.srcObject = stream;
      });
    };
    setTimeout(attach, 60);
    setTimeout(attach, 400);
  }

  toggleGroupCallMute() {
    this.callMuted = !this.callMuted;
    if (this.groupLocalStream) {
      for (const track of this.groupLocalStream.getAudioTracks()) track.enabled = !this.callMuted;
    }
    this.refreshView();
  }

  toggleGroupCallCamera() {
    if (this.screenSharing) {
      this.showToast('Stop screen sharing to turn the camera on or off.');
      return;
    }
    this.callCameraOff = !this.callCameraOff;
    if (this.groupLocalStream) {
      for (const track of this.groupLocalStream.getVideoTracks()) {
        track.enabled = !this.callCameraOff;
      }
    }
    this.attachGroupMedia();
    this.refreshView();
  }

  toggleGroupCallSpeaker() {
    this.callSpeakerOn = !this.callSpeakerOn;
    const overlay = document.querySelector('.call-overlay.group-call');
    overlay?.querySelectorAll('video.remote-video').forEach((el) => {
      (el as HTMLVideoElement).volume = this.callSpeakerOn ? 1 : 0;
    });
    this.refreshView();
  }

  leaveGroupCall() {
    if (!this.activeGroupCall) return;
    const id = this.activeGroupCall.id;
    this.closeGroupCallLocally('');
    if (!this.groupCallEndSent) {
      this.groupCallEndSent = true;
      this.chat.leaveGroupCall(id).subscribe({ error: () => {} });
    }
  }

  endGroupCallForAll() {
    if (!this.activeGroupCall) return;
    const id = this.activeGroupCall.id;
    this.closeGroupCallLocally('');
    if (!this.groupCallEndSent) {
      this.groupCallEndSent = true;
      this.chat.endGroupCall(id).subscribe({ error: () => {} });
    }
  }

  private closeGroupCallLocally(toast: string) {
    this.stopGroupPolling();
    this.stopGroupCallTimer();
    if (this.screenStream) {
      this.screenStream.getTracks().forEach((t) => t.stop());
      this.screenStream = null;
    }
    this.screenSharing = false;
    this.savedCameraTrack = null;
    this.stopGroupMedia();
    this.activeGroupCall = null;
    this.activeGroupCallForSelected = null;
    this.groupCallError = '';
    if (toast) this.showToast(toast);
    this.refreshView();
  }

  private stopGroupMedia() {
    if (this.groupLocalStream) {
      for (const track of this.groupLocalStream.getTracks()) track.stop();
      this.groupLocalStream = null;
    }
    if (this.screenStream) {
      this.screenStream.getTracks().forEach((t) => t.stop());
      this.screenStream = null;
    }
    this.screenSharing = false;
    this.savedCameraTrack = null;
    for (const entry of this.groupPeers.values()) {
      try {
        entry.pc.close();
      } catch {
        // Already closed.
      }
    }
    this.groupPeers.clear();
  }

  showToast(text: string) {
    this.toast = text;
    setTimeout(() => (this.toast = ''), 3500);
  }

  switchView(view: 'chats' | 'family' | 'photos' | 'calls' | 'settings' | 'admin') {
    if (view === 'admin' && !this.isAdminOrSuper()) {
      this.adminDenied = true;
      this.view = 'admin';
      this.refreshView();
      return;
    }
    this.view = view;
    if (view === 'admin') {
      this.adminDenied = false;
      this.loadAdminData();
      this.startAdminPolling();
    } else {
      this.stopAdminPolling();
    }
    if (view === 'photos') this.loadAllPhotos();
    if (view === 'calls') this.loadCallHistory();
    if (view === 'chats') this.refreshAll(true);
    if (view === 'settings') void this.refreshPushStatus();
  }

  setAdminTab(tab: 'overview' | 'users' | 'groups' | 'reports' | 'system-settings' | 'family') {
    if (tab === 'system-settings' || tab === 'family') {
      if (!this.isSuperuser()) return;
    }
    this.adminTab = tab;
    this.adminReturnTab = tab;
    if (tab === 'overview') this.loadAdminData();
    if (tab === 'users') this.loadMembers();
    if (tab === 'groups') this.loadAdminGroups();
    if (tab === 'reports') this.loadReports();
    if (tab === 'system-settings') this.loadSystemSettings();
    if (tab === 'family') this.loadFamily();
    this.refreshView();
  }

  openAdminSettings() {
    this.adminReturnTab = this.adminTab;
    this.settingsBackTarget = 'admin';
    this.switchView('settings');
  }

  backFromSettings() {
    if (this.settingsBackTarget === 'admin' && this.isAdminOrSuper()) {
      this.adminTab = this.adminReturnTab;
      this.switchView('admin');
    } else {
      this.switchView('chats');
    }
  }

  openAdminConsole() {
    this.closeMenus();
    this.switchView('admin');
  }

  // ---------- Admin console (admin only; figures from the API) ----------
  loadAdminData() {
    this.loadAdminOverview();
    this.loadAdminGroups();
    this.loadReports();
    this.loadMembers();
    if (this.adminTab === 'system-settings' && this.isSuperuser()) this.loadSystemSettings();
    if (this.adminTab === 'family' && this.isSuperuser()) this.loadFamily();
  }

  loadAdminOverview() {
    this.chat.getAdminOverview().subscribe({
      next: (res) => {
        this.adminOverview = res.overview;
        this.openReportsCount = res.overview.openReports;
        this.refreshView();
      },
      error: () => {
        this.adminError = 'Could not load the admin overview.';
      },
    });
  }

  loadAdminGroups() {
    this.chat.listAdminGroups(this.adminGroupSearch.trim()).subscribe({
      next: (res) => {
        this.adminGroups = res.groups;
        this.refreshView();
      },
      error: () => {
        this.adminError = 'Could not load the groups.';
      },
    });
  }

  onAdminGroupSearch() {
    this.loadAdminGroups();
  }

  loadReports() {
    this.chat.listReports(this.reportFilter).subscribe({
      next: (res) => {
        this.reports = res.reports;
        this.openReportsCount = res.openCount;
        this.refreshView();
      },
      error: () => {
        this.adminError = 'Could not load the reports.';
      },
    });
  }

  setReportFilter(filter: 'open' | 'resolved' | 'all') {
    this.reportFilter = filter;
    this.loadReports();
  }

  private startAdminPolling() {
    this.stopAdminPolling();
    this.adminPollTimer = setInterval(() => {
      if (this.view === 'admin' && !this.adminDenied) this.loadAdminOverview();
    }, 20000);
  }

  private stopAdminPolling() {
    if (this.adminPollTimer) clearInterval(this.adminPollTimer);
    this.adminPollTimer = null;
  }

  filteredAdminMembers(): Member[] {
    const q = this.adminUserSearch.trim().toLowerCase();
    return this.members.filter((m) => {
      if (this.adminUserFilter === 'active' && m.status !== 'active') return false;
      if (this.adminUserFilter === 'suspended' && m.status !== 'disabled') return false;
      if (q && !m.fullName.toLowerCase().includes(q) && !m.login.toLowerCase().includes(q)) return false;
      return true;
    });
  }

  adminSetMemberStatus(member: Member, enable: boolean) {
    const call = enable ? this.chat.enableMember(member.id) : this.chat.disableMember(member.id);
    call.subscribe({
      next: () => {
        this.loadMembers();
        this.loadAdminOverview();
        this.refreshView();
      },
      error: (err) => this.showToast(err?.error?.error || 'Could not change that account.'),
    });
  }

  adminRemoveMember(member: Member) {
    this.removeMember(member);
    this.loadAdminOverview();
  }

  openAdminGroup(group: AdminGroup) {
    this.chat.getConversation(group.id).subscribe({
      next: (res) => {
        this.selectConversation(res.conversation);
      },
      error: (err) => {
        // An admin who is not a member of the group cannot open it in chats;
        // membership is never added silently and there is no admin read bypass.
        this.showToast(
          err?.status === 404
            ? 'You are not a member of that group, so it cannot be opened in chats.'
            : 'Could not open that group.'
        );
      },
    });
  }

  groupLastMessageLabel(group: AdminGroup): string {
    if (!group.lastMessageAt) return 'No messages yet';
    return this.timeLabel(group.lastMessageAt);
  }

  filteredAdminGroups(): AdminGroup[] {
    return this.adminGroups.filter((g) => {
      if (this.adminGroupFilter === 'active' && g.archived) return false;
      if (this.adminGroupFilter === 'archived' && !g.archived) return false;
      return true;
    });
  }

  archiveAdminGroup(group: AdminGroup) {
    if (!window.confirm(`Archive "${group.name || 'Group chat'}"? Members will not see it until it is restored.`)) return;
    this.chat.archiveAdminGroup(group.id).subscribe({
      next: () => {
        this.loadAdminGroups();
        this.loadAdminOverview();
        this.showToast('Group archived.');
        this.refreshView();
      },
      error: (err) => this.showToast(err?.error?.error || 'Could not archive that group.'),
    });
  }

  restoreAdminGroup(group: AdminGroup) {
    this.chat.restoreAdminGroup(group.id).subscribe({
      next: () => {
        this.loadAdminGroups();
        this.loadAdminOverview();
        this.showToast('Group restored.');
        this.refreshView();
      },
      error: (err) => this.showToast(err?.error?.error || 'Could not restore that group.'),
    });
  }

  deleteAdminGroup(group: AdminGroup) {
    if (
      !window.confirm(
        `Delete "${group.name || 'Group chat'}" for everyone? Its messages and photos will be gone for all members. This cannot be undone.`
      )
    )
      return;
    this.chat.deleteAdminGroup(group.id).subscribe({
      next: () => {
        this.loadAdminGroups();
        this.loadAdminOverview();
        if (this.selected?.id === group.id) {
          this.selected = null;
        this.setChatUrl(null);
          this.messages = [];
          this.loadConversations(true);
        }
        this.showToast('Group deleted.');
        this.refreshView();
      },
      error: (err) => this.showToast(err?.error?.error || 'Could not delete that group.'),
    });
  }

  setMemberRole(member: Member, role: string) {
    if (!role || role === member.role) return;
    this.chat.setMemberRole(member.id, role).subscribe({
      next: () => {
        this.loadMembers();
        this.showToast(`${member.fullName} is now ${role === 'superuser' ? 'a super user' : role === 'admin' ? 'an admin' : 'a member'}.`);
        this.refreshView();
      },
      error: (err) => {
        this.loadMembers();
        this.showToast(err?.error?.error || 'Could not change that role.');
        this.refreshView();
      },
    });
  }

  // ---------- System settings (superuser only) ----------
  loadSystemSettings() {
    this.systemSettingsError = '';
    this.systemSettingsSaved = false;
    this.chat.getSystemSettings().subscribe({
      next: (res) => {
        this.systemSettings = res.settings;
        this.refreshView();
      },
      error: (err) => {
        this.systemSettingsError = err?.error?.error || 'Could not load the system settings.';
        this.refreshView();
      },
    });
  }

  saveSystemSettings() {
    if (!this.systemSettings) return;
    this.systemSettingsError = '';
    this.systemSettingsSaved = false;
    this.chat.saveSystemSettings(this.systemSettings).subscribe({
      next: (res) => {
        this.systemSettings = res.settings;
        this.systemSettingsSaved = true;
        // Member-visible settings take effect at once for this session.
        this.memberSettings = {
          ...this.memberSettings,
          allowSignUp: res.settings.allowSignUp,
          videoCallsEnabled: res.settings.videoCallsEnabled,
          maxUploadMb: res.settings.maxUploadMb,
          maxGroupCallParticipants: res.settings.maxGroupCallParticipants,
        };
        this.showToast('System settings saved.');
        this.refreshView();
      },
      error: (err) => {
        this.systemSettingsError = err?.error?.error || 'Could not save the system settings.';
        this.refreshView();
      },
    });
  }

  // ---------- Family & Check-in (superuser only) ----------
  loadFamily() {
    this.familyError = '';
    this.chat.listFamilyMembers().subscribe({
      next: (res) => {
        this.familySupervisor = res.supervisor;
        this.familyChildren = res.children;
        if (this.selectedChild) {
          const fresh = res.children.find((c) => c.member.id === this.selectedChild!.member.id);
          this.selectedChild = fresh || null;
          if (this.selectedChild) this.loadCheckIn(this.selectedChild.member.id, true);
        }
        this.refreshView();
      },
      error: (err) => {
        this.familyError = err?.error?.error || 'Could not load the family members.';
        this.refreshView();
      },
    });
  }

  onFamilySearch() {
    const q = this.familySearch.trim();
    if (q.length < 2) {
      this.familySearchResults = [];
      this.refreshView();
      return;
    }
    this.chat.searchFamily(q).subscribe({
      next: (res) => {
        this.familySearchResults = res.members;
        this.refreshView();
      },
      error: () => {
        this.familySearchResults = [];
        this.refreshView();
      },
    });
  }

  selectFamilyCandidate(m: Member & { linked: boolean }) {
    this.familyCandidate = m;
    this.refreshView();
  }

  linkFamilyCandidate() {
    if (!this.familyCandidate) return;
    this.familyError = '';
    this.chat.linkFamilyMember(this.familyCandidate.id).subscribe({
      next: () => {
        this.familyCandidate = null;
        this.familySearch = '';
        this.familySearchResults = [];
        this.loadFamily();
        this.showToast('Added to your family.');
        this.refreshView();
      },
      error: (err) => {
        this.familyError = err?.error?.error || 'Could not add that account to your family.';
        this.refreshView();
      },
    });
  }

  unlinkFamilyChild(child: FamilyChild) {
    if (!window.confirm(`Remove ${child.member.fullName} from your family? Their blocks will be cleared and messaging will be unpaused.`)) return;
    this.chat.unlinkFamilyMember(child.member.id).subscribe({
      next: () => {
        if (this.selectedChild?.member.id === child.member.id) {
          this.selectedChild = null;
          this.checkIn = null;
          this.checkInMessages = [];
          this.checkInSelectedConversation = null;
        }
        this.loadFamily();
        this.showToast('Removed from your family.');
        this.refreshView();
      },
      error: (err) => this.showToast(err?.error?.error || 'Could not remove that family member.'),
    });
  }

  selectFamilyChild(child: FamilyChild) {
    this.selectedChild = child;
    this.checkInSelectedConversation = null;
    this.checkInMessages = [];
    this.loadCheckIn(child.member.id);
  }

  loadCheckIn(childId: number, quiet = false) {
    this.checkInError = '';
    this.chat.getFamilyCheckIn(childId).subscribe({
      next: (res) => {
        this.checkIn = res;
        if (!quiet) this.refreshView();
        else this.refreshView();
      },
      error: (err) => {
        this.checkInError = err?.error?.error || 'Could not load the check-in.';
        this.refreshView();
      },
    });
  }

  selectCheckInConversation(conv: FamilyConversation) {
    if (!this.selectedChild) return;
    this.checkInSelectedConversation = conv;
    this.checkInMessages = [];
    this.chat.getFamilyCheckInMessages(this.selectedChild.member.id, conv.id).subscribe({
      next: (res) => {
        this.checkInMessages = res.messages;
        this.refreshView();
      },
      error: (err) => {
        this.checkInError = err?.error?.error || 'Could not load those messages.';
        this.refreshView();
      },
    });
  }

  togglePauseChild(child: FamilyChild) {
    const paused = !child.member.messagingPaused;
    this.chat.setMessagingPaused(child.member.id, paused).subscribe({
      next: (res) => {
        child.member.messagingPaused = res.messagingPaused;
        this.showToast(paused ? 'Messaging paused for this child.' : 'Messaging resumed for this child.');
        this.loadFamily();
        this.refreshView();
      },
      error: (err) => this.showToast(err?.error?.error || 'Could not change messaging for this child.'),
    });
  }

  blockCheckInContact(conv: FamilyConversation) {
    if (!this.selectedChild || conv.kind !== 'private') return;
    const other = conv.members.find((m) => m.id !== this.selectedChild!.member.id);
    if (!other) return;
    this.chat.blockFamilyContact(this.selectedChild.member.id, other.id).subscribe({
      next: () => {
        this.showToast(`${other.fullName} is blocked for this child.`);
        this.loadCheckIn(this.selectedChild!.member.id);
        this.loadFamily();
        this.refreshView();
      },
      error: (err) => this.showToast(err?.error?.error || 'Could not block that contact.'),
    });
  }

  unblockFamilyContact(child: FamilyChild, blocked: { id: number; fullName: string }) {
    this.chat.unblockFamilyContact(child.member.id, blocked.id).subscribe({
      next: () => {
        this.showToast(`${blocked.fullName} is unblocked for this child.`);
        if (this.selectedChild?.member.id === child.member.id) this.loadCheckIn(child.member.id);
        this.loadFamily();
        this.refreshView();
      },
      error: (err) => this.showToast(err?.error?.error || 'Could not unblock that contact.'),
    });
  }

  familyConversationName(conv: FamilyConversation): string {
    if (conv.kind === 'group') return conv.name || 'Group chat';
    const childId = this.selectedChild?.member.id;
    const other = conv.members.find((m) => m.id !== childId);
    return other ? other.fullName : 'Private chat';
  }

  familyConversationPreview(conv: FamilyConversation): string {
    if (!conv.lastMessage) return 'No messages yet';
    if (conv.lastMessage.kind === 'photo') return 'Photo message';
    return conv.lastMessage.body || 'Photo message';
  }

  familyChildPresence(child: FamilyChild): string {
    const m = child.member;
    if (m.presence === 'online') return 'Online';
    if (m.lastSeenAt) return this.timeAgo(m.lastSeenAt);
    return 'Offline';
  }

  checkInSubline(): string {
    if (!this.checkIn) return '';
    const flagged = this.checkIn.flaggedCount;
    return `${this.checkIn.activeChats} active chats · ${flagged} conversation${flagged === 1 ? '' : 's'} flagged for parent attention`;
  }

  isConversationBlocked(conv: FamilyConversation): boolean {
    if (!this.selectedChild) return false;
    const other = conv.members.find((m) => m.id !== this.selectedChild!.member.id);
    if (!other) return false;
    return this.selectedChild.blocked.some((b) => b.id === other.id);
  }

  openFamilyAccountSettings() {
    this.adminReturnTab = 'family';
    this.settingsBackTarget = 'admin';
    this.switchView('settings');
  }

  backToAdminOverview() {
    this.setAdminTab('overview');
  }

  openNewGroupFromAdmin() {
    this.openNewChat();
  }

  // ---------- Moderation reports ----------
  openReportDialog(msg: ChatMessage) {
    this.reportTarget = msg;
    this.reportReason = 'Spam links';
    this.reportNote = '';
    this.reportError = '';
    this.reportBusy = false;
    this.reportMenuFor = null;
    this.showReportDialog = true;
    this.refreshView();
  }

  closeReportDialog() {
    this.showReportDialog = false;
    this.reportTarget = null;
    this.refreshView();
  }

  submitReport() {
    if (!this.reportTarget || this.reportBusy) return;
    this.reportBusy = true;
    this.reportError = '';
    this.chat
      .createReport(this.reportTarget.id, this.reportReason, this.reportNote.trim() || null)
      .subscribe({
        next: (res) => {
          this.reportBusy = false;
          this.showReportDialog = false;
          this.reportTarget = null;
          this.showToast(
            res.message || (res.duplicate ? 'You have already reported this message.' : 'Report sent. The admin will review it.')
          );
          this.refreshView();
        },
        error: (err) => {
          this.reportBusy = false;
          this.reportError = err?.error?.error || 'Could not send that report.';
          this.refreshView();
        },
      });
  }

  reportTitle(report: ReportItem): string {
    return `${report.reason} in ${report.conversationName}`;
  }

  reportQuote(report: ReportItem): string {
    if (report.messageDeleted) return 'This message was removed.';
    if (report.messageKind === 'photo') return 'Photo message';
    return report.messageBody || '';
  }

  resolutionLabel(report: ReportItem): string {
    if (report.resolution === 'dismissed') return 'Dismissed';
    if (report.resolution === 'suspended') return 'User suspended';
    if (report.resolution === 'message_removed') return 'Message removed';
    return 'Resolved';
  }

  actOnReport(report: ReportItem, action: 'dismiss' | 'suspend' | 'remove-message') {
    const call =
      action === 'dismiss'
        ? this.chat.dismissReport(report.id)
        : action === 'suspend'
          ? this.chat.suspendReport(report.id)
          : this.chat.removeMessageReport(report.id);
    call.subscribe({
      next: () => {
        this.loadReports();
        this.loadAdminOverview();
        this.loadMembers();
        if (this.selected) this.loadMessages(true);
        this.showToast(
          action === 'dismiss'
            ? 'Report dismissed.'
            : action === 'suspend'
              ? 'That account was suspended.'
              : 'That message was removed.'
        );
        this.refreshView();
      },
      error: (err) => this.showToast(err?.error?.error || 'Could not do that.'),
    });
  }

  timeAgo(iso: string): string {
    const then = new Date(iso).getTime();
    const diff = Math.max(0, Date.now() - then);
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return 'Just now';
    if (mins < 60) return `${mins}m ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    if (days === 1) return 'Yesterday';
    if (days < 7) return `${days}d ago`;
    return new Date(iso).toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: 'Asia/Manila',
    });
  }

  onTabChange() {
    this.loadConversations(true);
  }

  // The chat-list search also avoids [(ngModel)] + a request per keypress:
  // store the text at once (polls and tab changes read the field), and
  // reload the list after a short pause in typing. Same results.
  onSearchInput(event: Event) {
    this.search = (event.target as HTMLInputElement).value;
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => {
      this.searchTimer = null;
      this.loadConversations(true);
    }, 200);
  }
}
