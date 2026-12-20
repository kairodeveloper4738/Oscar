'use strict';

// Settings that used to be set by command only: the colour of Oscar's embeds,
// birthdays, suggestions, member feedback, dynamic voice channels, temporary
// text channels and invite rewards. Same checks as the commands, same storage.
//
// No HTTP in here. Every channel and role the browser sends is checked against
// the server before it is saved.

const { ChannelType } = require('discord.js');

const SNOWFLAKE = /^\d{17,20}$/;
const TEXT = [ChannelType.GuildText, ChannelType.GuildAnnouncement];
const VOICE = [ChannelType.GuildVoice, ChannelType.GuildStageVoice];
const CATEGORY = [ChannelType.GuildCategory];

const int = (value, min, max) => {
    const n = Number(value);
    return Number.isInteger(n) && n >= min && n <= max ? n : null;
};

function createToolsApi({
    client,
    db,
    theme = require('../services/theme'),
    birthdays = require('../services/birthdays'),
    suggestions = require('../services/suggestions'),
    feedback = require('../services/feedback'),
    voiceDb = require('../services/voiceDb'),
    tempChannels = require('../services/tempChannels'),
    invites = require('../services/invites')
}) {
    const channelOk = (guild, id, types) => {
        const channel = SNOWFLAKE.test(String(id ?? '')) ? guild.channels.cache.get(id) : null;
        return !!channel && (!types || types.includes(channel.type));
    };
    const roleOk = (guild, id) => SNOWFLAKE.test(String(id ?? '')) && guild.roles.cache.has(id) && id !== guild.id;
    const blank = value => String(value ?? '').trim();

    // A channel or role field: empty clears it, anything else must belong to this server.
    function pickChannel(guild, input, key, types, label, errors) {
        if (input[key] === undefined) return undefined;
        const id = blank(input[key]);
        if (!id) return null;
        if (!channelOk(guild, id, types)) { errors.push(`${label}: pick a channel from this server.`); return undefined; }
        return id;
    }
    function pickRole(guild, input, key, label, errors) {
        if (input[key] === undefined) return undefined;
        const id = blank(input[key]);
        if (!id) return null;
        if (!roleOk(guild, id)) { errors.push(`${label}: pick a role from this server.`); return undefined; }
        return id;
    }

    // ---------------------------------------------------------------- bot colour

    // The violet preset stays available by hex code, but is not offered as a swatch.
    const presets = () => Object.entries(theme.PRESETS).filter(([id]) => id !== 'violet').map(([id, value]) => ({ id, name: id[0].toUpperCase() + id.slice(1), hex: theme.toHex(value) }));

    function readAppearance(guild) {
        const color = theme.get(guild.id);
        return { color: theme.toHex(color), isDefault: color === theme.DEFAULT_COLOR, defaultColor: theme.toHex(theme.DEFAULT_COLOR), presets: presets() };
    }

    function saveAppearance(guild, body = {}) {
        if (body.reset) { theme.reset(guild.id); return { appearance: readAppearance(guild) }; }
        const value = theme.parseHex(blank(body.color));
        if (value === null || value === undefined) return { errors: ['Pick a colour like #D4AF37.'] };
        theme.set(guild.id, value);
        return { appearance: readAppearance(guild) };
    }

    // ---------------------------------------------------------------- birthdays

    function readBirthdays(guild) {
        const cfg = birthdays.getConfig(guild.id);
        return { channelId: cfg.channel_id || '', roleId: cfg.role_id || '', message: cfg.message || '', utcOffset: cfg.utc_offset ?? 0, defaultMessage: birthdays.DEFAULT_MESSAGE || 'Happy birthday {user}!' };
    }

    function saveBirthdays(guild, body = {}) {
        const errors = [];
        const patch = {};
        const channelId = pickChannel(guild, body, 'channelId', TEXT, 'Announcement channel', errors);
        const roleId = pickRole(guild, body, 'roleId', 'Birthday role', errors);
        if (channelId !== undefined) patch.channel_id = channelId;
        if (roleId !== undefined) {
            const role = roleId ? guild.roles.cache.get(roleId) : null;
            if (role && (role.managed || role.editable === false)) errors.push('Birthday role: Oscar cannot give that role. Move Oscar\'s role above it first.');
            else patch.role_id = roleId;
        }
        if (body.message !== undefined) {
            const message = blank(body.message);
            if (message.length > 300) errors.push('The message can be at most 300 characters.'); else patch.message = message || null;
        }
        if (body.utcOffset !== undefined) {
            const offset = int(body.utcOffset, -12, 14);
            if (offset === null) errors.push('The time zone offset must be a whole number from -12 to 14.'); else patch.utc_offset = offset;
        }
        if (errors.length) return { errors };
        birthdays.setConfig(guild.id, patch);
        return { birthdays: readBirthdays(guild) };
    }

    // ---------------------------------------------------------------- suggestions and feedback

    function readSuggestions(guild) {
        const f = feedback.settings(guild.id);
        return {
            suggestionChannelId: suggestions.getChannelId?.(guild.id) ?? db.db.prepare('SELECT channel_id FROM suggestion_config WHERE guild_id=?').get(guild.id)?.channel_id ?? '',
            feedback: {
                enabled: !!f.enabled, inboxChannelId: f.inbox_channel_id || '', pingRoleId: f.ping_role_id || '',
                welcomeDm: f.welcome_dm !== false, checkins: f.checkins !== false, exitSurvey: f.exit_survey !== false, retentionDays: f.retention_days
            }
        };
    }

    function saveSuggestions(guild, body = {}) {
        const errors = [];
        const channel = pickChannel(guild, body, 'suggestionChannelId', TEXT, 'Suggestions channel', errors);
        const input = body.feedback || {};
        const inbox = pickChannel(guild, input, 'inboxChannelId', TEXT, 'Feedback inbox', errors);
        const ping = pickRole(guild, input, 'pingRoleId', 'Feedback role', errors);
        let retention;
        if (input.retentionDays !== undefined) {
            retention = int(input.retentionDays, 30, 730);
            if (retention === null) errors.push('Keep feedback for 30 to 730 days.');
        }
        if (input.enabled && !(inbox || feedback.settings(guild.id).inbox_channel_id)) {
            if (inbox === undefined || inbox === null) errors.push('Choose the feedback inbox channel before turning feedback on.');
        }
        if (errors.length) return { errors };

        if (channel !== undefined) suggestions.setChannel(guild.id, channel);
        if (inbox !== undefined) feedback.setSetting(guild.id, 'inbox_channel_id', inbox);
        if (ping !== undefined) feedback.setSetting(guild.id, 'ping_role_id', ping);
        for (const [key, name] of [['enabled', 'enabled'], ['welcomeDm', 'welcome_dm'], ['checkins', 'checkins'], ['exitSurvey', 'exit_survey']]) {
            if (input[key] !== undefined) feedback.setSetting(guild.id, name, !!input[key]);
        }
        if (retention !== undefined) feedback.setSetting(guild.id, 'retention_days', retention);
        return { suggestions: readSuggestions(guild) };
    }

    // ---------------------------------------------------------------- voice rooms and temporary channels

    function readVoice(guild) {
        const v = voiceDb.getSettings(guild.id);
        const t = tempChannels.getConfig(guild.id);
        return {
            voice: {
                hubChannelId: v.hub_channel_id || '', creatorChannelIds: voiceDb.creatorChannels(guild.id), categoryId: v.category_id || '',
                moderatorRoleId: v.moderator_role_id || '', nameTemplate: v.name_template || '', defaultLimit: v.default_limit || 0,
                defaultLocked: !!v.default_locked, logChannelId: v.log_channel_id || ''
            },
            temp: {
                categoryId: t.category_id || '', moderatorRoleId: t.moderator_role_id || '', logChannelId: t.log_channel_id || '',
                types: String(t.types || '').split(',').filter(Boolean), maxPerMember: t.max_per_member, inactivityHours: t.inactivity_hours,
                lifetimeHours: t.lifetime_hours, privateDefault: !!t.private_default
            }
        };
    }

    function saveVoice(guild, body = {}) {
        const errors = [];
        const v = body.voice || {};
        const t = body.temp || {};
        const voicePatch = {};
        const tempPatch = {};

        const hub = pickChannel(guild, v, 'hubChannelId', VOICE, 'Join to create channel', errors);
        const category = pickChannel(guild, v, 'categoryId', CATEGORY, 'Voice category', errors);
        const mod = pickRole(guild, v, 'moderatorRoleId', 'Voice moderator role', errors);
        const log = pickChannel(guild, v, 'logChannelId', TEXT, 'Voice log', errors);
        if (hub !== undefined) voicePatch.hub_channel_id = hub;
        if (category !== undefined) voicePatch.category_id = category;
        if (mod !== undefined) voicePatch.moderator_role_id = mod;
        if (log !== undefined) voicePatch.log_channel_id = log;
        if (v.nameTemplate !== undefined) {
            const template = blank(v.nameTemplate);
            if (!template || template.length > 100) errors.push('The room name needs 1 to 100 characters. You can use {username} and {count}.'); else voicePatch.name_template = template;
        }
        if (v.defaultLimit !== undefined) {
            const limit = int(v.defaultLimit, 0, 99);
            if (limit === null) errors.push('The member limit must be from 0 (no limit) to 99.'); else voicePatch.default_limit = limit;
        }
        if (v.defaultLocked !== undefined) voicePatch.default_locked = v.defaultLocked ? 1 : 0;

        let creators;
        if (v.creatorChannelIds !== undefined) {
            creators = [...new Set((Array.isArray(v.creatorChannelIds) ? v.creatorChannelIds : []).map(String))];
            if (creators.length > 10 || creators.some(id => !channelOk(guild, id, VOICE))) errors.push('Extra creator channels must be voice channels of this server (up to 10).');
        }

        const tcat = pickChannel(guild, t, 'categoryId', CATEGORY, 'Temporary channel category', errors);
        const tmod = pickRole(guild, t, 'moderatorRoleId', 'Temporary channel moderator role', errors);
        const tlog = pickChannel(guild, t, 'logChannelId', TEXT, 'Temporary channel log', errors);
        if (tcat !== undefined) tempPatch.category_id = tcat;
        if (tmod !== undefined) tempPatch.moderator_role_id = tmod;
        if (tlog !== undefined) tempPatch.log_channel_id = tlog;
        if (t.types !== undefined) {
            const types = [...new Set((Array.isArray(t.types) ? t.types : []).map(String))];
            if (!types.length || types.some(x => !['text', 'forum', 'announcement'].includes(x))) errors.push('Choose at least one kind of temporary channel.'); else tempPatch.types = types.join(',');
        }
        for (const [key, target, min, max, label] of [['maxPerMember', 'max_per_member', 1, 5, 'Channels per member'], ['inactivityHours', 'inactivity_hours', 0, 720, 'Idle hours'], ['lifetimeHours', 'lifetime_hours', 0, 720, 'Lifetime hours']]) {
            if (t[key] === undefined) continue;
            const value = int(t[key], min, max);
            if (value === null) errors.push(`${label} must be from ${min} to ${max}.`); else tempPatch[target] = value;
        }
        if (t.privateDefault !== undefined) tempPatch.private_default = t.privateDefault ? 1 : 0;

        if (errors.length) return { errors };

        if (Object.keys(voicePatch).length) voiceDb.setSettings(guild.id, voicePatch);
        if (creators) {
            for (const id of voiceDb.creatorChannels(guild.id)) if (!creators.includes(id)) voiceDb.removeCreatorChannel(guild.id, id);
            for (const id of creators) voiceDb.addCreatorChannel(guild.id, id);
        }
        if (Object.keys(tempPatch).length) tempChannels.setConfig(guild.id, tempPatch);
        return readVoice(guild);
    }

    // ---------------------------------------------------------------- invite rewards

    const readInviteRewards = guild => ({ rewards: invites.listRewards(guild.id).map(r => ({ invites: r.invites, roleId: r.role_id })), max: 15 });

    function saveInviteRewards(guild, body = {}) {
        const rows = Array.isArray(body.rewards) ? body.rewards : null;
        if (!rows) return { errors: ['Send the list of rewards.'] };
        const wanted = [];
        for (const row of rows) {
            const count = int(row?.invites, 1, 10000);
            if (count === null || !roleOk(guild, String(row?.roleId ?? ''))) return { errors: ['Each reward needs a number of invites from 1 to 10000 and a role from this server.'] };
            const role = guild.roles.cache.get(row.roleId);
            if (role.managed || role.editable === false) return { errors: [`Oscar cannot give ${role.name}. Move Oscar's role above it first.`] };
            wanted.push({ invites: count, roleId: row.roleId });
        }
        if (new Set(wanted.map(w => w.invites)).size !== wanted.length) return { errors: ['Each number of invites can give one role.'] };
        if (wanted.length > 15) return { errors: ['Add at most 15 invite rewards.'] };

        for (const old of invites.listRewards(guild.id)) if (!wanted.some(w => w.invites === old.invites)) invites.removeReward(guild.id, old.invites);
        for (const w of wanted) invites.addReward(guild.id, w.invites, w.roleId);
        return readInviteRewards(guild);
    }

    return {
        readAppearance, saveAppearance, readBirthdays, saveBirthdays, readSuggestions, saveSuggestions,
        readVoice, saveVoice, readInviteRewards, saveInviteRewards
    };
}

module.exports = { createToolsApi };
