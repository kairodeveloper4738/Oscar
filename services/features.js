'use strict';

// Everything Oscar offers, in one list. The setup wizard, the guide, the checkup
// and the audit tool all read from here, so a feature that is added here shows up
// in all of them and a feature that is missing here is easy to spot.
//
// This file is plain data. It must not require the database or Discord, so tools
// can read it without starting the bot.

// Server sizes, by member count.
const SIZES = [
    { id: 'day-one', label: 'Day one', upTo: 49, hint: 'A brand new server or a very small group.' },
    { id: 'small', label: 'Small', upTo: 499, hint: 'A friends or hobby server.' },
    { id: 'medium', label: 'Medium', upTo: 4999, hint: 'An active community.' },
    { id: 'large', label: 'Large', upTo: Infinity, hint: 'A big, busy server.' }
];

const TYPES = [
    { id: 'community', label: 'Community', hint: 'People who chat, share and take part in events.' },
    { id: 'gaming', label: 'Gaming', hint: 'Players looking for each other and voice rooms.' },
    { id: 'study', label: 'Study', hint: 'Learning together, help channels and quiet focus.' },
    { id: 'support', label: 'Support or business', hint: 'Customers, tickets and staff who answer.' },
    { id: 'friends', label: 'Friends and private', hint: 'A small private group. Keep it simple.' }
];

// How well a feature suits each size, in the order of SIZES.
// r = recommended, o = optional, l = later, once the server has more people.
const fit = letters => Object.fromEntries(SIZES.map((s, i) => [s.id, letters[i]]));

// `kind` says how the feature gets switched on:
//   auto    the wizard can switch it on by itself
//   command a staff member runs the command named in `setup`
//   always  nothing to set up, it is there for everyone
const FEATURES = [
    {
        id: 'safety', name: 'Server protection', category: 'Safety', audience: 'staff',
        summary: 'Honeypot channels, anti-raid and verification that catch compromised accounts and spam bots.',
        commands: ['safety', 'safety-backup', 'verification'],
        fit: fit('rrrr'), types: [],
        kind: 'command', setup: '/safety',
        permissions: ['ManageMessages', 'ModerateMembers'],
        guide: {
            what: 'Oscar watches for the signs of a raid or a hacked account and acts before it spreads. A honeypot is a channel no real member needs. Anyone who uploads a file or posts a link there is dealt with automatically.',
            how: ['Run `/safety` to see the settings.', 'Set up a honeypot channel with `/safety honeypot setup`, then open `/safety honeypot settings` to choose the action, the log channel and an invite link.', 'Choose an appeals channel in the settings and members get a button in the warning DM. Staff approve, deny or ask a question from the appeal.']
        }
    },
    {
        id: 'moderation', name: 'Moderation', category: 'Safety', audience: 'staff',
        summary: 'Bans, kicks, timeouts, warnings, notes, cases and the tools staff use every day.',
        commands: ['ban', 'unban', 'kick', 'softban', 'timeout', 'untimeout', 'mute', 'unmute', 'warn', 'warnings', 'clearwarns', 'warnaction', 'note', 'case', 'modlogs', 'clear', 'purge', 'slowmode', 'lock', 'unlock', 'lockdown', 'unlockdown', 'nick', 'clearnick', 'voicekick', 'snipe', 'staffactivity', 'badwords'],
        fit: fit('orrr'), types: [],
        kind: 'always', setup: null,
        permissions: ['BanMembers', 'KickMembers', 'ModerateMembers', 'ManageMessages'],
        guide: {
            what: 'Everything a moderator needs, with the history kept in cases so the whole team sees what happened.',
            how: ['Use `/warn`, `/timeout`, `/kick` or `/ban` on a member, and add a reason.', 'Look up a member\'s history with `/warnings` and `/case`.', 'Set automatic steps for repeat warnings with `/warnaction`.']
        }
    },
    {
        id: 'tickets', name: 'Tickets', category: 'Support', audience: 'both',
        summary: 'A private channel for each request, named like name-3gs2S1, with claim, priority and a transcript.',
        commands: ['ticket-panel', 'ticket-panel-edit', 'ticket-panel-reset'],
        fit: fit('lorr'), types: ['support'],
        kind: 'command', setup: '/ticket-panel',
        permissions: ['ManageChannels', 'ManageRoles'],
        guide: {
            what: 'Members press a button and get a private channel with staff. Staff can claim a ticket, set its priority and close it with a note. Oscar saves a transcript.',
            how: ['Run `/ticket-panel-edit` to set the text and staff roles.', 'Run `/serverconfig ticketcategory` to choose which Discord category each ticket type opens in.', 'Run `/ticket-panel` in the channel where members should open tickets.']
        }
    },
    {
        id: 'welcome', name: 'Welcome and goodbye', category: 'Community', audience: 'staff',
        summary: 'Greets new members, records who leaves and how, and hands out starting roles.',
        commands: ['welcome', 'goodbye', 'welcomer-channel', 'leaver-channel', 'leavers', 'autorole'],
        fit: fit('rrrr'), types: [],
        kind: 'command', setup: '/welcome',
        permissions: ['SendMessages', 'EmbedLinks', 'ManageRoles'],
        guide: {
            what: 'A join card in the channel you pick, a leave log for staff, and roles given automatically when someone joins.',
            how: ['Pick the channels with `/welcomer-channel` and `/leaver-channel`.', 'Change the text with `/welcome` and `/goodbye`.', 'Give new members a role with `/autorole`.']
        }
    },
    {
        id: 'roles', name: 'Roles', category: 'Community', audience: 'staff',
        summary: 'Give and remove roles, let members pick their own, and give a role for a set time.',
        commands: ['addrole', 'removerole', 'role', 'roleall', 'roleinfo', 'rolemenu', 'temprole'],
        fit: fit('rrrr'), types: [],
        kind: 'auto', setup: '/temprole', autoOn: true,
        permissions: ['ManageRoles'],
        guide: {
            what: 'Everything about roles in one place. A temporary role comes off by itself when the time is up, and a role the member already had for good is never taken away.',
            how: ['Give a role for a while with `/temprole give`. Durations look like `30m`, `12h`, `7d` or `2w`.', 'See who has one running with `/temprole list`.', 'Let members choose roles themselves with `/rolemenu`.']
        }
    },
    {
        id: 'tempchannels', name: 'Temporary channels', category: 'Rooms', audience: 'both',
        summary: 'Members make their own text, announcement or forum channel and Oscar removes it when it is no longer used.',
        commands: ['tempchannel'],
        fit: fit('rrrr'), types: [],
        kind: 'auto', setup: '/tempchannel setup',
        permissions: ['ManageChannels', 'ManageRoles'],
        guide: {
            what: 'A member presses a button and gets a channel of their own with a control panel: add several people at once, rename it, change the topic, make it private or delete it.',
            how: ['Press Quick setup in `/tempchannel setup`. Oscar creates the category and the channel that holds the button.', 'Members create channels from that button. Owners use the panel in their own channel.']
        }
    },
    {
        id: 'voice', name: 'Voice rooms', category: 'Rooms', audience: 'both',
        summary: 'Join one voice channel and get your own room, with controls to lock or rename it.',
        commands: ['voice-setup', 'voice'],
        fit: fit('orrr'), types: ['gaming', 'community'],
        kind: 'command', setup: '/voice-setup',
        permissions: ['ManageChannels', 'MoveMembers'],
        guide: {
            what: 'Members join a lobby voice channel and Oscar makes them a room, which is removed when it is empty.',
            how: ['Run `/voice-setup` and follow the steps.', 'Room owners use `/voice` to lock, rename or limit their room.']
        }
    },
    {
        id: 'levels', name: 'Levels and reputation', category: 'Community', audience: 'both',
        summary: 'XP for chatting and talking in voice, level roles, a leaderboard and a thank-you system.',
        commands: ['levels', 'rank', 'lb', 'rep'],
        fit: fit('orrr'), types: ['community', 'gaming', 'study'],
        kind: 'command', setup: '/levels',
        permissions: ['SendMessages'],
        guide: {
            what: 'Members earn XP and levels, can see their rank, and give each other reputation. Staff can reward levels with roles.',
            how: ['Switch it on and choose where level-up messages go with `/levels`.', 'Members check themselves with `/rank` and see the top with `/lb`.', 'Say thanks to someone with `/rep`.']
        }
    },
    {
        id: 'events', name: 'Events and polls', category: 'Community', audience: 'both',
        summary: 'Scheduled events with RSVP buttons and reminders, quick polls and giveaways.',
        commands: ['event', 'poll', 'giveaway'],
        fit: fit('orrr'), types: ['community', 'gaming'],
        kind: 'always', setup: null,
        permissions: ['SendMessages', 'EmbedLinks'],
        guide: {
            what: 'Plan something with a date, collect RSVPs, remind people, run a poll or a giveaway.',
            how: ['Create an event with `/event`. Members answer with the buttons.', 'Ask a question with `/poll`.', 'Run a giveaway with `/giveaway`.']
        }
    },
    {
        id: 'suggestions', name: 'Suggestions and applications', category: 'Community', audience: 'both',
        summary: 'A place for ideas that members vote on, and application forms for staff to review.',
        commands: ['suggest', 'application'],
        fit: fit('lorr'), types: [],
        kind: 'command', setup: '/suggest',
        permissions: ['SendMessages', 'EmbedLinks'],
        guide: {
            what: 'Members post ideas and vote. Staff accept or decline. Applications collect answers for a role or a team.',
            how: ['Choose the suggestions channel with `/suggest`.', 'Create an application form with `/application`.']
        }
    },
    {
        id: 'starboard', name: 'Starboard', category: 'Community', audience: 'staff',
        summary: 'Messages that get enough star reactions are shown in a channel of their own.',
        commands: ['starboard'],
        fit: fit('lorr'), types: ['community'],
        kind: 'command', setup: '/starboard',
        permissions: ['SendMessages', 'EmbedLinks'],
        guide: {
            what: 'The best messages get pinned to a showcase channel automatically.',
            how: ['Pick the channel and the number of stars needed with `/starboard`.']
        }
    },
    {
        id: 'birthdays', name: 'Birthdays', category: 'Community', audience: 'both',
        summary: 'Members share their birthday and Oscar celebrates it, with an optional role for the day.',
        commands: ['birthday'],
        fit: fit('orrr'), types: [],
        kind: 'command', setup: '/birthday',
        permissions: ['SendMessages', 'ManageRoles'],
        guide: {
            what: 'A short message in the channel you pick on each member\'s birthday.',
            how: ['Staff choose the channel with `/birthday`.', 'Members add their own with `/birthday set`.']
        }
    },
    {
        id: 'content', name: 'Messages and tools', category: 'Staff tools', audience: 'staff',
        summary: 'Embeds, announcements, sticky messages, saved answers, automatic replies and server emojis.',
        commands: ['embed', 'say', 'message', 'sticky', 'tag', 'autoresponse', 'counters', 'invites', 'save', 'steal', 'emoji'],
        fit: fit('orrr'), types: [],
        kind: 'always', setup: null,
        permissions: ['SendMessages', 'EmbedLinks'],
        guide: {
            what: 'Tools for running a server: build an embed, keep a message at the bottom of a channel, save an answer you give often, answer common words automatically, show member counts in channel names, and copy emojis and stickers from other servers.',
            how: ['Build a message with `/embed`.', 'Save a reusable answer with `/tag`.', 'Keep an important message visible with `/sticky`.', 'Copy an emoji or sticker from another server with `/steal`.']
        }
    },
    {
        id: 'feedback', name: 'Member feedback', category: 'Community', audience: 'both',
        summary: 'Members rate the server and say what to improve. Staff read it in an inbox, mark what they will do and reply.',
        commands: ['feedback'],
        fit: fit('orrr'), types: [],
        kind: 'command', setup: '/feedback setup',
        permissions: ['ManageChannels', 'ManageRoles', 'SendMessages', 'EmbedLinks'],
        guide: {
            what: 'New members get a short thank-you DM with a feedback button. Members can also send feedback from /me whenever they like, named or anonymous. An exit survey goes to people who leave on their own, and members who choose "everything" in their notifications get a quick check-in now and then. Staff read it all in an inbox, set a status and reply through Oscar.',
            how: ['Run `/feedback setup` and press Quick setup. Oscar creates a private inbox.', 'Each response has buttons: New, Planned, Done, Will not do, and Reply.', 'See the numbers with `/feedback summary`.', 'Members can delete everything they sent in `/me`, under My data.']
        }
    },
    {
        id: 'serverinfo', name: 'Server and member info', category: 'Utility', audience: 'both',
        summary: 'Information about the server, a member, a channel or a role, plus settings like the colour theme and prefix.',
        commands: ['serverinfo', 'servericon', 'serverbanner', 'channelinfo', 'membercount', 'userinfo', 'avatar', 'banner', 'theme', 'prefix', 'serverconfig', 'uptime', 'ping', 'test'],
        fit: fit('rrrr'), types: [],
        kind: 'always', setup: null,
        permissions: [],
        guide: {
            what: 'Quick facts about people and places in the server, and the settings that change how Oscar looks.',
            how: ['Look at a member with `/userinfo` or `/avatar`.', 'Change the colour of Oscar\'s embeds with `/theme`.', 'See all server settings with `/serverconfig`.']
        }
    },
    {
        id: 'member-space', name: 'Your own space', category: 'Members', audience: 'members',
        summary: 'Quiet hours, time capsules, reminders, AFK and control over what Oscar stores about you.',
        commands: ['me', 'afk', 'remind'],
        fit: fit('rrrr'), types: [],
        kind: 'auto', setup: '/me', autoOn: true,
        permissions: ['SendMessages', 'EmbedLinks'],
        guide: {
            what: 'Everything personal in one panel. Quiet hours add a small note when someone mentions you at night. A time capsule is a message you write now and Oscar posts later. You can see, download or delete everything Oscar stores about you.',
            how: ['Open `/me`.', 'Set quiet hours with your time zone, for example `Europe/London` or `+05:45`.', 'Write a time capsule that is posted in 30 days or a year.', 'Set an AFK status with `/afk` and a reminder with `/remind`.']
        }
    },
    {
        id: 'help', name: 'Setup and help', category: 'Getting started', audience: 'both',
        summary: 'The setup wizard, this guide and the help list.',
        commands: ['setup', 'guide', 'help', 'hello'],
        fit: fit('rrrr'), types: [],
        kind: 'always', setup: null,
        permissions: ['SendMessages', 'EmbedLinks'],
        guide: {
            what: 'Start with `/setup` in a new server. It looks at the size of your server, asks what kind it is and suggests what to turn on. `/guide` explains each feature in a few lines.',
            how: ['Run `/setup` and choose your server type.', 'Open `/guide` any time to read about a feature.', '`/help` lists the commands you can use.']
        }
    }
];

const byId = id => FEATURES.find(f => f.id === id) ?? null;

/** The size profile for a member count. */
function sizeFor(memberCount) {
    const count = Number.isFinite(memberCount) ? memberCount : 0;
    return SIZES.find(s => count <= s.upTo) ?? SIZES[SIZES.length - 1];
}

/**
 * The features worth switching on for this size and type of server.
 * Recommended for the size, and either for every type or for this one.
 */
function recommended(sizeId, typeId = null) {
    return FEATURES.filter(f => f.fit[sizeId] === 'r' && (!f.types.length || !typeId || f.types.includes(typeId)));
}

/** Features a person may read about: everyone sees member-facing ones, staff see all. */
const visibleTo = isStaff => FEATURES.filter(f => isStaff || f.audience !== 'staff');

module.exports = { SIZES, TYPES, FEATURES, byId, sizeFor, recommended, visibleTo };
