'use strict';

// What the dashboard can read and change beyond the basics in api.js:
// the module list, command switches, AutoMod and raid protection, logs, the
// honeypot, auto messages, automatic replies, levels, tags and sticky messages.
//
// No HTTP in here, so it can be tested directly. Every channel, role and user
// the browser sends is checked against the server before anything is saved.

const { ChannelType } = require('discord.js');
const cardRows = require('../services/cardRows');

const SNOWFLAKE = /^\d{17,20}$/;
const TEXT = [ChannelType.GuildText, ChannelType.GuildAnnouncement];
const DOMAIN = /^(?!-)[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})*\.[a-z]{2,24}$/;
const TAG_NAME = /^[a-z0-9_-]{1,32}$/;

// ---------------------------------------------------------------- protection tables

// The rules AutoMod can apply. `extra` is how the number stored by the protection
// module relates to "allowed": flood and repeat rules store the count that triggers.
const RULES = Object.freeze({
    mentions: { label: 'Mentions', max: 'mentionMax', win: 'mentionWindowSec', to: 'mentionTimeoutSec', extra: 0 },
    gifs: { label: 'GIFs', max: 'gifMax', win: 'gifWindowSec', to: 'gifTimeoutSec', extra: 0 },
    stickers: { label: 'Stickers', max: 'stickerMax', win: 'stickerWindowSec', to: 'stickerTimeoutSec', extra: 0 },
    emojis: { label: 'Emojis', max: 'emojiMax', win: 'emojiWindowSec', to: 'emojiTimeoutSec', extra: 0 },
    attachments: { label: 'Attachments', max: 'attachMax', win: 'attachWindowSec', to: 'attachTimeoutSec', extra: 0 },
    duplicates: { label: 'Same or similar messages in a row', max: 'dupMax', win: 'dupWindowSec', to: 'dupTimeoutSec', extra: 1 },
    flood: { label: 'Message flood', max: 'spamLimit', win: 'spamWindowSec', to: 'spamTimeoutSec', extra: 1 }
});

const AUTOMOD_TOGGLES = Object.freeze([
    ['antiLink', 'Block links', 'Removes messages with links. Allowed domains and channels are set below.'],
    ['antiInvite', 'Block Discord invites', 'Removes invites to other servers.'],
    ['antiScam', 'Scam phrases', 'Catches common scam and fake-gift messages.'],
    ['antiSpam', 'Message flood', 'Stops one member sending many messages at once.'],
    ['antiDuplicate', 'Repeated messages', 'Stops the same or a very similar message again and again.'],
    ['antiMention', 'Mention spam', 'Limits how many mentions a member can send.'],
    ['antiEmoji', 'Emoji spam', 'Limits emojis in a short time.'],
    ['antiCaps', 'Capital letters', 'Catches messages that are mostly capitals.'],
    ['antiGif', 'GIF spam', 'Limits GIFs in a short time.'],
    ['antiSticker', 'Sticker spam', 'Limits stickers in a short time.'],
    ['antiAttachment', 'Attachment spam', 'Limits images and files in a short time.']
]);
const AUTOMOD_KEYS = AUTOMOD_TOGGLES.map(t => t[0]).concat('antiRaid');

const PRESETS = Object.freeze({
    light: ['antiInvite', 'antiScam'],
    standard: ['antiInvite', 'antiScam', 'antiLink', 'antiSpam', 'antiMention', 'antiGif', 'antiSticker', 'antiAttachment', 'antiDuplicate', 'antiEmoji', 'antiRaid'],
    strict: AUTOMOD_KEYS
});

const ALLOW_TYPES = Object.freeze(['links', 'gifs', 'stickers', 'attachments', 'invites']);
const RAID_ACTIONS = ['timeout', 'kick', 'ban'];
const NUKE_ACTIONS = ['strip', 'kick', 'ban'];
const HONEYPOT_ACTIONS = ['delete', 'timeout', 'kick', 'softban', 'ban'];
const HONEYPOT_PLAIN = ['delete', 'punish', 'ignore'];
const ANNOUNCE = ['same', 'channel', 'off'];

const int = (value, min, max) => {
    const n = Number(value);
    return Number.isInteger(n) && n >= min && n <= max ? n : null;
};

function createExtraApi({
    client,
    db,
    safetyStore = require('../safety/src/utils/store'),
    commandSettings = require('../services/commandSettings'),
    autoMessages = require('../services/autoMessages'),
    autoResponder = require('../services/autoResponder'),
    leveling = require('../services/leveling'),
    sticky = require('../services/sticky'),
    commandMeta = require('../utils/commandMeta'),
    designs = require('../services/messageDesigns'),
    panels = require('../services/panels'),
    featureSettings = require('../services/featureSettings'),
    notify = null
}) {
    const channelOf = (guild, id) => guild.channels.cache.get(id);
    const hasChannel = (guild, id, types) => {
        const channel = SNOWFLAKE.test(String(id ?? '')) ? channelOf(guild, id) : null;
        return !!channel && (!types || types.includes(channel.type));
    };
    const idList = value => [...new Set((Array.isArray(value) ? value : []).map(String))];

    // Tells the server's log channel that something was changed from the website.
    function tell(guild, title, actor) {
        try { notify?.(guild, title, actor); } catch { /* a log message must never block a save */ }
    }

    // ---------------------------------------------------------------- modules

    function modules(guild) {
        const g = db.guild(guild.id);
        const s = safetyStore.guild(guild.id);
        const tickets = require('../services/ticketConfig').getSettings(guild.id);
        const autoCount = autoMessages.list(guild.id).filter(m => m.enabled).length;

        return [
            { id: 'moderation', name: 'Moderation', group: 'Moderation', page: 'moderation', toggle: false, on: require('../services/warnActions').list(guild.id).length > 0 || require('../services/badWords').list(guild.id).length > 0, text: 'Warnings, automatic punishments, blocked words and the moderation log.' },
            { id: 'automod', name: 'AutoMod', group: 'Moderation', page: 'automod', toggle: true, on: !!s.protection, text: 'Links, invites, scams, spam, mentions, repeats and more.' },
            { id: 'antiraid', name: 'Anti-raid', group: 'Moderation', page: 'raid', toggle: true, on: !!s.antiRaid, text: 'Reacts when many accounts join at once.' },
            { id: 'logs', name: 'Logs', group: 'Moderation', page: 'logs', toggle: false, on: !!(s.logChannelId || g.log_channel_id), text: 'Where Oscar records joins, leaves, deleted messages and protection events.' },
            { id: 'honeypot', name: 'Honeypot', group: 'Moderation', page: 'honeypot', toggle: false, on: s.honeypotChannelIds.length > 0, text: 'Catches hacked accounts and bots that post in a trap channel.' },
            { id: 'welcome', name: 'Welcome', group: 'Community', page: 'welcome', toggle: true, on: !!g.welcome_enabled, text: 'Greets new members and gives them starting roles.' },
            { id: 'goodbye', name: 'Goodbye', group: 'Community', page: 'welcome', toggle: true, on: !!g.goodbye_enabled, text: 'Posts a message when someone leaves.' },
            { id: 'levels', name: 'Levels', group: 'Community', page: 'levels', toggle: true, on: !!g.xp_enabled, text: 'XP for chatting and voice, level roles and a leaderboard.' },
            { id: 'starboard', name: 'Starboard', group: 'Community', page: 'levels', toggle: false, on: !!g.starboard_channel_id, text: 'Highlights the best messages.' },
            { id: 'staff', name: 'Staff activity', group: 'Community', page: 'staff', toggle: true, on: !!g.staff_activity_enabled, text: 'Counts how active your team is each day.' },
            { id: 'automessage', name: 'Auto Message', group: 'Automation', page: 'automessage', toggle: false, on: autoCount > 0, text: 'Post messages on a timer or at set times of the day.' },
            { id: 'autoresponder', name: 'Autoresponder', group: 'Automation', page: 'autoresponder', toggle: true, on: autoResponder.isOn(guild.id) && autoResponder.list(guild.id).some(r => r.enabled), text: 'Reply automatically when a message matches.' },
            { id: 'tags', name: 'Tags', group: 'Automation', page: 'tags', toggle: false, on: tagList(guild).length > 0, text: 'Saved snippets anyone can call by name.' },
            { id: 'sticky', name: 'Sticky messages', group: 'Automation', page: 'sticky', toggle: false, on: sticky.list(guild.id).length > 0, text: 'A message that stays at the bottom of a channel.' },
            { id: 'birthdays', name: 'Birthdays', group: 'Community', page: 'birthdays', toggle: false, on: !!require('../services/birthdays').getConfig(guild.id).channel_id, text: 'Announce member birthdays and give a role for the day.' },
            { id: 'suggestions', name: 'Suggestions & feedback', group: 'Community', page: 'suggestions', toggle: false, on: !!db.db.prepare('SELECT channel_id FROM suggestion_config WHERE guild_id=?').get(guild.id)?.channel_id, text: 'A suggestion box, plus feedback and exit surveys.' },
            { id: 'invites', name: 'Invite rewards', group: 'Community', page: 'invites', toggle: false, on: require('../services/invites').listRewards(guild.id).length > 0, text: 'Roles for members who bring in new people.' },
            { id: 'voice', name: 'Voice rooms', group: 'Automation', page: 'voice', toggle: false, on: !!require('../services/voiceDb').getSettings(guild.id).hub_channel_id, text: 'Join to create voice rooms and temporary channels.' },
            { id: 'embeds', name: 'Embed messages', group: 'Automation', page: 'embeds', toggle: false, on: panels.listEmbeds(guild.id).length > 0, text: 'Post and edit embeds with fields and link buttons from the website.' },
            { id: 'rolemenus', name: 'Role menus', group: 'Automation', page: 'rolemenus', toggle: false, on: panels.listMenus(guild).length > 0, text: 'Buttons members press to give themselves roles.' },
            { id: 'tickets', name: 'Tickets', group: 'Support', page: 'tickets', toggle: false, on: !!tickets.panel_message_id, text: 'Private support channels opened from a panel.' }
        ];
    }

    function setModule(guild, id, on) {
        const flag = on ? 1 : 0;
        const s = safetyStore.guild(guild.id);

        switch (id) {
            case 'automod': s.protection = !!on; safetyStore.save(); break;
            case 'antiraid': s.antiRaid = !!on; safetyStore.save(); break;
            case 'welcome': db.setGuild(guild.id, 'welcome_enabled', flag); break;
            case 'goodbye': db.setGuild(guild.id, 'goodbye_enabled', flag); break;
            case 'levels': db.setGuild(guild.id, 'xp_enabled', flag); break;
            case 'staff': db.setGuild(guild.id, 'staff_activity_enabled', flag); break;
            case 'autoresponder': autoResponder.setOn(guild.id, !!on); break;
            default: return { errors: ['That feature does not have an on and off switch.'] };
        }

        return { modules: modules(guild) };
    }

    // ---------------------------------------------------------------- commands

    function commandList() {
        const rows = [];

        for (const command of client.commands?.values?.() ?? []) {
            if (!command?.data?.name || commandMeta.isInternalOnly(command)) continue;
            const json = typeof command.data.toJSON === 'function' ? command.data.toJSON() : command.data;
            const meta = commandMeta.getMeta(command);
            if (meta.category === 'Developer') continue;

            rows.push({
                name: json.name,
                description: String(json.description || '').slice(0, 140),
                category: meta.category,
                subcommands: (json.options || []).filter(o => o.type === 1 || o.type === 2).map(o => o.name),
                staffOnly: !!meta.staffOnly
            });
        }

        return rows.sort((a, b) => a.name.localeCompare(b.name));
    }

    function readCommands(guild) {
        return {
            commands: commandList(),
            disabled: commandSettings.list(guild.id),
            protected: [...commandSettings.PROTECTED]
        };
    }

    function saveCommands(guild, body = {}) {
        if (!Array.isArray(body.disabled)) return { errors: ['Send the list of commands to turn off.'] };
        const known = new Set(commandList().map(c => c.name));
        commandSettings.replace(guild.id, body.disabled, known);
        return readCommands(guild);
    }

    // ---------------------------------------------------------------- AutoMod

    function readAutomod(guild) {
        const s = safetyStore.guild(guild.id);
        const rules = {};
        for (const [key, rule] of Object.entries(RULES)) {
            rules[key] = { label: rule.label, allowed: s[rule.max] - rule.extra, seconds: s[rule.win], timeout: s[rule.to] };
        }

        return {
            protection: !!s.protection,
            toggles: Object.fromEntries(AUTOMOD_TOGGLES.map(([key]) => [key, !!s[key]])),
            toggleInfo: AUTOMOD_TOGGLES.map(([key, label, text]) => ({ key, label, text })),
            rules,
            settings: { dupSimilarity: s.dupSimilarity, capsPercent: s.capsPercent, capsMinLetters: s.capsMinLetters, timeoutMinutes: s.timeoutMinutes },
            exemptRoleIds: [...s.exemptRoleIds],
            exemptChannelIds: [...s.exemptChannelIds],
            enforceChannelIds: [...s.enforceChannelIds],
            whitelistedDomains: [...s.whitelistedDomains],
            channelAllow: Object.entries(s.channelAllow).map(([channelId, types]) => ({ channelId, types: [...types] })),
            allowTypes: ALLOW_TYPES,
            presets: Object.keys(PRESETS)
        };
    }

    function saveAutomod(guild, body = {}, actor = null) {
        const errors = [];
        const next = {};

        if (body.preset !== undefined) {
            if (body.preset !== 'off' && !PRESETS[body.preset]) return { errors: ['Choose Off, Light, Standard or Strict.'] };
        }

        if (body.protection !== undefined) next.protection = !!body.protection;

        if (body.toggles && typeof body.toggles === 'object') {
            for (const [key] of AUTOMOD_TOGGLES) if (key in body.toggles) next[key] = !!body.toggles[key];
        }

        if (body.rules && typeof body.rules === 'object') {
            for (const [key, rule] of Object.entries(RULES)) {
                const input = body.rules[key];
                if (!input) continue;
                const allowed = int(input.allowed, 0, 1000);
                const seconds = int(input.seconds, 1, 86400);
                const timeout = int(input.timeout, 1, 2419200);
                if (allowed === null || seconds === null || timeout === null) {
                    errors.push(`${rule.label}: allowed must be 0 to 1000, the time 1 to 86400 seconds and the timeout 1 to 2419200 seconds.`);
                    continue;
                }
                next[rule.max] = allowed + rule.extra;
                next[rule.win] = seconds;
                next[rule.to] = timeout;
            }
        }

        const settings = body.settings || {};
        const numeric = [['dupSimilarity', 50, 100, 'Similarity'], ['capsPercent', 50, 100, 'Capital letters percent'], ['capsMinLetters', 1, 1000, 'Minimum letters'], ['timeoutMinutes', 1, 40320, 'Scam timeout minutes']];
        for (const [key, min, max, label] of numeric) {
            if (settings[key] === undefined) continue;
            const value = int(settings[key], min, max);
            if (value === null) errors.push(`${label} must be from ${min} to ${max}.`); else next[key] = value;
        }

        if (body.exemptRoleIds !== undefined) {
            const ids = idList(body.exemptRoleIds);
            if (ids.length > 50 || ids.some(id => !guild.roles.cache.has(id))) errors.push('Pick up to 50 exempt roles from this server.');
            else next.exemptRoleIds = ids;
        }
        for (const [key, label] of [['exemptChannelIds', 'exempt'], ['enforceChannelIds', 'AutoMod only']]) {
            if (body[key] === undefined) continue;
            const ids = idList(body[key]);
            if (ids.length > 100 || ids.some(id => !hasChannel(guild, id))) errors.push(`Pick ${label} channels from this server.`);
            else next[key] = ids;
        }

        if (body.whitelistedDomains !== undefined) {
            const domains = [...new Set(idList(body.whitelistedDomains).map(d => d.toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '')))];
            if (domains.length > 100 || domains.some(d => !DOMAIN.test(d))) errors.push('Allowed domains must look like youtube.com (up to 100).');
            else next.whitelistedDomains = domains;
        }

        if (body.channelAllow !== undefined) {
            const map = {};
            for (const row of Array.isArray(body.channelAllow) ? body.channelAllow : []) {
                const channelId = String(row?.channelId ?? '');
                const types = idList(row?.types);
                if (!hasChannel(guild, channelId) || types.some(t => !ALLOW_TYPES.includes(t))) { errors.push('Each channel allowance needs a channel from this server and valid types.'); break; }
                if (types.length) map[channelId] = types;
            }
            next.channelAllow = map;
        }

        if (errors.length) return { errors };

        const s = safetyStore.guild(guild.id);

        if (body.preset !== undefined) {
            if (body.preset === 'off') s.protection = false;
            else {
                for (const key of AUTOMOD_KEYS) s[key] = PRESETS[body.preset].includes(key);
                s.protection = true;
            }
        }
        Object.assign(s, next);
        safetyStore.save();
        tell(guild, 'AutoMod settings changed', actor);

        return { automod: readAutomod(guild) };
    }

    // ---------------------------------------------------------------- anti-raid and anti-nuke

    function readRaid(guild, actorId = null) {
        const s = safetyStore.guild(guild.id);
        return {
            antiRaid: !!s.antiRaid,
            raidPauseInvites: !!s.raidPauseInvites,
            raidAutoLockdown: !!s.raidAutoLockdown,
            raidJoins: s.raidJoins,
            raidWindowSec: s.raidWindowSec ?? s.raidWindow ?? 10,
            raidModeMinutes: s.raidModeMinutes,
            raidTimeoutMinutes: s.raidTimeoutMinutes,
            raidAction: s.raidAction,
            minAccountAgeDays: s.minAccountAgeDays,
            nuke: {
                canEdit: !!actorId && actorId === guild.ownerId,
                antiNuke: !!s.antiNuke,
                antiBotAdd: !!s.antiBotAdd,
                antiDangerousPerms: !!s.antiDangerousPerms,
                nukeLimit: s.nukeLimit,
                nukeWindowSec: s.nukeWindowSec,
                nukePunishment: s.nukePunishment,
                trustedIds: [...s.trustedIds]
            }
        };
    }

    function saveRaid(guild, body = {}, actor = null) {
        const errors = [];
        const next = {};

        for (const key of ['antiRaid', 'raidPauseInvites', 'raidAutoLockdown']) if (body[key] !== undefined) next[key] = !!body[key];

        for (const [key, min, max, label] of [
            ['raidJoins', 2, 1000, 'Joins that trigger raid mode'], ['raidWindowSec', 1, 3600, 'Raid window'],
            ['raidModeMinutes', 1, 1440, 'Raid mode length'], ['raidTimeoutMinutes', 1, 40320, 'Joiner timeout'], ['minAccountAgeDays', 0, 365, 'Minimum account age']
        ]) {
            if (body[key] === undefined) continue;
            const value = int(body[key], min, max);
            if (value === null) errors.push(`${label} must be from ${min} to ${max}.`); else next[key] = value;
        }
        if (body.raidAction !== undefined) {
            if (!RAID_ACTIONS.includes(body.raidAction)) errors.push('Choose timeout, kick or ban.'); else next.raidAction = body.raidAction;
        }
        if (errors.length) return { errors };

        Object.assign(safetyStore.guild(guild.id), next);
        safetyStore.save();
        tell(guild, 'Anti-raid settings changed', actor);
        return { raid: readRaid(guild) };
    }

    /** Only the server owner may change these, so a hacked admin cannot switch the protection off. */
    function saveNuke(guild, body = {}, actorId = null, actor = null) {
        if (!actorId || actorId !== guild.ownerId) return { errors: ['Only the server owner can change anti-nuke settings.'] };

        const errors = [];
        const next = {};
        for (const key of ['antiNuke', 'antiBotAdd', 'antiDangerousPerms']) if (body[key] !== undefined) next[key] = !!body[key];
        for (const [key, min, max, label] of [['nukeLimit', 1, 100, 'Actions allowed'], ['nukeWindowSec', 1, 600, 'Window']]) {
            if (body[key] === undefined) continue;
            const value = int(body[key], min, max);
            if (value === null) errors.push(`${label} must be from ${min} to ${max}.`); else next[key] = value;
        }
        if (body.nukePunishment !== undefined) {
            if (!NUKE_ACTIONS.includes(body.nukePunishment)) errors.push('Choose strip roles, kick or ban.'); else next.nukePunishment = body.nukePunishment;
        }
        if (body.trustedIds !== undefined) {
            const ids = idList(body.trustedIds);
            if (ids.length > 25 || ids.some(id => !SNOWFLAKE.test(id))) errors.push('Trusted members are user IDs. Add up to 25.');
            else next.trustedIds = ids;
        }
        if (errors.length) return { errors };

        Object.assign(safetyStore.guild(guild.id), next);
        safetyStore.save();
        tell(guild, 'Anti-nuke settings changed', actor);
        return { raid: readRaid(guild, actorId) };
    }

    // ---------------------------------------------------------------- logs

    function readLogs(guild) {
        const s = safetyStore.guild(guild.id);
        return {
            modLogChannelId: db.guild(guild.id).log_channel_id || '',
            logChannelId: s.logChannelId || '',
            eventLogChannelId: s.eventLogChannelId || '',
            logJoins: !!s.logJoins,
            logLeaves: !!s.logLeaves,
            logMessages: !!s.logMessages,
            logRoles: !!s.logRoles
        };
    }

    function saveLogs(guild, body = {}, actor = null) {
        const errors = [];
        const s = safetyStore.guild(guild.id);

        for (const [key, label] of [['modLogChannelId', 'Moderation log'], ['logChannelId', 'Protection log'], ['eventLogChannelId', 'Event log']]) {
            const id = String(body[key] ?? '').trim();
            if (body[key] !== undefined && id && !hasChannel(guild, id, TEXT)) errors.push(`${label}: pick a text channel from this server.`);
        }
        if (errors.length) return { errors };

        if (body.modLogChannelId !== undefined) db.setGuild(guild.id, 'log_channel_id', String(body.modLogChannelId).trim() || null);
        if (body.logChannelId !== undefined) s.logChannelId = String(body.logChannelId).trim() || null;
        if (body.eventLogChannelId !== undefined) s.eventLogChannelId = String(body.eventLogChannelId).trim() || null;
        for (const key of ['logJoins', 'logLeaves', 'logMessages', 'logRoles']) if (body[key] !== undefined) s[key] = !!body[key];
        safetyStore.save();
        tell(guild, 'Log settings changed', actor);

        return { logs: readLogs(guild) };
    }

    // ---------------------------------------------------------------- honeypot

    function readHoneypot(guild) {
        const s = safetyStore.guild(guild.id);
        return {
            channelIds: [...s.honeypotChannelIds],
            action: s.honeypotAction,
            timeoutHours: s.honeypotTimeoutHours,
            plainText: s.honeypotPlainText,
            purgeMinutes: s.honeypotPurgeMinutes,
            banDeleteDays: s.honeypotBanDeleteDays,
            banDays: s.honeypotBanDays,
            dm: !!s.honeypotDm,
            dmNote: s.honeypotDmNote || '',
            logChannelId: s.honeypotLogChannelId || '',
            appealChannelId: s.honeypotAppealChannelId || '',
            invite: s.honeypotInvite ? { url: s.honeypotInvite.url, expiresAt: s.honeypotInvite.expiresAt || null, maxUses: s.honeypotInvite.maxUses || 0 } : null
        };
    }

    function saveHoneypot(guild, body = {}, actor = null) {
        const errors = [];
        const next = {};

        if (body.action !== undefined) {
            if (!HONEYPOT_ACTIONS.includes(body.action)) errors.push('Choose what happens to a member who triggers the honeypot.'); else next.honeypotAction = body.action;
        }
        if (body.plainText !== undefined) {
            if (!HONEYPOT_PLAIN.includes(body.plainText)) errors.push('Choose how plain text is treated.'); else next.honeypotPlainText = body.plainText;
        }
        for (const [key, target, min, max, label] of [
            ['timeoutHours', 'honeypotTimeoutHours', 1, 672, 'Timeout hours'], ['purgeMinutes', 'honeypotPurgeMinutes', 0, 1440, 'Cleanup minutes'],
            ['banDeleteDays', 'honeypotBanDeleteDays', 0, 7, 'Days of messages removed by a ban'], ['banDays', 'honeypotBanDays', 0, 365, 'Ban length in days']
        ]) {
            if (body[key] === undefined) continue;
            const value = int(body[key], min, max);
            if (value === null) errors.push(`${label} must be from ${min} to ${max}.`); else next[target] = value;
        }
        if (body.dm !== undefined) next.honeypotDm = !!body.dm;
        if (body.dmNote !== undefined) {
            const note = String(body.dmNote).trim();
            if (note.length > 300) errors.push('The note in the DM can be at most 300 characters.'); else next.honeypotDmNote = note;
        }
        for (const [key, target, label] of [['logChannelId', 'honeypotLogChannelId', 'Honeypot log'], ['appealChannelId', 'honeypotAppealChannelId', 'Appeals channel']]) {
            if (body[key] === undefined) continue;
            const id = String(body[key]).trim();
            if (id && !hasChannel(guild, id, TEXT)) errors.push(`${label}: pick a text channel from this server.`); else next[target] = id || null;
        }
        if (errors.length) return { errors };

        Object.assign(safetyStore.guild(guild.id), next);
        safetyStore.save();
        tell(guild, 'Honeypot settings changed', actor);
        return { honeypot: readHoneypot(guild) };
    }

    /** Makes a channel a honeypot and posts the panel in it, like /safety honeypot setup. */
    async function addHoneypot(guild, body = {}) {
        const channelId = String(body.channelId ?? '').trim();
        if (!hasChannel(guild, channelId, TEXT)) return { errors: ['Pick a text channel from this server.'] };

        const s = safetyStore.guild(guild.id);
        if (!s.honeypotChannelIds.includes(channelId)) {
            if (s.honeypotChannelIds.length >= 10) return { errors: ['A server can have up to 10 honeypot channels.'] };
            s.honeypotChannelIds.push(channelId);
        }
        safetyStore.save();

        try {
            const { buildPanel } = require('../safety/src/modules/honeypot/ui');
            const { pinPanel } = require('../safety/src/modules/honeypot/pin');
            const channel = channelOf(guild, channelId);
            const sent = await channel.send(buildPanel(s, guild.name || 'this server'));
            s.honeypotPanels = { ...(s.honeypotPanels ?? {}), [channelId]: sent.id };
            safetyStore.save();
            await pinPanel(sent).catch(() => {});
        } catch {
            return { errors: ['Oscar could not post the honeypot panel there. Give it View Channel and Send Messages in that channel.'], honeypot: readHoneypot(guild) };
        }

        return { honeypot: readHoneypot(guild) };
    }

    function removeHoneypot(guild, body = {}) {
        const channelId = String(body.channelId ?? '').trim();
        const s = safetyStore.guild(guild.id);
        if (!s.honeypotChannelIds.includes(channelId)) return { errors: ['That channel is not a honeypot.'] };
        s.honeypotChannelIds = s.honeypotChannelIds.filter(id => id !== channelId);
        safetyStore.save();
        return { honeypot: readHoneypot(guild) };
    }

    // ---------------------------------------------------------------- autoresponder

    const readAutoresponder = guild => ({
        on: autoResponder.isOn(guild.id),
        rules: autoResponder.list(guild.id),
        limits: { max: autoResponder.MAX_PER_GUILD, trigger: autoResponder.MAX_TRIGGER, response: autoResponder.MAX_RESPONSE, channels: autoResponder.MAX_CHANNELS },
        matchTypes: autoResponder.MATCH_TYPES
    });

    function saveAutoresponder(guild, body = {}) {
        if (body.on !== undefined && body.rule === undefined) {
            autoResponder.setOn(guild.id, !!body.on);
            return { autoresponder: readAutoresponder(guild) };
        }
        const id = body.id === undefined || body.id === null ? null : Number(body.id);
        const result = autoResponder.save(guild.id, body.rule || {}, id, guild);
        return result.errors ? result : { autoresponder: readAutoresponder(guild) };
    }

    function deleteAutoresponder(guild, body = {}) {
        if (!autoResponder.removeById(guild.id, Number(body.id))) return { errors: ['That reply no longer exists.'] };
        return { autoresponder: readAutoresponder(guild) };
    }

    // ---------------------------------------------------------------- auto messages

    function timezones() {
        try { return Intl.supportedValuesOf('timeZone'); } catch { return ['UTC']; }
    }

    const readAutoMessages = guild => ({
        messages: autoMessages.list(guild.id),
        limits: { max: autoMessages.MAX_PER_GUILD, texts: autoMessages.MAX_TEXTS, text: autoMessages.MAX_TEXT, minInterval: autoMessages.MIN_INTERVAL_MINUTES, times: autoMessages.MAX_TIMES },
        timezones: timezones(),
        now: Date.now()
    });

    function saveAutoMessage(guild, body = {}) {
        const id = body.id === undefined || body.id === null ? null : Number(body.id);
        const result = id
            ? autoMessages.update(guild.id, id, body.message || {}, { guild })
            : autoMessages.create(guild.id, body.message || {}, { guild });
        return result.errors ? result : { automessage: readAutoMessages(guild) };
    }

    function toggleAutoMessage(guild, body = {}) {
        if (!autoMessages.setEnabled(guild.id, Number(body.id), !!body.on)) return { errors: ['That auto message no longer exists.'] };
        return { automessage: readAutoMessages(guild) };
    }

    function deleteAutoMessage(guild, body = {}) {
        if (!autoMessages.remove(guild.id, Number(body.id))) return { errors: ['That auto message no longer exists.'] };
        return { automessage: readAutoMessages(guild) };
    }

    async function postAutoMessage(guild, body = {}) {
        const result = await autoMessages.postNow(client, guild.id, Number(body.id));
        return result.ok ? { ok: true, automessage: readAutoMessages(guild) } : { errors: [result.error] };
    }

    // ---------------------------------------------------------------- levels

    function readLevels(guild) {
        const cfg = leveling.getConfig(guild.id);
        return {
            on: !!db.guild(guild.id).xp_enabled,
            announce: cfg.announce,
            channelId: cfg.channel_id || '',
            message: cfg.message || '',
            defaultMessage: leveling.DEFAULT_MESSAGE,
            xpMin: cfg.xp_min,
            xpMax: cfg.xp_max,
            cooldown: cfg.cooldown,
            keepRoles: !!cfg.keep_roles,
            voiceXp: !!cfg.voice_xp,
            voiceXpRate: cfg.voice_xp_rate,
            rewards: leveling.rewards(guild.id).map(r => ({ level: r.level, roleId: r.role_id })),
            starboardChannelId: db.guild(guild.id).starboard_channel_id || '',
            starboardThreshold: db.guild(guild.id).starboard_threshold || 3,
            publicLeaderboard: leaderboardOn(guild),
            leaderboardPath: `/dashboard/leaderboard/${guild.id}`
        };
    }

    function saveLevels(guild, body = {}) {
        const errors = [];
        const patch = {};

        if (body.announce !== undefined) {
            if (!ANNOUNCE.includes(body.announce)) errors.push('Choose where level-ups are announced.'); else patch.announce = body.announce;
        }
        if (body.channelId !== undefined) {
            const id = String(body.channelId).trim();
            if (id && !hasChannel(guild, id, TEXT)) errors.push('Pick a text channel from this server for level-ups.'); else patch.channel_id = id || null;
        }
        if (body.message !== undefined) {
            const text = String(body.message).trim();
            if (text.length > 200) errors.push('The level-up message can be at most 200 characters.'); else patch.message = text || null;
        }
        const min = body.xpMin !== undefined ? int(body.xpMin, 1, 100) : undefined;
        const max = body.xpMax !== undefined ? int(body.xpMax, 1, 100) : undefined;
        if (min === null || max === null) errors.push('XP per message must be from 1 to 100.');
        if (min !== undefined && min !== null) patch.xp_min = min;
        if (max !== undefined && max !== null) patch.xp_max = max;
        const lo = patch.xp_min ?? leveling.getConfig(guild.id).xp_min;
        const hi = patch.xp_max ?? leveling.getConfig(guild.id).xp_max;
        if (lo > hi) errors.push('The least XP cannot be more than the most XP.');
        if (body.cooldown !== undefined) {
            const value = int(body.cooldown, 0, 3600);
            if (value === null) errors.push('The cooldown must be from 0 to 3600 seconds.'); else patch.cooldown = value;
        }
        if (body.voiceXpRate !== undefined) {
            const value = int(body.voiceXpRate, 1, 100);
            if (value === null) errors.push('Voice XP per minute must be from 1 to 100.'); else patch.voice_xp_rate = value;
        }
        if (body.keepRoles !== undefined) patch.keep_roles = body.keepRoles ? 1 : 0;
        if (body.voiceXp !== undefined) patch.voice_xp = body.voiceXp ? 1 : 0;

        let rewards = null;
        if (body.rewards !== undefined) {
            rewards = [];
            for (const row of Array.isArray(body.rewards) ? body.rewards : []) {
                const level = int(row?.level, 1, 500);
                const roleId = String(row?.roleId ?? '');
                if (level === null || !guild.roles.cache.has(roleId)) { errors.push('Each reward needs a level from 1 to 500 and a role from this server.'); break; }
                rewards.push({ level, roleId });
            }
            if (new Set(rewards.map(r => r.level)).size !== rewards.length) errors.push('Each level can only give one role.');
            if (rewards.length > 50) errors.push('Add at most 50 level rewards.');
        }

        const settings = {};
        if (body.publicLeaderboard !== undefined) setLeaderboard(guild, !!body.publicLeaderboard);
        if (body.on !== undefined) settings.xp_enabled = body.on ? 1 : 0;
        if (body.starboardChannelId !== undefined) {
            const id = String(body.starboardChannelId).trim();
            if (id && !hasChannel(guild, id, TEXT)) errors.push('Pick a text channel from this server for the starboard.'); else settings.starboard_channel_id = id || null;
        }
        if (body.starboardThreshold !== undefined) {
            const value = int(body.starboardThreshold, 1, 100);
            if (value === null) errors.push('Stars needed must be from 1 to 100.'); else settings.starboard_threshold = value;
        }
        if (errors.length) return { errors };

        if (Object.keys(patch).length) leveling.setConfig(guild.id, patch);
        for (const [key, value] of Object.entries(settings)) db.setGuild(guild.id, key, value);
        if (rewards) {
            const keep = new Set(rewards.map(r => r.level));
            for (const old of leveling.rewards(guild.id)) if (!keep.has(old.level)) leveling.removeReward(guild.id, old.level);
            for (const row of rewards) leveling.addReward(guild.id, row.level, row.roleId);
        }

        return { levels: readLevels(guild) };
    }

    // ---------------------------------------------------------------- tags

    function tagList(guild) {
        return db.db.prepare('SELECT name, content, uses FROM tags WHERE guild_id=? ORDER BY name').all(guild.id);
    }

    const readTags = guild => ({ tags: tagList(guild), limits: { max: 100, content: 1800 } });

    function saveTag(guild, body = {}, actorId = null) {
        const name = String(body.name ?? '').trim().toLowerCase();
        const content = String(body.content ?? '').trim();
        const original = body.original ? String(body.original).trim().toLowerCase() : null;

        if (!TAG_NAME.test(name)) return { errors: ['A tag name uses lowercase letters, numbers, - and _ (up to 32).'] };
        if (!content || content.length > 1800) return { errors: ['Write the tag text, up to 1800 characters.'] };

        const taken = db.db.prepare('SELECT 1 FROM tags WHERE guild_id=? AND name=?').get(guild.id, name);
        if (original && original !== name) {
            if (taken) return { errors: ['Another tag already uses that name.'] };
            const renamed = db.db.prepare('UPDATE tags SET name=?, content=? WHERE guild_id=? AND name=?').run(name, content, guild.id, original).changes;
            if (!renamed) return { errors: ['That tag no longer exists.'] };
        } else if (taken) {
            db.db.prepare('UPDATE tags SET content=? WHERE guild_id=? AND name=?').run(content, guild.id, name);
        } else {
            if (tagList(guild).length >= 100) return { errors: ['A server can have up to 100 tags.'] };
            db.db.prepare('INSERT INTO tags(guild_id, name, content, author_id) VALUES(?,?,?,?)').run(guild.id, name, content, actorId || 'dashboard');
        }

        return readTags(guild);
    }

    function deleteTag(guild, body = {}) {
        const gone = db.db.prepare('DELETE FROM tags WHERE guild_id=? AND name=?').run(guild.id, String(body.name ?? '').toLowerCase()).changes > 0;
        return gone ? readTags(guild) : { errors: ['That tag no longer exists.'] };
    }

    // ---------------------------------------------------------------- sticky

    const readSticky = guild => ({
        stickies: sticky.list(guild.id).map(r => ({ channelId: r.channel_id, content: r.content })),
        limits: { max: sticky.MAX_PER_GUILD, content: sticky.MAX_LENGTH }
    });

    function saveSticky(guild, body = {}, actorId = null) {
        const channelId = String(body.channelId ?? '').trim();
        const content = String(body.content ?? '').trim();
        if (!hasChannel(guild, channelId, TEXT)) return { errors: ['Pick a text channel from this server.'] };
        if (!content || content.length > sticky.MAX_LENGTH) return { errors: [`Write the message, up to ${sticky.MAX_LENGTH} characters.`] };
        if (sticky.set(guild.id, channelId, content, actorId || 'dashboard') === 'full') return { errors: [`A server can have up to ${sticky.MAX_PER_GUILD} sticky messages.`] };
        return readSticky(guild);
    }

    function deleteSticky(guild, body = {}) {
        const row = sticky.get(String(body.channelId ?? ''));
        if (!row || row.guild_id !== guild.id) return { errors: ['That sticky message no longer exists.'] };
        sticky.remove(row.channel_id);
        return readSticky(guild);
    }


    // ---------------------------------------------------------------- message designs

    function readDesigns(guild) {
        const out = {};
        for (const kind of designs.KINDS) {
            const saved = designs.exists(guild.id, kind);
            let design = designs.get(guild.id, kind);
            // A server that only ever used the old one-line level-up message keeps its words.
            if (kind === 'levelup' && !saved) {
                const legacy = leveling.getConfig(guild.id).message;
                if (legacy) design = { ...design, description: legacy };
            }
            out[kind] = { design, saved, defaults: designs.DEFAULTS[kind] };
        }
        return {
            designs: out,
            limits: designs.LIMITS,
            rowDefs: { welcome: cardRows.ROWS.welcome, goodbye: cardRows.ROWS.goodbye },
            placeholders: {
                welcome: ['{user}', '{username}', '{userid}', '{server}', '{membercount}'],
                goodbye: ['{user}', '{username}', '{userid}', '{server}', '{membercount}', '{duration}', '{reason}', '{moderator}'],
                levelup: ['{user}', '{username}', '{userid}', '{server}', '{level}']
            }
        };
    }

    function saveDesign(guild, body = {}, actor = null) {
        const result = designs.save(guild.id, String(body.kind || ''), body.design || {});
        if (result.errors) return result;
        tell(guild, `${body.kind} message design changed`, actor);
        return readDesigns(guild);
    }

    function resetDesign(guild, body = {}) {
        if (!designs.KINDS.includes(body.kind)) return { errors: ['Unknown message.'] };
        designs.reset(guild.id, body.kind);
        return readDesigns(guild);
    }

    // ---------------------------------------------------------------- embeds and role menus

    const readEmbeds = guild => ({ posts: panels.listEmbeds(guild.id), limits: { max: panels.MAX_EMBEDS, fields: panels.MAX_FIELDS, links: panels.MAX_LINKS } });

    async function postEmbed(guild, body = {}) {
        const result = await panels.postEmbed(guild, body);
        return result.errors ? result : { posts: result.posts, ...readEmbeds(guild) };
    }

    async function editEmbed(guild, body = {}) {
        const result = await panels.editEmbed(guild, Number(body.id), body);
        return result.errors ? result : readEmbeds(guild);
    }

    async function deleteEmbed(guild, body = {}) {
        const result = await panels.deleteEmbed(guild, Number(body.id), { deleteMessage: body.deleteMessage !== false });
        return result.errors ? result : readEmbeds(guild);
    }

    const readMenus = guild => ({ menus: panels.listMenus(guild), limits: { max: panels.MAX_MENUS, roles: panels.MAX_MENU_ROLES } });

    async function postMenu(guild, body = {}) {
        const result = await panels.postMenu(guild, body);
        return result.errors ? result : readMenus(guild);
    }

    async function editMenu(guild, body = {}) {
        const result = await panels.editMenu(guild, body.messageId, body);
        return result.errors ? result : readMenus(guild);
    }

    async function deleteMenu(guild, body = {}) {
        const result = await panels.deleteMenu(guild, body.messageId);
        return result.errors ? result : readMenus(guild);
    }

    // ---------------------------------------------------------------- public leaderboard

    const leaderboardOn = guild => featureSettings.isEnabled(guild.id, 'public-leaderboard', false);
    const setLeaderboard = (guild, on) => featureSettings.setEnabled(guild.id, 'public-leaderboard', !!on);

    const boardCache = new Map();

    /** The top members, for the public page. Cached for a minute so a busy page costs nothing. */
    async function leaderboard(guild, now = Date.now()) {
        const cached = boardCache.get(guild.id);
        if (cached && now - cached.at < 60000) return cached.data;

        const rows = db.db.prepare('SELECT user_id, xp, level, messages FROM xp_users WHERE guild_id=? ORDER BY level DESC, xp DESC LIMIT 100').all(guild.id);
        const missing = rows.map(r => r.user_id).filter(id => !guild.members.cache.has(id));
        if (missing.length && typeof guild.members.fetch === 'function') {
            try { await guild.members.fetch({ user: missing.slice(0, 100) }); } catch { /* shown as a former member */ }
        }

        const data = {
            name: guild.name,
            icon: typeof guild.iconURL === 'function' ? guild.iconURL({ size: 128 }) : null,
            entries: rows.map((row, index) => {
                const member = guild.members.cache.get(row.user_id);
                return {
                    rank: index + 1,
                    name: member?.displayName || member?.user?.username || 'Former member',
                    avatar: member?.displayAvatarURL?.({ size: 64 }) || null,
                    level: row.level, xp: row.xp, need: db.requiredXP(row.level), messages: row.messages || 0
                };
            })
        };
        boardCache.set(guild.id, { at: now, data });
        if (boardCache.size > 200) boardCache.clear();
        return data;
    }

    return {
        RULES, PRESETS,
        modules, setModule,
        readCommands, saveCommands,
        readAutomod, saveAutomod,
        readRaid, saveRaid, saveNuke,
        readLogs, saveLogs,
        readHoneypot, saveHoneypot, addHoneypot, removeHoneypot,
        readAutoresponder, saveAutoresponder, deleteAutoresponder,
        readAutoMessages, saveAutoMessage, toggleAutoMessage, deleteAutoMessage, postAutoMessage,
        readLevels, saveLevels,
        readTags, saveTag, deleteTag,
        readSticky, saveSticky, deleteSticky,
        readDesigns, saveDesign, resetDesign,
        readEmbeds, postEmbed, editEmbed, deleteEmbed,
        readMenus, postMenu, editMenu, deleteMenu,
        leaderboard, leaderboardOn, setLeaderboard
    };
}

module.exports = { createExtraApi, RULES, PRESETS };
