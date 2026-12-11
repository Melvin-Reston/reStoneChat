# Re-Stone Chat — Redesign 3

Private chat for family and class. A separate project, not for public users,
and not for income. Simple: chat, group chat, private chat, emojis, 1-to-1
voice + video calls, and real group voice + video calls.

## Web Push notifications (apply-last build)

Real push notifications for new messages and incoming calls, even when
the installed app is closed. A service worker (`frontend/public/sw.js`,
push only — it never caches the app) shows the notification and opens
the right chat when tapped; it stays quiet when that same chat is
already open and focused.

Upgrade: unzip this build last/alone over the `familychat` folder and
keep the existing `backend/.env`. Run `npm install` in `backend` (one
new dependency: `web-push`), then `npm run migrate` in `backend` —
expect `Applied 007_web_push.sql` (001–006 "Already applied"). No
frontend `npm install` is needed and no VAPID keys need setting: the
server generates its own key pair once and stores it in the database
(`VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` in
`backend/.env` are optional overrides only). Then push `test`, merge
to `live` as usual.

On each phone: open the installed Re-Stone Chat app, go to Account &
Settings → Notifications, tap **Enable** under "Notifications on this
device" (or turn Message alerts on), allow notifications when the
browser asks, then tap **Send test notification** to confirm.

Limits: on iPhone/iPad this works only from the Home Screen installed
app (iOS 16.4+), not a Safari tab. Aggressive battery savers can delay
notifications. The free Render API sleeping can delay the first
message/call that wakes it, so that notification can arrive late.
Signing out removes that device's subscription server-side, so a
shared phone stops getting the previous user's notifications.

## Redesign 3 — Super user, Group management, System settings, Family & Check-in

Redesign 3 is built on Redesign 2. The screens below come from the three
images Melvin supplied for this redesign. As before, every name, number,
email, phone number, and message in those images was a sample only and is
NOT in this app — all data is real, from the API. Users have a
login/username only: the app never invents an email address or a phone
number for any user.

## Redesign 3 Fix 1 — six fixes from Melvin's screenshots (no new migration)

Fix 1 is an upgrade over Redesign 3. Run `npm run migrate` as usual: it
must report 001–005 "Already applied". No new migration, no new
dependency.

### Duplicate group names are refused
Creating a group whose name matches an ACTIVE group case-insensitively
(after trimming) is refused with a plain 400 error, "A group with that
name already exists.", shown in the new-group flow. Archived groups do
not reserve their name: archiving a group frees its name for reuse, and
restoring is the way back for an archived group. Private chats have no
name and are unaffected. There is deliberately no database unique
index: groups with the same name that already exist (for example several
groups created before this fix) are left exactly as they are — archive
the extras from Group management instead of deleting or renaming them.

### Photo previews actually show the picture
Photo messages used to render a bare `/api/uploads/<name>` URL in an
`<img>` tag, but serving an upload requires the signed-in user's
Authorization header, which a plain `<img>` request never sends — so the
image always failed and only the "Shared photo" alt text showed. Photos
are now fetched with the same authenticated request the API calls use,
turned into an object URL, cached per photo, and shown in message
bubbles, the Photos view, and the info-drawer shared photos. Clicking a
photo opens a full-size overlay (Esc or backdrop click closes it). If a
photo cannot be loaded, the bubble shows "Photo could not be loaded."
Upload authentication is unchanged and no token is put in a URL.

### Photo thumbnails and tap to enlarge
A sent photo shows as a small thumbnail inside its bubble: at most
180px wide on desktop and 150px on phones, keeping its aspect ratio
and never upscaling a smaller image. Tapping (or clicking) the
thumbnail opens the enlarged photo, fitted entirely inside the
viewport (at most 92vw by 92vh, never cropped), with a dark backdrop
and a close ×; it closes on the ×, on a backdrop tap, and on Esc, and
opens from the keyboard too (focus the thumbnail and press Enter or
Space). The enlarged view reuses the already-loaded image. The
composer attach preview stays a small 88px square, and the Photos
view and info-drawer tiles are unchanged.

### Photos are compressed before upload
A photo is shrunk in the browser before it leaves the phone, so
storage holds a small file instead of the full-size camera original —
on both the Cloudinary path and the local-disk fallback. If the
longest side is over 1600px it is downscaled to 1600px (aspect kept)
and encoded as JPEG at quality 0.82 on a white background. A photo
that is already small (at most 500 KB and longest side at most
1600px) is sent untouched, and animated GIFs are sent untouched so
the animation survives. Phone-camera rotation is honoured, so a
rotated photo ends up upright. The composer preview shows the
compressed version, which is exactly what will be sent. Photos sent
before this fix stay at their original size; only new uploads are
smaller. The backend is unchanged: it stores whatever it receives,
and its size-limit check still applies to the upload.

### Swipe to reply
Swipe right on any message bubble — a touch swipe on a phone or a
mouse drag on desktop — to reply to it. The swipe must travel at
least 60px and be clearly more horizontal than vertical, so normal
scrolling never triggers it, and the bubble follows the finger while
swiping. A press-and-hold without horizontal movement still opens
the reaction picker instead. When a swipe triggers, a quote bar
appears above the composer ("Replying to <name>" plus the quoted
text, or "Photo" for a photo message) with a × to cancel; sending
while the bar is shown sends the message as a reply, and starting a
reply to a different message replaces the draft. A reply shows a
small quoted block at the top of its bubble (sender name + snippet,
or "Photo"); tapping the quote jumps to the original message and
briefly highlights it, or does nothing when the original is not
loaded. If the original message was deleted, the quote reads
"Message unavailable". (Migration 006: `reply_to_id` on messages;
the reference is kept when the original is deleted so the quote can
render as unavailable, and the send-time check enforces that the
quoted message exists and belongs to the same conversation.)

### Deleting your own message (for everyone)
The author of a message can delete it for everyone, and an admin or
superuser can delete any message. Long-press a message (or hold the
mouse button on desktop, or use the 😊 button) to open the reaction
picker, where Delete appears only when you are allowed to delete
that message — your own messages for everyone, any message for an
admin/superuser, never someone else's message for a regular member.
Deleting asks first ("Delete this message?" or "Delete this photo?",
it cannot be undone); confirming removes the message from the chat
for everyone. Replies quoting a deleted message show "Message
unavailable". Deleting a photo message also deletes the stored photo
itself, so it stops taking up storage: a local-disk photo is removed
from the server's disk, and a Cloudinary photo is destroyed from
Cloudinary (see "Fix 5" below — destroying from Cloudinary needs two
extra values in `backend/.env`, and without them the message is still
deleted and the Cloudinary file is left in place). The message is
always deleted even if removing the photo fails. The retention purge
(automatic deletion of old messages) does not yet delete stored
photos — that is still open.

### No sender names above messages
No name is shown above any message bubble — not above your own
messages, not in direct chats, not in group chats. The reply quote
block is the one exception: it still names the quoted sender, since
that is the reply context. To see who sent a message in a group
chat, tap the avatar beside an incoming message: a small card shows
that member's name and login. Own messages have no avatar. In a
direct chat the avatar behaves as before. Tapping the read ticks
(✓ / ✓✓) on your own message opens a "Seen by" popup listing who
has seen it, using the readers the server reports — readers who
opted out of read receipts are already excluded there, so they never
appear. If nobody has seen it yet, the popup says so plainly. No
per-reader time is shown: the server returns reader names only.
Both popups close on an outside tap, on ×, and on Esc.

### Desktop top bar, admin ⋯ menus, new-group labels, supervision banner
- On desktop (901px and wider) there is one full-width top bar: the
  brand on the left, the selected conversation in the middle, and Call,
  info, Admin console (admin/superuser), the new-chat pencil, and the
  own avatar with its menu at the top right. On phones the layout is
  exactly as before (brand, pencil, and avatar in the sidebar header;
  the conversation header unchanged). The avatar menu now also closes
  on an outside click and on Esc.
- The Users and Groups tables in the Admin console use a single ⋯ menu
  per row (Suspend/Restore and Remove; Open and Archive/Restore). The
  signed-in user's own row shows no menu and no role dropdown, as
  before. Reports cards are unchanged.
- The new-group modal no longer shows the "Select members" and "Search
  members" labels; a divider line above the search box separates the
  group-name section from the member search, with the "N selected"
  count at the right end of the divider. The search box keeps its
  placeholder and works as before.
- The "Supervised by …" banner is removed from Account & Settings.
  Supervision itself is unchanged: Family & Check-in, family links,
  pause, and block all still work.

### Super user role and permissions

There are now three roles: **Super user**, **Admin**, and **Member**.

- The **super user** can do everything an admin can do, plus Family &
  Check-in, System settings, and changing user roles. Only a super user
  can promote or demote roles. A super user can never change their own
  role, and the last super user can never be demoted or removed — the
  app refuses plainly. An admin can never promote anyone to super user.
- An **admin** has the existing Admin Console (Overview, Users, Groups,
  Reports) only — no Family & Check-in, no System settings. Admin
  endpoints return 403 for anyone without access, and the nav items are
  hidden for roles without access.
- A **member** has no admin access at all.

Which account is the super user: on a fresh database the seed creates
the first account (`admin`) with role Super user. On an upgrade
database, migration 005 promotes the earliest-created account with role
Admin to Super user (exactly one). If a database somehow has no super
user, the migration promotes the earliest admin; if there is no admin
at all, the seed creates the super user.

Role changes happen in the admin Users table: a super user picks
Member / Admin / Super user for any other account. Disabling and
removing accounts work as before (an admin can also create accounts;
only a super user can create a super user account). The chat view now
has a visible **Admin console** button in the sidebar header for super
users and admins (in addition to the avatar-menu entry), and the Admin
Console sidebar keeps **Open chat app** at the bottom to return to
chats.

### Group management (archive / restore)

The admin Groups view is now Group management, as in the supplied
image: "Group management" + "Inspect active group chats, member
counts, and archive status.", a dark-green **New group** button (the
existing new-group flow), an "All groups" card with a "Search groups"
input and All / Active / Archived filter pills, and columns Group
(avatar, bold name, "Created by \<real creator name\>") / Members (real
count) / Status (Active mint pill / Archived grey pill) / Last active
(real last-message time, "No messages yet" when none) / Action (Archive
/ Restore outline pills, plus the existing Open action). Search
filters by group name; the pills filter by archive status.

Archiving is real: an archived group disappears from every member's
chat list, and members cannot send messages or start calls in it (a
plain refusal). The history is not deleted — an admin restores the
group from Group management and it reappears. Private conversations
are never archived. The Open action still works only for groups the
admin is a member of; a non-member admin sees the plain message and
membership is never added silently.

### System settings (super user only)

The admin sidebar Settings item is now **System settings** (super user
only; hidden and 403 for everyone else). The personal Account &
Settings page is NOT lost: it stays reachable from the avatar menu,
from the Family & Check-in "Account settings" pill, and through the
existing settings back flow. System settings are stored in the
`app_settings` table (one row, seeded with defaults by migration 005)
and enforced by the backend — every control below is real, except the
one called out as not set up:

- **Account registration — Allow public sign-up** (default ON): when
  OFF, self-registration returns 403 with a plain message and the
  sign-in screen hides the Create-account buttons ("New accounts are
  created by an admin."). The subline in the app says "Anyone can
  create a new account." — the image's wording mentioned an email
  address, but this app has no email addresses, so the app does not
  claim email sign-up exists.
- **Require email verification** — NOT SET UP, and deliberately not
  faked: the app collects no email addresses and sends no email, so it
  cannot verify new accounts. The toggle is rendered DISABLED with the
  note: "Email verification is not set up yet — this app does not
  collect email addresses or send email, so it cannot verify new
  accounts. Leave it off unless email sign-up is added." The setting is
  stored (default OFF) but never blocks sign-ups.
- **Messaging & retention — Message retention period** (30 days / 90
  days / 6 months / 1 year / Forever, default 1 year): real. A purge
  runs when the backend starts and every 24 hours, deleting messages
  older than the period (reactions and reads cascade; photo files are
  left on disk, as today). "Forever" disables the purge. Messages
  newer than the period are never touched; the deleted count is logged
  to the backend console only.
- **Messaging & retention — Max file upload size** (2 / 5 / 10 / 25 /
  50 MB per file, default 25 MB): real. The photo upload limit reads
  the current setting and rejects larger photos with "Photos must be
  N MB or smaller."; the composer hint in chats shows the current
  limit. (Before Redesign 3 the limit was a hard-coded 2 MB.)
- **Audio & video calls — Enable video calls** (default ON): real.
  When OFF, creating a video call (1-to-1 or group) is refused
  plainly and the frontend hides/disables video call buttons (voice
  only).
- **Audio & video calls — Max participants per group call** (4 / 6 /
  10 / 15 / 25, default 25): real with an honest mesh cap. The
  effective cap is `min(setting, 6)` because group calls connect each
  person directly; the page says so plainly under the field, and the
  backend enforces the effective cap with the existing plain refusal
  message. Nobody is silently dropped.

"Save changes" persists the settings and shows "Saved."

### Family & Check-in (super user only)

A new admin sidebar item, **Family & Check-in**, for the super user
only. It supervises a linked child account — supervision is never
secret: a supervised child sees a plain line in their own Account &
Settings: "Supervised by \<supervisor name\>. Your supervisor can check
in on your chats."

- **Add family member:** search existing accounts by name/login (the
  super user sees all users; there is no email field and no phone
  field). The form shows the selected account, a "Family role"
  dropdown with only "Child (Supervised)", and "Add to family". Rules,
  enforced by the backend with plain messages: you cannot link
  yourself, a super user, or an admin; you cannot link someone already
  linked to any supervisor (one supervisor per child); you cannot link
  a disabled account. A "Create account first" link opens the existing
  Add-user form for a not-yet-existing child; linking is then done
  from the search. "Remove from family" unlinks the child and also
  clears that child's blocks and unpauses messaging.
- **Family members list:** the supervisor themself appears as "Parent
  · Super user" with a "You" pill. Each linked child shows an initials
  avatar, bold name, "Child (Supervised) · Online" / "Child
  (Supervised) · \<last seen\>", and a pill with "\<N\> alert" when the
  child has flagged conversations, else "All clear". The supervisor
  sees the child's real last activity regardless of the child's
  online-status preference. Selecting a child loads the Check-in
  panel.
- **Check-in panel (read-only):** labelled "Read-only check-in. You
  cannot send messages as \<child\>." The supervisor never sends,
  reacts, or calls as the child. The header shows "\<N\> active chats ·
  \<M\> conversation(s) flagged for parent attention", plus a "Pause
  messaging" pill (toggles to "Resume messaging"). While messaging is
  paused, the child cannot send messages or start calls ("Messaging is
  paused by your supervisor."); incoming messages and calls still
  arrive. The conversation list shows every conversation the child
  belongs to (groups + private), with avatar, name, last-message
  preview + real time, and a "Needs attention" pill when flagged.
  Selecting a conversation shows its latest 50 messages read-only
  (sender + time + body / "Photo message").
- **Flagging rules (real, no fake flags):** a conversation is flagged
  when (a) it is a private chat with someone who is not a family
  member of the child and shares no group conversation with the child
  — shown with an "Unknown contact" label and the real name/login,
  NEVER a phone number — or (b) it has an open moderation report.
- **Block contact:** on a flagged/unknown private conversation, a
  "Block contact" pill creates a family block: the blocked user and
  the child can no longer message each other (plain refusal both
  ways) and the private conversation is hidden from the child's chat
  list. Groups are unaffected. "Unblock" in the Family page (per
  blocked contact, listed under the child) removes the block. Blocked
  contacts are listed plainly to the supervisor; the child sees the
  conversation simply gone, with no message from the supervisor.


Private chat for family and class. A separate project, not for public users,
and not for income. Simple: chat, group chat, private chat, emojis, 1-to-1
voice + video calls, and real group voice + video calls.

## Design (Redesign 1 design system, unchanged; Redesign 2–3 screens from Melvin's supplied images)

The professional design from the images Melvin supplied: pale
sage-grey page (`#EEF1EC`), white panels, dark-green primary (`#0B4D2E`),
mint accents (`#DCE9DE`), clean sans-serif only. No warm paper, no
Fraunces, no gradients. The names, numbers, emails, and messages in
those images were samples only and are NOT in this app — every name,
message, count, and time comes from the real API, and avatars are
initials in solid colours computed from real names. Users have a
login/username only: the app never invents an "@restone.chat" email
address, and member rows show the real login as the subline.

Redesign 1 screens (sign-in, home, calls, screen share) are unchanged
apart from the additions below. Redesign 2 adds four screens:

- New group chat: back arrow + "New group chat" header, "Group name"
  input (placeholder "e.g., Weekend Hiking, Book Club"), "Select
  members" with an "N selected" count, member rows (initials avatar,
  bold name, real login subline, dark-green checkbox at the right,
  checked rows tinted), and Cancel + "Create group chat" footer. The
  same validation as before applies (group name required, at least
  one member), and the Private tab still works, with its rows in the
  same row style. A search box above the member list searches members
  to add: typing filters the visible list by name/login, and typing
  2 or more letters also queries the existing member search, so
  people with no shared chat can still be found and added. The search
  never bypasses the privacy rules — only the visible-members list
  plus the search endpoint results can appear. Selected members stay
  selected and visible even when the search text would filter them
  out, and clearing the search restores the full visible list.
- Account & Settings: back arrow + "Account & Settings" header, three
  white cards, and a pink Sign out button at the bottom right. The
  profile card shows the initials avatar, the real full name, the real
  login, and an "Edit profile" pill. Edit profile holds the name
  change and the change-password fields (password changing was not
  removed). The Notifications and Privacy cards hold four toggles
  whose real behaviour is described under "Settings preferences"
  below.
- Admin Console (super user and admin): open it from the visible
  "Admin console" button in the chat sidebar header, or from the
  "Admin console" item in the avatar menu. The sidebar holds the
  logo, Overview / Users / Groups / Reports (with a real open-reports
  count badge) / Family & Check-in (super user only) / Settings
  (super user only, now the System settings page), and "Open chat
  app" at the bottom, which returns to chats. The Overview shows four stat cards computed from
  the real database only — Active users (with how many joined in the
  last 7 days), Active groups (archived groups excluded, with how many were created today in
  Asia/Manila), Ongoing calls (with the video/audio split), and Open
  reports ("Needs review" only when there is at least one, otherwise
  "All clear") — plus the User accounts table. The Users view is the
  same table full-width, with a role selector for super users (see
  "Super user role" above). The Groups view is Group management (see
  above). There is NO Moderator role in this app: roles are Super user, Admin, and Member
  only, from the real role column. There is no group delete, because
  no such endpoint exists. The personal Account & Settings page is
  reached from the avatar menu and from the Family page — the admin
  sidebar Settings item now opens System settings instead. A member who somehow reaches the console sees only the
  plain message "Only an admin can open this." Admin endpoints return
  403 for non-admins. The admin "Open" action for a group works when
  the admin is a member of that group; an admin who is not a member
  sees a plain message saying so — membership is never added
  silently, and there is no admin read bypass for chats.
- Moderation reports (admin only): any conversation member can report
  a message from the message menu (the "⋯" button beside the reaction
  button). Reporting your own message is refused, a deleted message
  cannot be reported, and one open report per reporter + message is
  kept — a duplicate returns the existing report instead of creating
  a second. The dialog offers Spam links, Off-topic / spam,
  Impersonation, or Other, plus an optional note. The admin Reports
  view has Open / Resolved / All filter pills and one card per
  report: status pill, "<reason> in <conversation name>" title
  (private chats use the other member's name), "Reported by <name> ·
  Against <name> · <time ago>", the quoted message in a grey box
  ("Photo message" for photos, "This message was removed." when the
  message is gone), and Dismiss / Suspend user / Remove message
  buttons. Dismiss resolves the report as dismissed. Suspend user
  disables the reported account through the existing disable logic
  (never the admin themself, never the reporter) and resolves the
  report as suspended. Remove message hard-deletes the message
  (reactions and reads cascade; the photo file is left on disk, as
  today) and resolves the report as message_removed. After an action
  the card moves to Resolved with its resolution shown. No fake
  reports are seeded; an empty list says "No reports yet." The
  sidebar badge polls the real open-report count.

## Settings preferences — what each toggle really does

- Message alerts (device-local, stored in localStorage, default ON):
  enabling it requests desktop-notification permission. While the
  tab is not focused, a new message from someone else shows a real
  desktop notification with the sender name and a preview; clicking
  it focuses the app. If permission is denied or not granted, no
  notification shows and nothing else breaks.
- Incoming call ringtone (device-local, stored in localStorage,
  default ON): a real short chime made with Web Audio (no audio
  file) plays when a 1-to-1 or group call comes in.
- Read receipts (server-side, stored per user, default ON): turning
  it off does NOT stop your own unread counts from clearing — your
  reads are still recorded. It only stops senders seeing seen ticks
  from you: listMessages excludes readers who have read receipts off
  from `seenBy`. The setting is loaded from the server on sign-in,
  so it survives reloads and devices.
- Online status (server-side, stored per user, default ON): turning
  it off hides your presence and last-seen time from other members
  (they see Offline, with no last-seen time). Your own view is
  unchanged. The setting is loaded from the server on sign-in.

## Honest limits — read this before relying on the sign-in or calls

- The sign-in label says "Email or username", but the backend login
  identifier is the existing username/login only. The typed value is
  sent exactly as before; no email column was added and email sign-in
  does not work. Do not expect an email address to sign in unless it is
  also the account's login.
- There is NO password-reset backend. "Forgot password?" shows a plain
  inline notice saying password reset is not set up yet. No reset email
  is sent. An admin can reset a password, or a signed-in member can
  change their own password from Settings (inside Edit profile).
- There is NO email verification. The app collects no email addresses
  and sends no email (see "System settings" above: the toggle is
  disabled with a plain note, and the setting never blocks sign-ups).
- The photo upload limit is now the System settings value (default
  25 MB per file), shown in the composer hint; the backend rejects
  larger photos plainly.
- Group calls work with up to 6 people for now (the starter + 5). Mesh
  calls connect every person to every other person, so they degrade
  fast beyond that. If a group has more than 6 members, starting a
  group call is refused with a plain message, and nobody is silently
  left out. A larger class call needs a server-based (SFU) build later.
- Calls use a public STUN server only (`stun:stun.l.google.com:19302`).
  There is no TURN server, so calls may not connect on some mobile
  networks or strict networks. That is a known limit.
- Calls need a secure page to use the microphone or camera: localhost
  during local testing, or https when live. Over plain http on a local
  network, the browser will refuse microphone/camera permission and the
  call will not start.
- Real voice/video on real phones and computers was not verified in the
  Linux checks. Check calls on your own devices first, on https or
  localhost.

## What still works (unchanged apart from styling)

Group and private chats, text, emoji picker and reactions, photo
messages (limit from System settings, default 25 MB), seen ticks, All / Direct / Groups tabs and search
(Direct is the previous Private tab, relabelled only), members and
shared photos in the drawer, add members, create-your-own-account,
privacy separation (a new member sees no chats and no other members
until added to a conversation; regular members see only people they
share a conversation with; the admin sees everyone), admin
create/disable/remove accounts, name and password change in Settings,
sign-out, polling refresh, Asia/Manila times, 1-to-1 calls (ringing,
Accept/Decline, 60-second missed rule), group calls (late join from
the Join-call banner, Leave, End for all, 60-second missed rule, the
6-person cap), and the real call timer once connected. Where each
pre-existing function now lives: Members is still the Members view
from the avatar menu (and the admin Users view reuses the same
accounts); Photos and Calls are the same views from the avatar menu;
Settings is the restyled Account & Settings page from the avatar menu
(and from the admin sidebar); Add user / createMember is the same
form, opened from the admin Overview/Users "Add user" button and from
the Members view; Suspend / Restore are the existing disable/enable
endpoints, in both the Members view (Disable / Enable) and the admin
table (Suspend / Restore), and Remove is the existing remove endpoint
in both places.

One fix included in Redesign 1: in Batches 1–3 a wrong-password
error was stored but never shown, because the sign-in screen did not
force a view refresh after the login request finished (the same
zoneless pattern the chat screen already works around). The error now
displays, and the Sign in button is usable again after a failed attempt.
No backend change was needed for it.

## Photos and hosting caveat

Uploaded photos are stored on the API's disk, in `backend/uploads/`. On a
free host like Render Free, disk files can be wiped when the service
restarts or redeploys, so photos are not permanent there. The same caveat
applies to AcadSync uploads.

## Setup (Windows, Git Bash in VS Code)

This is an upgrade zip: unzip it OVER the photo-thumbnail-reply
`familychat` folder and replace the files. Never unzip the
photo-thumbnail-reply zip, the Cloudinary photos zip, the
overflow/video/photo zip, the delete/leave/long-press zip, the mobile
chat fix, Redesign 3 Fix 1, Redesign 3, Redesign 2, Redesign 1, Batch
3, Batch 2, or Batch 1 after it. Keep your existing
`backend/.env` — do not overwrite it. Use the same fresh `familychat`
database as Batches 1–3 and Redesigns 1–3. Never point it at an
existing database from another project. Never paste `.env`, a
password, or a secret into a chat message.

Run the commands inside the folder you unzipped, one folder at a time.

Backend: change into `backend`, install, then run the migrate step. On
a photo-thumbnail-reply database the migrate step prints "Already applied" for all
six migrations (001–006) — that is expected, there is no new
migration in this fix. On a fresh database it prints "Applied" for all
six migrations (001–006).
Only stop if a different migration error appears. If the migrate step
says "Already applied 006_add_reply_to.sql" on a first
photo-thumbnail-reply run, stop — that means the database is wrong or was already
used for the photo-thumbnail-reply fix. Then start the API (it runs at
`http://localhost:3001/api`). No new seed step: Redesign 3 accounts,
chats, messages, and calls carry over, the earliest admin account
becomes the super user, the system settings are seeded with the
defaults above, and the two Redesign 2 settings columns keep working
for every existing user.

Frontend: in a second terminal, change into `frontend`, install, and
start. Open `http://localhost:4200` in your browser. Sign in, or create
your own account from the sign-in screen.

## Tests

Backend tests run against a real PostgreSQL database (set `DATABASE_URL`
or `DB_*` first, then run the migrate step on that database), then run
the test command from the backend folder. 93 backend tests cover
sign-in, registration, members, conversations, messages, 1-to-1 calls,
group calls, moderation reports, settings preferences, the admin
overview/groups endpoints, and Redesign 3 (super user backfill/seed and
role rules, group archive/restore, system settings enforcement,
retention purge, family linking/pause/block/flagging/check-in). Frontend dev and production builds were
checked, and the new screens were checked in real headless
Chromium with fake media (95 checks): the Admin console button both
ways, admin/member 403s, group search/filters/archive/restore, system
settings save + sign-up/video enforcement, family link/search/check-in/
pause/block/unblock end to end, supervision disclosure, 1-to-1 + group
calls still connecting, and 0px horizontal overflow at 1440px and 390px
on all new screens. Screenshots were compared block by block against
all three supplied Redesign 3 images. Fix 1 was checked the same way in
real headless Chromium (79 checks): duplicate names refused
(exact/case/whitespace) with the plain message and archived-name reuse,
the desktop top bar in empty and selected states with bounding-box
asserts, photo rendering in the bubble, Photos view, and overlay plus
the failed-photo fallback, the Users/Groups ⋯ menus, the new-group
modal labels/divider, supervised Settings with no banner while Family
& Check-in still works, 1-to-1 + group calls, and 0px horizontal
overflow at 1440px and 390px. Screenshots were compared block by block
against Melvin's five screenshots for the affected areas.

## Mobile chat cleanup — 7 fixes from Melvin's phone screenshots (no new migration)

Frontend only, over Redesign 3 Fix 1. No backend change, no new migration:
run `npm run migrate` as usual; it must report 001–005 "Already applied".

1. The per-message ⋯ (Report message) button is hidden on phones
   (900px and narrower). Reporting still works from desktop.
2. The per-message reaction 😊 button beside each bubble is hidden on
   phones, where it crowded the bubbles. Reactions still work from
   desktop, and existing reaction pills on messages still show and can
   still be tapped.
3. The Send button is now just the paper-plane icon: a 40px round green
   button, no "Send" word, on phone and desktop.
4. The emoji 😊 button inside the chat box is hidden on phones — the
   phone keyboard already has emoji. It stays on desktop.
5. The chat box placeholder is now just "Message".
6. Attaching a photo shows only the photo with a small × button at its
   corner to remove it — no filename, no "Remove" word.
7. Popups now close when you tap outside them: the per-message reaction
   picker, the Report message popup, and the composer emoji picker
   (they previously only closed by pressing the same button again).
   Esc closes them too. The modals already closed on a backdrop tap
   and still do. Sending a message also closes the emoji picker.

Checked with a production `ng build` (passes; only the known 500 kB
budget warning, same as before) and by reading the built bundle: the
mobile hide rule, the icon-only Send, the "Message" placeholder, the
photo × button, and the outside-click code are all in the built files.

## Delete / leave group, long-press reactions, fixed composer — over the mobile chat fix (no new migration)

Frontend + backend, over the mobile chat cleanup. No new migration: run
`npm run migrate` as usual; it must report 001–005 "Already applied".

### Delete a group, leave a group
- Any member can leave a group from its info panel (the "i" button, where
  the members are listed): Group → Leave group. The group stays for the
  others. When the last member leaves, the group itself is deleted.
- Delete group is in the same info panel and in Group management (Admin
  console → Groups → ⋯ → Delete). Only the person who created the group,
  or an admin/superuser, can delete it; other members get Leave instead.
  Deleting removes the group, its messages, reactions and reports for
  everyone. Both actions ask for confirmation first.
- New endpoints: POST /api/conversations/:id/leave,
  DELETE /api/conversations/:id, DELETE /api/admin/groups/:id. Private
  chats can neither be left nor deleted.

### Long-press a message to react
- Press and hold any message bubble for half a second to open the
  reaction picker. This is the way to react on a phone now that the
  per-message 😊 button is hidden there. Scrolling (moving the finger)
  or lifting it sooner cancels the press, and a tap right after a
  long-press does not enlarge a photo by mistake.

### Composer stays at the bottom
- The chat column was missing `min-height: 0` (the sidebar already had
  it), so a long conversation stretched the whole column and pushed the
  chat box below the screen. The column and the messages list now both
  have it, so the messages scroll inside the screen and the chat box
  stays fixed at the bottom, on phone and desktop.

Checked with a production `ng build` (passes; only the known 500 kB
budget warning) and the full backend suite: 99 tests pass, including
6 new ones for leaving (stays for others, last one out deletes the
group, non-member and private-chat guards) and deleting (creator can,
other member cannot with 403, admin can including from the admin
route, missing group 404, private chat refused).

## Fix 3 — long link no longer stretches the chat list, video fills the phone, photos retry (2026-12-07)

Apply over the delete/leave/long-press folder. Frontend only, no new
migration, no backend change. Do not unzip the delete/leave/long-press
zip, the mobile chat fix, or anything older after this one.

### A long link no longer stretches the chat list
- A message that is one long link (no spaces) made its chat row grow
  wider than the phone: the link ran off the right edge, the time and
  read ticks were pushed out of sight, and the whole list stretched.
  The row itself looked fine, but the sidebar (a grid item) sized
  itself to the link because it had no `min-width: 0`.
- The sidebar, the chat list and the chat row now all have
  `min-width: 0`, the row also has `overflow: hidden`, and the app
  itself can no longer scroll sideways. The link preview is clipped
  with "…" again and the time shows.

### Video call fills the phone screen
- A 1-to-1 video call used a 16:9 box centred in the middle of the
  screen, so on a tall phone most of the screen was empty above and
  below the video. On phones (up to 900px wide) the video now fills
  the whole area between the header and the call controls, and the
  picture fills it without being stretched (object-fit: cover).
  Group calls fill the same way, with the tiles sharing the height.

### Photos retry instead of failing for good
- If a photo failed to load once — for example while the free server
  was still waking up — it was marked failed forever for that visit
  and only ever showed "Photo could not be loaded."
- A failed photo is now retried automatically after 3, 8 and 15
  seconds, and only then marked failed. A failed photo says "Photo
  could not be loaded. Tap to retry." and tapping it tries again at
  once. This covers the waking-up case; it cannot bring back a photo
  whose file is truly gone (for example wiped from the server's disk
  by a redeploy — see the note below).

### Note: where photos live
- Photos are files on the API server's disk (`backend/uploads`); the
  database only stores the short file path. A redeploy or restart of
  the free Render server can wipe those files, so old photos may
  disappear from the chat even though the messages stay. If photos
  start disappearing, the durable fix is moving them to proper file
  storage (a separate job, not this zip).

Checked at phone width (390px) in headless Chromium against the real
local stack: the long-link row fits the screen with the time visible
and the preview clipped, the video tile fills the full width and most
of the height during a real 1-to-1 video call between two phones, and
a photo loads, then shows tap-to-retry when its file is removed and
fetches again when tapped. 22 checks, 0 failed. Production `ng build`
passes (only the known 500 kB budget warning).

## Fix 4 — photos move to permanent storage (Cloudinary) (2026-12-07)

Apply over the overflow/video/photo folder. Backend + frontend, no new
migration. Do not unzip the overflow/video/photo zip or anything older
after this one. No migration to run.

### Why
- Photos used to be files on the API server's disk, and the free
  Render server wipes its disk on every redeploy or restart, so old
  photos disappeared while their messages stayed. From this fix on,
  new photos are stored on Cloudinary's free plan and loaded from
  its CDN, so redeploys cannot wipe them. Photos sent before this
  fix whose files were already wiped are gone for good — this
  cannot bring them back.
- Cloudinary Free gives 25 credits a month, shared across storage,
  viewing and uploads: 1 credit = 1 GB stored, or 1 GB viewed, or
  1,000 uploads. So it is not a flat 25 GB of storage — for example
  5 GB of photos stored (5 credits) plus 10 GB viewed in a month
  (10 credits) plus 1,000 photos uploaded (1 credit) is 16 of the
  25. At 2–5 MB per phone photo, a few thousand photos fit easily.
  One limit to know: a single image over 10 MB is refused on the
  free plan, so a very large photo will fail to send even though
  the app itself allows up to 25 MB. Going over the credits does
  not charge anything (no card is on file); Cloudinary warns and
  asks to upgrade.

### Set up Cloudinary first (5 minutes, free, no card)
1. Go to https://cloudinary.com and create a free account, then open
   the Dashboard and copy the **Cloud name**.
2. Dashboard → Settings (gear, bottom left) → Upload → Upload
   presets → Add upload preset. Set **Signing mode: Unsigned** and
   save. Copy the **Preset name** (something like `abc123def`).
   No API key or API secret is needed anywhere: the upload uses
   the unsigned preset, so there are no secrets to handle.
3. In `backend/.env` (your own file, never shared) add:
   CLOUDINARY_CLOUD_NAME=<your Cloud name>
   CLOUDINARY_UPLOAD_PRESET=<your preset name>
4. On Render, open the API service → Environment and add the same
   two variables, then redeploy. Until both are set, photos keep
   using the server's disk exactly as before (the fallback), so
   nothing breaks if you apply the zip before setting them.
5. Send a test photo in any chat. It should load, and it should
   still load after the next redeploy.

### What changed
- `savePhoto` uploads the photo to Cloudinary when both values are
  set and stores the Cloudinary URL in the message; otherwise it
  writes to disk as before. A failed upload returns 502 and the
  message is not saved without its photo. Old photos with local
  `/api/uploads/...` paths keep working through the existing
  authenticated photo loading.
- The chat loads full `https://` photo URLs straight from the CDN
  instead of fetching them as authenticated blobs, and a failed
  CDN image shows the same "Tap to retry." as before.

### Notes
- A photo's Cloudinary URL is a long random address, so it cannot
  be guessed, but anyone who has the address can open the picture
  — there is no per-member check on the CDN link itself, only on
  who can see the chat that holds it.
- Deleting a photo message also deletes the stored photo (see "Fix 5"
  below): a local-disk photo is removed from the disk, and a
  Cloudinary photo is destroyed when the two extra values from Fix 5
  are set. The retention purge still removes only the message row and
  leaves the stored photo in place — that is still open, not part of
  Fix 5.
- `CLOUDINARY_API_BASE` is only for tests; leave it unset.

Checked with the full backend suite: 101 tests pass, including 2 new
ones (upload goes to Cloudinary and stores its URL; a refused upload
saves no message). Checked in headless Chromium at phone width
(390px) against the real local stack with a stand-in Cloudinary
server: without the two values a photo saves to disk and renders as
before; with them a photo uploads with the preset name, nothing is
written to disk, and the photo renders straight from the CDN.
14 checks, 0 failed. Production `ng build` passes (only the known
500 kB budget warning).

## Fix 5 — deleting a photo message also deletes the stored photo (2026-12-08)

Apply over the photo-thumbnail-reply folder. Backend only in effect
(no frontend behaviour change), no new migration. Do not unzip the
photo-thumbnail-reply zip or anything older after this one. No
migration to run.

### Why
Deleting a message removed it from every chat, but the stored photo
stayed behind: a local-disk photo kept sitting in `backend/uploads/`,
and a Cloudinary photo kept counting against the 25 free credits.
From this fix on, deleting a photo message deletes the stored photo
itself, on both paths. This covers your own delete, an admin or
superuser deleting any message, and the "Remove message" action on a
moderation report.

### Why this needs a secret (read this)
Uploads use an unsigned Cloudinary preset, which deliberately has no
API key or secret anywhere — that is why anyone can send a photo
without the app holding a secret. Deleting from Cloudinary is
different: only Cloudinary's Admin API can destroy an image, and it
needs an API key + API secret, signed server-side. So this fix adds
two new OPTIONAL server-only values. They live only in
`backend/.env` and in Render's Environment for the API service —
never in the frontend, never in chat, never in the repo. Uploads
stay exactly as they are (unsigned preset, no secret needed to send
photos).

### Set up the two new values (2 minutes, free, no card)
1. Open the Cloudinary Dashboard (https://cloudinary.com/console)
   and look at the **API Keys** section (Dashboard → Settings →
   API Keys also works). Copy the **API Key**.
2. In the same place, copy the **API Secret**. It is shown once —
   copy it straight into your own `.env` file and into Render, and
   never paste it into a chat message.
3. In `backend/.env` add:
   CLOUDINARY_API_KEY=<your API Key>
   CLOUDINARY_API_SECRET=<your API Secret>
4. On Render, open the API service → Environment and add the same
   two variables, then redeploy. Until both are set, behaviour is
   exactly as before: the message is deleted and the Cloudinary
   file is left in place, and the server logs that Cloudinary
   delete is not configured. Nothing breaks if you apply the zip
   before setting them. Local-disk photos are always removed from
   the disk, with or without these two values.

### What changed
- New shared helper `backend/src/utils/photoDelete.js`, used by
  every path that hard-deletes a message: the user/admin
  `DELETE /api/messages/:id` and the report "Remove message"
  action. The helper runs only after the message row has actually
  been deleted — a photo is never deleted for a message that was
  not deleted.
- For a Cloudinary URL (`res.cloudinary.com/.../image/upload/...`),
  the helper takes the `public_id` from the URL — the path after
  `/image/upload/`, skipping the version segment (`v1234567890`)
  and any transformation/folder segments, minus the file
  extension — and calls Cloudinary's destroy for that `public_id`.
  The call is signed server-side with SHA-1 over
  `public_id` + timestamp + the API secret (no new npm package;
  the same fetch-based style as the existing upload).
- For a local `/api/uploads/<name>` URL, the helper removes the
  file from the uploads directory (best-effort; a file that is
  already gone is ignored). Text messages have no photo, so they
  skip all of this.
- The message is always deleted even if removing the photo fails:
  a Cloudinary/network failure is only logged on the server and
  never blocks or fails the delete, and no 502/500 is ever thrown
  for a failed photo destroy.

### Still open (not part of this fix)
The retention purge (automatic deletion of old messages) still
removes only the message rows and leaves stored photos in place.
That is the next job if the stored photos from purged messages
need cleaning up too.

Checked with the full backend suite: 120 tests pass, 0 fail
(including 7 new ones: destroy is called with the right public_id,
a failed destroy still deletes the message, a delete with the two
secrets unset still deletes the message, a local-disk photo file is
removed, the report "Remove message" path also destroys the photo,
a text delete touches no photo code, and public_id extraction for
plain, folder, and transformed URLs). Checked in headless Chromium
at phone width (390px) against the real local stack with a
stand-in Cloudinary server: 21 checks, 0 failed — a Cloudinary
photo sent and deleted by long-press is gone from the chat and the
stand-in received the destroy for its public_id (with the API key
and signature); a local-disk photo deleted the same way is gone
from the chat and its file is gone from disk, with no extra
destroy; a text message deleted the same way calls nothing
photo-related; thumbnail, lightbox, swipe-to-reply, and 0px
horizontal overflow at 390px still work. Production `ng build`
passes (only the known 500 kB budget warning).

## Lag fix — typing no longer lags in long chats (2026-12-08, frontend only, no migration)

The chatbox lagged badly on phones, with keyboard presses delayed,
worst in long conversations. Three causes, all in the frontend:

- The message list had no `trackBy`, and the 3-second poll replaced
  the whole messages array with fresh objects, so Angular destroyed
  and recreated every message bubble (photos included) on every poll,
  even when nothing had changed. Same for the chat list and other
  lists.
- The composer used `[(ngModel)]`, so every keypress ran change
  detection over the entire page, re-evaluating a dozen template
  function calls (day label, grouping, avatar colours, seen ticks…)
  for every bubble.
- Every poll (messages 3s, chat list 5s, incoming calls 3s) forced a
  full re-render unconditionally, and "mark seen" fired on every
  messages poll.

What changed (only `frontend/src/app/pages/chat.component.ts` and
`chat.component.html`; no backend change, no migration, no design or
behaviour change):

- `trackBy` by stable id on every repeated list (messages, chats,
  members, photos, call history, admin and Family lists, reactions),
  so existing DOM nodes are reused.
- Polls compare a cheap signature of what is already on screen
  (message ids + seen-by + reactions + quote availability; chat ids +
  unread + last message + member presence; and so on). Identical
  data changes nothing: no array replacement, no re-render. When
  something did change, unchanged message objects are reused.
  "Mark seen" now fires only when there is something new to mark;
  the seen state on the server is exactly the same.
- Bubble display values (time label, day divider, grouping, avatar
  initials/colours, emoji-only, seen ticks, Delete permission) are
  precomputed when messages load, instead of template function calls
  on every cycle. The rendered result is pixel-identical.
- The composer no longer uses `[(ngModel)]`: typing only stores the
  text and toggles the Send button directly, with no page re-render.
  Enter-to-send, Shift+Enter, reply bar, photo preview, emoji insert
  and clearing after send behave exactly as before. The chat-list
  search does the same and reloads after a 200ms pause in typing
  instead of one request per keypress; same results.

Measured in headless Chromium against the real backend with a
200-message group chat (20 photos), phone width, CPU throttled 4x to
approximate a mid-range phone: before, 0 of 200 bubble nodes
survived 7 seconds of polls and keydown-to-paint was a median of
about 1.5 seconds per key; after, 200 of 200 nodes survive, typing
does not recreate any bubble, keydown-to-paint median is about
30ms, and there are no long tasks while typing. Incoming messages,
seen ticks (✓ → ✓✓), reactions from other people, swipe-to-reply,
long-press reactions + Delete, tap-avatar sender card, tap-✓✓
seen-by, photo lightbox and search filtering were all re-checked.
Screenshots at 390px and 1280px are pixel-identical before and
after. Development and production builds pass; the production
bundle still carries the Render API address.

Honest limit: a very long conversation still renders every bubble
the API returns (the API returns at most 200 messages). Virtual
scrolling would be a possible later step; it is not in this fix.

## Latest-messages fix — chats past 200 messages show the newest (2026-12-08, backend query only, no migration)

The messages query returned the OLDEST 200 messages of a chat
(`ORDER BY created_at ASC LIMIT 200`), so once a conversation passed
200 messages, newer bubbles never appeared in the chat itself — they
only showed in the chat-list preview. It now returns the LATEST 200,
presented oldest-first as before, with the message id breaking
same-timestamp ties. The API response shape is unchanged and the
frontend needed no change. The same loader feeds Family & Check-in
(its latest-50 view is now truly the latest 50) and the send/reaction
responses (a just-sent message in a long chat is now always found).
Other lists were audited: call history, group-call history, photos,
reports, chat list and admin groups already take the latest; member
search is alphabetical; call-signal polling is cursor-based.

Honest limit: messages older than the latest 200 are not reachable
in the chat view until a "load older messages" feature exists. They
remain in the database untouched. Backend suite 121/121 (new test:
250 messages return exactly the latest 200 ascending, and a brand-new
message is included). Verified in headless Chromium at 390px with a
250-message chat: newest message visible at the bottom, a new message
appears within one poll, and the lag fix still holds (200/200 bubble
nodes survive poll cycles).
