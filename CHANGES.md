# Changes

## Latest

- Rebuilt the dashboard. It now has a sidebar (a drawer on phones) with an Overview, five settings pages, a Change history and an Appearance page. Channels and roles are picked by name instead of typing IDs, saving happens without reloading and shows what changed, and unsaved changes are flagged before you leave. It works in dark, light or system theme with a choice of accent colour, compact spacing and reduced motion.
- The overview shows real numbers only: members, latency, uptime, active modules, the last 14 days of joins and leaves, messages and moderation cases, the most used commands and the latest cases and setting changes.
- Change history page: every setting change with who made it, and a Revert button while the setting is still as that change left it.
- Each settings page saves only its own settings, and the dashboard's scripts and styles are now separate files so the security policy no longer allows inline code. Added `X-Frame-Options`, `Permissions-Policy` and `Strict-Transport-Security` headers.
- Saving a blank over a setting that was never filled in is no longer recorded as a change.
- Every change to a server setting is now recorded: the setting, the old and new value, who changed it and where from (the dashboard, a command, Oscar itself or a revert). It is kept in `config_history` (the newest 500 per server), is written for every way a setting can change, and a change can be reverted as long as the setting has not been edited again since. Nothing in the dashboard shows it yet.
- Added numbered database migrations (`services/migrations.js`). Each step runs once inside a transaction and is rolled back if it fails. The older tables are left as they are; new tables and columns are added as steps from now on.
- The dashboard now limits requests per address each minute: 20 sign-in attempts, 30 saves and 240 page views. Over the limit it answers "Too many requests" with a `Retry-After`. Set `TRUST_PROXY=true` on Railway so the limit counts the visitor's address and not the proxy's.
- Dashboard saves are attributed to the signed-in member in the setting history.
- Ticket IDs now end with the server number, like `cyberflang-3gs2S1`: the member, the 3rd ticket in the server, the 2nd General Support ticket and server 1. The channel, the closing DM, the transcript, the ticket log and the rating message all use that one ID, so the closing DM no longer shows a different `OSCAR-0003`. Tickets made before this update keep their old ID.
- A server gets its number when it first posts a ticket panel, in that order: the first is S1, the next S2, and so on. Oscar joining a server does not count, a number is never given to another server and removing the panel does not take it away. Servers that already had a panel are numbered at startup, the servers in `GUILD_IDS` first. `/ticket-panel` tells the server its number.
- Closing DM: the ticket ID is no longer printed twice, a closing note with several lines stays in the quote, and the line saying who closed it is left out instead of showing a broken mention when nobody is on record. A member who left the server before the ticket closed still receives the transcript, and staff who handled the ticket get wording that fits them instead of "Your ticket has been closed". The channel now says when the transcript could not be sent because DMs are closed. The rating message names the ticket.
- Server numbers are saved in `data/serverNumbers.json` and included in the Railway backup snapshot.
- Ticket channels are now named after the member and two counters, like `cyberflang-125gs25`: the 125th ticket in the server and the 25th General Support ticket. The counters are per server, never reuse a number and carry on from existing tickets. Every ticket type has a short code you can change.
- Added `/serverconfig ticketcategory` to choose which Discord category each ticket type opens in, with a default for the rest. A deleted or full category is skipped instead of breaking the ticket.
- Fixed two tickets created at the same moment being able to overwrite each other in the ticket file.
- Oscar's profile status now rotates between its commands, the number of servers it protects and the number of members, once a minute. `BOT_ACTIVITY_TEXT` pins one fixed text, and `BOT_ACTIVITY_INTERVAL` changes the pace.
- Oscar now shows as online on a phone, with the green phone icon on its profile. Set `BOT_PLATFORM=desktop` to turn that off. It relies on how the bot identifies itself to Discord, which is not an official feature.
- Text commands answer to both `!` and `?`, with `!` as the main one. `/prefix set` can keep one, go back to `both`, or use your own. Servers that never set a prefix keep `.snipe`, `.editsnipe` and `.reactionsnipe`; the other old `.` commands now use `!` or `?`.
- Many more text commands: `!help`, `!uptime`, `!botinfo`, `!invite`, `!banner`, `!userinfo`, `!serverinfo`, `!membercount`, `!inrole`, `!firstmessage`, `!steal`, `!enlarge`, `!emojis`, `!purge`, `!kick`, `!ban`, `!timeout`, `!untimeout` and `!slowmode`. Moderation ones use the same role checks, case log and temporary-ban handling as the slash commands.
- Added `/steal emoji` and `/steal sticker` (and `!steal`, which also works as a reply) to copy emojis and stickers from other servers. It checks slot limits, avoids duplicate names, shrinks animated emojis that are too big and only downloads from Discord's own image servers.
- Added `/emoji add | rename | remove | list | enlarge`. Oscar now uses 94 of Discord's 100 slash command slots.
- Honeypot: the safety panel is pinned automatically when it is posted, and pinned again by **Update panel** if it was unpinned. Discord's "pinned a message" line is removed afterwards. If Oscar lacks Pin Messages, or the channel has 50 pins, staff are told why.
- `/serverinfo` and `/userinfo` build their embeds in a function that the text commands share.
- Added member feedback: a welcome DM with a feedback button, feedback from `/me`, optional check-ins, an exit survey and a staff inbox with status buttons and replies. Set it up with `/feedback setup`.
- Added `/feedback summary` with the average rating, top topics, why people left and how many exit surveys could not be delivered.
- Added honeypot appeals. The warning DM now has an appeal button, and staff can approve, deny or ask a question from the appeal.
- Anonymous feedback stays anonymous. Staff reply through Oscar and never see who sent it.
- `/me` now includes the feedback a member sent in My data, and deleting your data removes it.
- Added `/setup`: a one-minute wizard that reads the server size, asks what kind of server it is and turns on what suits it. `/setup checkup` shows what is on and which permissions are missing.
- Added `/guide`, a short page for every feature. Members only see the pages that are for them.
- Added `/me`: quiet hours, time capsules, notification choices and a "My data" screen with download and delete.
- Added `/temprole` to give a role for a set time. It comes off by itself, even after a restart, and a role the member already had is kept.
- A mention during someone's quiet hours now gets a small note, combined with the AFK note when both apply.
- Added `npm run audit`, which lists unused files, tables, trackers, emojis, packages and stale documents without changing anything.
- The internal ticket button handlers no longer use slash command slots. Oscar now uses 91 of Discord's 100.
- Oscar now counts how often each command is used, per server and without storing who used it.
- Removed 21 unused greeting icon files that a test already said should be gone.
- Leave log redesign: the goodbye is now one wide card with the member, nickname, account age, join and leave times, time in the server, how they left (on their own, kicked, banned, temporarily banned or softbanned) with the moderator, case and reason, who invited them and with which code, how many people that inviter has brought in, their roles, level and record, and "returning member". Kicks and bans are read from the audit log (needs View Audit Log); ones made with `/ban` and `/kick` show the staff member who ran them.
- Join card: invite code and how many times it was used, a "New account" line for accounts under 7 days, "Returning member", and who added a bot.
- The cards have no emoji, no buttons and no footer row.
- New `/leavers recent | user | stats`, and `/goodbye preview type:Kicked|Banned` and `/test goodbye type:Kicked|Banned`. Goodbye placeholders `{duration}`, `{reason}`, `{moderator}`.
- New tables `member_joins` and `member_departures` (added by `services/schemaExtra.js`, existing data untouched). Joins and leaves are recorded even when the messages are off. Run `npm run deploy` once to register `/leavers`.

- Honeypot customization: `/safety honeypot settings` opens a panel where staff choose what happens to members who trigger it (delete only, timeout, kick, softban or ban, permanent or for a number of days), the timeout length, how many minutes of messages are removed, how many days a ban or softban removes, the DM warning and a staff note in it, and the log channel. The channel panel text follows these choices and **Update panel** refreshes it in place.
- Plain text in a honeypot is now deleted with no punishment by default. Staff can switch it to punish like other content, or to leave it alone. Uploads, images, stickers, GIFs, polls, embeds and links still trigger the chosen action.
- Honeypot invite link: `/safety honeypot invite` (or the Invite link button) saves a link that is sent in the DM when the action is kick, softban or a temporary ban. Oscar checks a pasted link and tells staff whether it is permanent or temporary and when it expires. Staff can also let Oscar create the link with an expiry and a use limit, and Oscar renews it automatically when it stops working.
- Temporary channels: every new channel gets a control panel straight away, with a menu to add several members at once and buttons for members, rename, topic, visibility and delete (forums get it as a pinned post). First-time setup is one click (**Quick setup**) and builds the category, the panel channel and the panel.
- Honeypot panel shows the server name automatically ("<server> honeypot channel").
- Added an optional OAuth2 guild dashboard at `/dashboard`. It uses Discord `identify` + `guilds`, signed HttpOnly sessions, single-use state, CSRF checks, current Manage Server/Administrator authorization and the existing per-guild settings store. See `DASHBOARD.md`.
- Dashboard settings cover welcome/goodbye, logs, AutoMod/anti-spam/anti-raid, XP cooldown, starboard, prefix, staff activity and ticket staff/inactivity settings. It does not add a generic module activation command.
- Edit-snipe and removed-reaction history now persist in SQLite, survive restarts, retain at most ten entries per channel and expire after ten minutes.
- `/event create` now supports daily or weekly recurrence with a required end date. Every occurrence gets its own RSVP state; missed occurrences are skipped after downtime.
- Added OAuth/session/CSRF/dashboard integration tests, recurrence lifecycle tests and persistent live-snipe restart tests.

- Oscar now syncs every PNG in `assets/emojis/` as an application-owned emoji and uses application IDs across branded panels and buttons. Server-owned emoji IDs are no longer used for Oscar's honeypot or verification UI; unavailable app emojis are omitted instead of replaced with Unicode.
- Removed the module system. `/module`, the module registry and the "module is disabled" gate are gone, and so are `/serverconfig automod` and `/serverconfig xp`. Every feature is available by default. The old `module_state` table is dropped on first start.
- Removed the stale `/module` command file and its now-unreferenced registry/config services so command deployment matches the no-activation design.
- Refined honeypot and temporary-channel panels to use Oscar's custom emoji set and clearer member-facing copy. Honeypot messages are excluded from normal activity and XP tracking.
- Dropped the unused privileged Presence gateway intent; online counters use Discord's approximate presence count.
- Server protection is on by default for new servers. Invite and scam removal and the spam limits work with no setup; blocking every link and anti-nuke start off.
- `/autorole` now supports several roles and separate roles for bots. The single autorole you had is moved over automatically. `guildMemberAdd` uses the autorole service instead of a duplicate copy in `welcome.js`.
- Invite tracker: `/invites` with stats, leaderboard, history, who-invited, code lookup and invite rewards. Leaves and rejoins are now recorded.
- Text commands with a per-server prefix: `.snipe`, `.editsnipe`, `.reactionsnipe`, `.rank`, `.avatar`, `.invites`, `.ping`. `/prefix` changes the prefix.
- Added `/event`, `/suggest`, `/application`, `/counters` and `/sticky`.
- Fixed `/welcomer-channel` and `/leaver-channel`, which failed to load because a helper was missing.
- `/test` now has one subcommand per feature: `/test welcome` and `/test goodbye`.
- New tables are added by `services/schemaExtra.js` and never touch existing data.
- Leveling: voice XP, XP multipliers (server, role, channel), ignored roles.
- Moderation: `/ban duration` for temporary bans, with an automatic unban that survives restarts.
- Added `/autoresponse`, `/rep` and `/embed`.
- Tickets: inactivity warning and auto-close (`/serverconfig ticketinactivity`) and a 1 to 5 rating sent to the owner after closing.
- Speed: server settings, level settings, multipliers, sticky channels and auto responses are cached in memory and refreshed on every change. Reading a server's settings went from about 36 to 5 microseconds, and the prefix check on an ordinary message from about 34 to 5.
- Temporary Channels: members create their own text channel, forum or announcement channel from a panel, with ownership, invites, visibility, transfer, inactivity and lifetime clean-up, a moderator role and a log channel. Set up from `/hello`; managed with `/tempchannel`.
- `/hello` now covers both Dynamic Voice and Temporary Channels.
- Safety: the combined event-log switch is now four switches (joins, leaves, messages, roles) and the combined media limit is three (GIFs, stickers, attachments). Servers that had the old switch keep their behaviour. The honeypot has its own log channel (`/safety honeypot logchannel`) and its own marks.
- `tests/safetySeparation.test.js` passes again (7/7).
- Added `tests/community.test.js` (72 checks).

## Earlier

- Renamed the old private-bot identifiers: button and menu IDs now start with `oscar_`, and the database file is `data/oscar.sqlite`. Buttons on messages posted by the old version (ticket panels, giveaways, voice panels) stop working and need to be posted again.
- Removed the unused legacy economy database and the private server data that was in `data/`.
- `/safety channelallow` and `/safety exemptchannel` now open a channel menu, so one command covers up to 25 channels.
- Redrew the emoji set in `assets/emojis/` and registered the six emojis that were never uploaded (calendar, idcard, join, joined, leave, member).
- Removed decorative emoji from button labels and status text.
- Tidied comment banners and dashes across the code.
- Added `tests/channelPicker.test.js`.
- Added `/theme` (per-server embed accent colour), `/poll`, `/roleinfo` and `/note`.
- Added emoji spam and excessive caps protection to the anti-spam rules.
- Six more emojis: poll, note, palette, role, caps, emoji.
- Added `tests/features.test.js`.
- Auto-moderation is off by default. New master switch (`/safety master`), presets (`/safety preset`) and a channel scope (`/safety enforcechannels`). Anti-nuke also starts off on new servers.
- AutoMod and leveling modules start disabled. `/module all` switches every optional module at once.
- Added `tests/protectionControl.test.js`.
- Added levels (XP, `/rank`, level rewards), birthdays, tags, role menus, warning actions and a per-server word filter. All start off for new servers.
- XP was never being awarded before; the message handler now does it when the Levels module is on.
- AutoMod's word list moved from the `AUTOMOD_WORDS` environment variable to `/badwords`.
- Replaced deprecated `ephemeral` options and `setDMPermission`, removed the one-time migrations for the old private setup and the duplicate `/welcomer-channel` and `/leaver-channel` commands (use `/welcome channel`).
- Added `tests/newFeatures.test.js`.

## Engineering expansion — Phase 1

- Audited the current command/event/service/database/deployment structure and recorded the feature inventory in `ENGINEERING_AUDIT.md`.
- Removed the stale `/module` command, which contradicted the no-module-activation requirement and referenced a permission helper that is not exported. Removed its unreferenced registry/config services; feature-specific setup remains available.
- Added a regression test preventing generic module activation from returning.
- Preserved the supplied legacy `data/cyflixel.sqlite` file without modification. It is not the active database path and its SQLite integrity check reports corruption; do not migrate it without recovery/backup work.

## Temporary channel setup fix

- Fixed the `/hello` → Temporary Channels → Post panel flow. The channel selection is now acknowledged before Oscar performs the channel API request, preventing Discord's interaction token from expiring during panel posting.
- Fetches the selected destination channel before use and validates that it is a text or announcement channel.
- Checks Oscar's View Channel, Send Messages and Embed Links permissions in the selected destination.
- Reports successful panel posting in the setup screen and returns a clear permission/channel error when posting cannot proceed.
- Logs the underlying posting exception for diagnosis instead of returning only Discord's generic interaction error.
- Added `tests/tempChannelPanelInteraction.test.js` for the interaction acknowledgement, channel validation, permission checks and result handling.

## Changes 5 — Honeypot enforcement and public-bot configuration

- Changed honeypot enforcement so every non-bot member message in a configured honeypot channel triggers deletion, logging, recent-message cleanup and the configured timeout.
- Updated the honeypot panel and information response: plain text is no longer described as permitted.
- Fixed the panel heading to use the server's actual name instead of repeating the channel name.
- Updated the warning DM to explain that any message in the honeypot channel is a trigger.
- Clarified global owner/staff environment variables for public multi-server deployments; server-specific staff roles should be configured per guild.
