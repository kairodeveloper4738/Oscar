# Oscar

Oscar is a Discord bot for moderation, server management and protection. Every server has its own settings.

## Features

- Moderation: ban, kick, timeout, warnings, purge, slowmode and moderation records
- Server tools: roles, nicknames, AFK, server information, channels and member tools
- Community systems: welcome and goodbye messages, tickets, giveaways, reminders and voice channels
- Protection: anti-spam, anti-link, anti-invite, anti-scam, anti-raid and anti-nuke
- Honeypot channels (with their own log channel and a settings panel), event logs and member verification
- Per-server settings and persistent data

## Requirements

- Node.js 20
- A Discord application and bot token
- A persistent volume in production if you need settings and records to survive redeploys

## Setup

1. Copy `.env.example` to `.env`.
2. Add `DISCORD_TOKEN` and `CLIENT_ID`.
3. Run `npm install`.
4. In the Discord Developer Portal, enable **Server Members Intent** and **Message Content Intent**. Oscar does not request the privileged Presence intent; the online counter uses Discord's approximate presence-count endpoint.
5. Run `npm run deploy` to register Oscar's global slash commands.
6. Run `npm start`.

Global slash-command updates can take time to appear in Discord. Invite the application with the `bot` and `applications.commands` OAuth2 scopes. Grant only the permissions needed by the features you enable; Administrator is not required for every setup.

## Themes, polls and notes

| Command | What it does |
| --- | --- |
| `/theme preset`, `/theme custom`, `/theme reset`, `/theme view` | Set the accent colour of Oscar's embeds for the server. Presets: gold, ocean, emerald, crimson, violet, rose, sunset, slate |
| `/poll create` | Poll with two to five options and an optional time limit. Members vote with buttons and can change or withdraw their vote |
| `/poll end` | Close a poll early (creator or Manage Messages) |
| `/roleinfo` | Colour, position, creation date and key permissions of a role |
| `/note add`, `/note list`, `/note remove` | Private staff notes about a member |

Two new protections sit with the other auto-mod rules: emoji spam (on by default, `/safety limit rule:Emojis`) and excessive capitals (off by default, turn it on with `/safety toggle`, tune it with `/safety set capsPercent` and `capsMinLetters`).

## Levels, birthdays, tags and role menus

All of these work with no setup.

| Feature | Commands |
| --- | --- |
| Levels | `/rank`, `/levels settings` (XP range, cooldown, announcement channel and message), `/levels reward-add` and `reward-remove`, `/levels ignore`, `/levels leaderboard`, `/levels reset` |
| Birthdays | `/birthday set`, `remove`, `view`, `upcoming`, and `/birthday setup` for the channel, role, message and time zone. Only day and month are stored |
| Tags | `/tag create`, `use`, `edit`, `delete`, `info`, `list` |
| Role menus | `/rolemenu create` posts up to ten role buttons (toggle or single choice), `/rolemenu delete`, `/rolemenu list`. Roles with staff permissions are refused |

Moderation additions: `/warnaction set warnings:3 action:timeout minutes:60` runs a timeout, kick or ban when a member reaches that many active warnings. `/badwords add` keeps a per-server word list; messages containing a listed word are removed as soon as the list has entries. Staff with Manage Messages are never filtered.

## Everything is on by default

There are no modules to switch on. Every command works as soon as Oscar is in the server, and a feature only needs a command when it has a real choice to make (which channel, which role, which limit).

Server protection works from the first minute: invite links and scam patterns are removed, and flood, mention, duplicate, emoji and media spam are limited. Staff with Manage Server are never touched. Blocking every link and anti-nuke are policy choices, so they start off.

| Command | What it does |
| --- | --- |
| `/safety preset` | Off, light (invites and scams), standard, or strict |
| `/safety toggle` | Switch a single rule on or off |
| `/safety master enabled:false` | Pause all auto-mod while keeping every setting |
| `/safety enforcechannels` | Run auto-mod only in the channels you pick |
| `/safety exemptchannel` / `exemptrole` | Skip specific channels or roles |

Moderation commands such as `/ban` and `/warn` are always available. XP, AFK, birthdays, giveaways and the word filter need no setup.

## Community tools

| Command | What it does |
| --- | --- |
| `/autorole add role [for]` | Give roles to new members, or to new bots with `for:Bots`. Up to five of each. `list`, `remove`, `clear` |
| `/leavers recent / user / stats` | Staff: who left, and whether they left, were kicked or were banned, by whom and why |
| `/invites view / leaderboard / history / who / code` | Who invited whom, with joins, leaves and rejoins. `reward-add invites:10 role:@Role` gives a role at a number of invites still in the server |
| `/event create title when` | Event post with Going, Maybe and Not going buttons and an automatic reminder. `when` is `YYYY-MM-DD HH:mm` (set `utc_offset` such as `+05:45`) or a time from now such as `2h`. `list`, `attendees`, `cancel` |
| `/suggest post` / `channel` / `approve` / `deny` | Suggestions with For and Against buttons |
| `/application create` / `panel` / `status` / `history` | Forms of up to five questions. A panel button opens the form, answers go to a review channel with Approve and Reject buttons, the applicant is notified, and an approval role can be given automatically. `reviewer-add` lets a role review |
| `/counters create type` | A locked voice channel that shows a live number (members, humans, bots, online, boosts, channels, roles, voice, members with a role). Refreshes every 10 minutes, the fastest Discord allows |
| `/sticky set message` | A message that stays at the bottom of a channel |
| `/prefix set` | The prefix for text commands. `!` and `?` both work by default; choose one, `both`, or your own |
| `/autoresponse add trigger response` | Automatic replies. Match as contains, exact message, starts with or whole word, with a cooldown per channel. `{user}` `{username}` `{server}` `{channel}` work in the reply |
| `/rep give user` | One reputation point every 12 hours, never to yourself or a bot. `view` and `leaderboard` |
| `/embed create` / `edit` | Write an embed in a form: title, description, colour, image and thumbnail. `edit` changes an embed Oscar sent |
| `/ban user duration:7d` | Temporary ban. Oscar lifts it on time, even after a restart |
| `/levels multiplier-set` | Double XP for the whole server, a role or a channel (0.1x to 10x). Combined as server x best role x channel |
| `/levels ignore-role` | Stop a role from earning XP |
| `/levels settings voice_xp:true voice_rate:5` | XP for time in voice. Needs two or more people in the channel; deafened members, bots and the AFK channel earn nothing |
| `/serverconfig ticketcategory type [category] [code] [reset]` | Choose which Discord category a ticket type opens in, and the short code in its channel names. `type` can also be `Default` for every type without its own. Run it with only `type` to see the current setting |
| `/serverconfig ticketinactivity hours` | Warn a quiet ticket after this many hours (default 72, 0 turns it off) and close it a day later if nobody replies |

Ticket channels are named after the member and two counters: `cyberflang-125gs25` is `cyberflang`'s ticket, the 125th in the server counting every type, and the 25th General Support ticket (`gs`). The default codes are the initials of the type: `gs` General Support, `br` Bug Report, `pr` Player Report, `ap` Appeal (all four appeal forms count together), `mcc` Media & Content Creator, `sp` Store & Purchases and `oi` Other Inquiries. Change one with `/serverconfig ticketcategory`. Both counters are kept per server and never reuse a number, even when a ticket is deleted. A server that already has tickets carries on from the number it has. Discord shows channel names in lowercase.

Every ticket has one ID that ends with the server's number, like `cyberflang-3gs2S1` (`cyberflang`'s 3rd ticket in the server, the 2nd General Support ticket, server 1). The channel, the closing DM, the transcript and the ticket log all use it. A server is numbered when it first posts a ticket panel: the first is `S1`, the next `S2`, and so on. A number is never reused. Tickets made before server numbers existed keep their old `OSCAR-0003` style ID.

A ticket opens in the category set for its type, then the server's default, then `TICKET_CATEGORY_ID`. A category that was deleted or already holds 50 channels is skipped.

When a ticket closes, its owner is asked to rate the support from 1 to 5. The rating is saved on the ticket and posted to the ticket log.

## Setup, guide and your own space

Run `/setup` in a new server. Oscar reads the member count, asks what kind of server it is (community, gaming, study, support or friends) and suggests what to turn on. It switches on what it can by itself and gives you the one command to run for the rest. `/setup checkup` lists every feature as on or not set up yet, and names any permission Oscar is missing. You can run both again at any time.

`/guide` explains each feature in a few lines. Members only see the pages that are for them.

`/me` is each member's own space:

- **Quiet hours.** A member picks a time of day and a time zone (a name like `Europe/London`, which follows daylight saving, or an offset like `+05:45`). When someone mentions them in that time, Oscar adds a small note saying when they are back. A member who is also AFK gets one combined note.
- **Time capsules.** A member writes a message now and Oscar posts it in a channel between one day and two years later. Each member can have three waiting. The text is deleted once it is posted, and a capsule can never ping anyone.
- **Notifications.** Whether Oscar may send DMs: never, important only (the default) or everything.
- **My data.** What Oscar stores about the member, a download button, and a button that deletes it all.

`/temprole give` gives a role for a set time (`30m`, `12h`, `7d`, `2w` or a mix). The end time is saved, so the role still comes off after a restart. A role the member already had for good is never removed. Also `/temprole extend`, `/temprole remove` and `/temprole list`.

## Member feedback

Run `/feedback setup` and press Quick setup. Oscar creates a private inbox channel that only staff roles can read, and feedback is on.

- **Welcome DM.** A new member gets a short thank-you with a "Share feedback" button. It is sent once a week at most, and never to a member who chose "never" in `/me`.
- **Sending feedback.** A member picks a rating from 1 to 5 and a topic, can add a comment, and chooses to send it with their name or anonymously. Anonymous means staff never see who sent it. They can still reply, because the reply goes through Oscar. A member can also start from `/me`.
- **Check-ins.** A quick rating about 7 days after joining, again after 30, then every 90 days. Only for active members who chose "everything" in `/me` under Notifications, never more than once in 30 days, never in a server under 30 members. Every check-in has a "Do not ask me again" button.
- **Exit survey.** One DM to a member who left on their own, with a rating, a reason and "What would bring you back?". It is anonymous, it is tried once and never retried, and kicked or banned members are not asked. Discord often refuses DMs to someone who just left, so the summary shows how many could not be delivered.
- **Inbox.** Each response is an embed with buttons: New, Planned, Done, Will not do, and Reply. A reply goes to the member by DM.
- **Summary.** `/feedback summary` shows the average rating, top topics, why people left and exit survey delivery for the last 7 to 90 days.
- **Privacy.** Members can download or delete everything they sent in `/me` under My data. Answers are kept for 180 days by default, and staff can change that from 30 to 730.

## Temporary channels

Run `/hello` and press **Temporary Channels setup**, then press **Quick setup**. Oscar creates a *Temporary Channels* category and a read-only `#create-a-channel` with the panel already posted. Choose **Customize** instead to pick the category, limits and roles yourself. Members create their own text channel, forum or announcement channel from a panel, and the channel removes itself when it is no longer used. Forums and announcement channels need Community enabled on the server; Oscar only offers what the server can use.

| Setting | Default |
| --- | --- |
| Category for new channels | none |
| Channel types members can create | text, forum, announcement |
| Channels per member | 1 (up to 5) |
| Removed after no activity | 24 hours (0 = never). A text or announcement channel gets a warning an hour before |
| Maximum lifetime | none |
| Visibility | private; public channels are read-only for others |
| Moderator role | none. Can see every temporary channel |
| Log channel | none |

Every new channel opens with a control panel: a menu to add several members at once, plus Members (remove people or hand the channel over), Rename, Topic, Visibility and Delete. In a forum the panel is a pinned post. The same actions are available as `/tempchannel` inside the channel: `rename`, `topic`, `visibility`, `add`, `remove`, `transfer`, `info`, `delete`. In a forum, run it inside any post. Staff use `/tempchannel list` and `/tempchannel setup`. Oscar needs Manage Channels and Manage Roles.

Owners can change their channel and its members. They are not given any permission outside their own channel. Names and topics pass through the server's word filter.

## Text commands

Both `!` and `?` work out of the box, and `!` is the one shown in `!help`. `/prefix set prefix:?` keeps only `?`, `/prefix set prefix:both` goes back to both, and you can also pick your own (up to three characters). Text commands are a shortcut. Most of them also exist as slash commands. The lookups `!botinfo`, `!invite`, `!inrole` and `!firstmessage` are text commands only, to keep Oscar inside Discord's limit of 100 slash commands.

| Command | What it does |
| --- | --- |
| `!help` | The text commands you can use |
| `!ping`, `!uptime`, `!botinfo`, `!invite` | Bot status, statistics and the invite link (set `BOT_INVITE_URL` and `SUPPORT_SERVER_URL` to customise it) |
| `!avatar`, `!banner`, `!userinfo`, `!rank`, `!invites` `[@user]` | Lookups for a member |
| `!serverinfo`, `!membercount`, `!inrole <role>`, `!firstmessage` | The server, who has a role, and a jump link to the first message in the channel |
| `!steal <emoji> [name]` | Copy an emoji or sticker into this server. Also works as a reply to a message. Needs Manage Expressions |
| `!enlarge <emoji>`, `!emojis` | A big emoji image, and the server's emoji list |
| `!snipe [n]` (`!s`), `!editsnipe [n]` (`!es`), `!reactionsnipe [n]` (`!rs`) | Deleted messages, edits and removed reactions in this channel. Staff only |
| `!purge <1-100> [@user]` | Delete recent messages. Needs Manage Messages |
| `!kick`, `!ban`, `!timeout`, `!untimeout` | Moderation with the same role checks and case log as the slash commands. `!ban @user 7d reason` is a temporary ban |
| `!slowmode <10s\|5m\|off>` | Channel slowmode. Needs Manage Channels |

Servers that never changed their prefix can still type `.snipe`, `.editsnipe` and `.reactionsnipe`.

Edit and reaction history is kept in memory only, for ten minutes and ten entries per channel, and is gone after a restart. Deleted messages follow the existing `/snipe` rules: staff only, kept for the current day.

## Emojis and stickers

| Command | What it does |
| --- | --- |
| `/steal emoji source` | Copy emojis from another server. `source` can be the pasted emoji (several are fine), a Discord emoji link, or the link or ID of a message to take every emoji and reaction from. `name` renames a single emoji |
| `/steal sticker message` | Copy the sticker on a message into this server |
| `/emoji add name image` | Add an emoji from an uploaded image (PNG, JPG, GIF or WebP, up to 256 KB) |
| `/emoji rename` / `remove` / `list` / `enlarge` | Manage the server's emojis and see how many slots are left |

Only images on Discord's own CDN are ever downloaded, so the bot cannot be pointed at other addresses. To read a message from another server the bot has to be in that server and you must be able to see the channel; pasting the emoji itself always works. Up to 15 emojis are copied per command. Animated Lottie stickers and Discord's built-in stickers cannot be copied. Both you and the bot need the Manage Expressions / Create Expressions permission.

## Safety channel rules

`/safety channelallow` lets normal members use links, GIFs, stickers, attachments or invites in chosen channels. Pick the type and on/off, then select up to 25 channels in the menu that appears. The same rule is applied to all of them. `/safety exemptchannel` works the same way for channels that auto-mod should skip.

### Honeypot appeals

Most people caught by a honeypot are real members whose account was hacked. In `/safety honeypot settings`, choose a channel under appeals. From then on the warning DM carries a button, "My account was compromised", for 7 days. The member answers two questions and staff get the appeal with the account age, what set it off and the member's answers. Staff press **Approve** (which removes the timeout or lifts the ban, ends a timed ban and sends the invite link if there is one), **Deny** (with an optional reason) or **Ask a question**, and the member's answer comes back as a reply on the appeal. Approving a ban needs Ban Members, a kick needs Kick Members and a timeout needs Moderate Members. Clear the channel to turn appeals off.

## Welcome and goodbye

Welcome and goodbye are separate features with the same simple commands. They work as soon as a channel is set. No module needs to be enabled first.

| Command | What it does |
| --- | --- |
| `/welcome channel` | Choose the channel and switch welcome messages on |
| `/welcome message` | Change the text (`{user}` `{username}` `{server}`) |
| `/welcome reset` | Go back to the default text |
| `/welcome preview` | See the plain message, visible only to you |
| `/welcome preview-tracker` | Test the message with the invite tracker line, with you as the inviter. Posted in the channel, so everyone can see it |
| `/welcome enable` / `disable` | Pause or resume without losing settings |
| `/welcome status` | View the current settings |

`/goodbye` has the same subcommands. Its placeholders are `{user}` `{username}` `{server}` `{duration}` (time in the server) `{reason}` and `{moderator}`. `/goodbye preview type:Kicked` (or `Banned`) shows how a removal will look, only to you. `/test goodbye type:Kicked` posts it in the goodbye channel for everyone. Nothing is recorded by either.

Both messages are one wide card: the heading and a few sentences beside the member's avatar, then the details in short groups with a divider between them. There are no buttons, no ping above it, no footer and no member counter. There are no emoji on the cards. The card is as wide as its longest line, so the opening text is written to be long.

**Welcome card:** member and ID, account created (date and age), joined time, a "New account" line for accounts under 7 days old, "Returning member" with how many times they left before and how, and who invited them with the invite code and how many times it has been used. Bots show who added them.

**Goodbye card:** member, nickname, account created, joined, left, time in the server, and how they left:

- **Left on their own**, **Kicked**, **Banned**, **Temporarily banned** or **Softbanned**.
- For kicks and bans: the moderator, the case number and the reason. Kicks and bans made with Oscar's own commands show the staff member who ran the command, not Oscar. Automatic actions (honeypot, anti-raid) say "Oscar protection (automatic)".
- Who invited them, the invite code, and how many people that inviter has brought in and still has.
- Their roles (up to ten, highest first), highest role, level and message count, and warnings and cases on record.
- "Returning member" when they have left before.

Kicks and bans can only be told apart from a normal leave through the audit log, so Oscar needs **View Audit Log**. Without it the card says "Left or was removed" instead of guessing. Oscar checks for a kick or a ban for about two seconds after someone leaves, so the goodbye can arrive a moment after the member disappears.

For a member's warnings and cases use `/modlogs`, and for their invites use `/invites view` and `/invites who`.

Oscar writes down every join and every leave, even when the welcome or goodbye message is switched off, so the history is there when you turn it on.

### /leavers

Staff command (Moderate Members). It reads the departures Oscar has recorded, so it covers people who left after this feature went live.

| Command | What it does |
| --- | --- |
| `/leavers recent [type] [page]` | The latest departures, filtered to left, kicked or banned |
| `/leavers user user:@someone` | Every time one person has left, and how |
| `/leavers stats [days]` | Totals, average time in the server, and the invites that lost the most members |

### Invite tracker

The invite line is worked out by comparing each invite's use count before and after someone joins. For it to work, Oscar needs the **Manage Server** permission (to read invites). If Oscar cannot tell who invited a member (no permission, or two invites used at the same moment), the line is left out instead of guessing. Members who joined through a server's custom invite link get a short line saying so.

The count is how many members Oscar has credited to that person, or the use counts Discord reports for their live invites if that number is higher, so invites made before Oscar started tracking still count.

**Bots:** when a bot joins, it is welcomed too, and the text ends with `This bot was added by @user.` This reads the audit log, so Oscar needs the **View Audit Log** permission. Without it, the bot just gets the plain welcome.

**Previews:** `/welcome preview` never shows a tracker line and only you can see it. `/welcome preview-tracker` posts the message in the channel for everyone to see, with the tracker line and you as the inviter. It doesn't ping anyone.

The server name is the real Discord server name by default. To override it, use `/safety servername servername:Your Server Name`.

## Public installation

To make the application installable by other Discord servers:

1. In **Developer Portal > Bot**, enable **Public Bot**.
2. Configure the application description, icon, tags, support server and policy links.
3. In **Installation**, enable the server-install context and the `bot` and `applications.commands` scopes.
4. Set the default permissions appropriate to the features you offer.
5. Review Discord's verification requirements as the application grows.

The Developer Portal controls public installation; source code alone cannot switch this setting on.

## Privacy and verification

Button and captcha verification can run without collecting IP addresses. Web verification can process IP-related information for alt detection and network checks. If you enable it, explain that collection in a public privacy policy, limit access to records, and set an appropriate retention policy before inviting users.

## Audit

`npm run audit` reads the project and prints what looks old or unused: files nothing loads, database tables that nothing reads, old trackers, emoji files and settings nothing uses, packages nothing requires, tests and documents that point at things that no longer exist, and how many of Discord's 100 slash commands are in use. It only reads. It never deletes anything. Add `--json` for machine-readable output, or `--usage <copy of the database>` to also list commands nobody has used.

## Storage

Oscar stores its primary application data in `data/` and protection/verification data in `data/safety/`. Set `DATA_DIR` or attach a Railway Volume using `RAILWAY_VOLUME_MOUNT_PATH` for persistent hosting. Without persistent storage, local data may be lost when the host replaces the container.

## Custom emojis

Oscar includes a consistent set of custom PNG emojis in `assets/emojis/`. On startup, Oscar syncs every asset as an application-owned emoji and uses those IDs across its panels, embeds and buttons in every server. No server-specific emoji uploads or per-server IDs are required. If an application emoji cannot be loaded, Oscar omits that icon rather than substituting a server emoji or generic Unicode symbol.

## Support ticket panel branding

The ticket panel automatically uses the current Discord server name in its default title, description, ticket embeds, claim notices and transcript DMs. Use `/ticket-panel-edit` to customize the panel. The title, description and button label support `{server}` (or `{guild}`) as a placeholder for the current server name; for example, `{server} Help Desk`. Existing custom panel text is preserved.

## Web dashboard

Oscar includes an optional Discord OAuth2 guild dashboard at `/dashboard`. It is disabled until the deployment owner configures the OAuth redirect URI, client secret and session secret. See [`DASHBOARD.md`](DASHBOARD.md) for setup and security details. The dashboard uses existing guild settings and does not add a generic module toggle system.
