'use strict';

// What the dashboard can read and change for one server. No HTTP in here, so it
// can be tested directly. Every channel and role the dashboard sends is checked
// against the server before anything is saved.

const { ChannelType } = require('discord.js');
const ticketConfig = require('../services/ticketConfig');
const ticketPanel = require('../utils/ticketPanel');
const serverNumbers = require('../services/serverNumbers');

const SNOWFLAKE = /^\d{17,20}$/;

// type decides how the value is checked; the browser decides how it looks.
const SETTINGS = Object.freeze({
    prefix: { type: 'text', max: 5, label: 'Prefix' },
    welcome_enabled: { type: 'boolean' },
    welcome_channel_id: { type: 'channel' },
    welcome_message: { type: 'text', max: 1000 },
    goodbye_enabled: { type: 'boolean' },
    goodbye_channel_id: { type: 'channel' },
    goodbye_message: { type: 'text', max: 1000 },
    log_channel_id: { type: 'channel' },
    automod_enabled: { type: 'boolean' },
    antispam_enabled: { type: 'boolean' },
    antiraid_enabled: { type: 'boolean' },
    xp_enabled: { type: 'boolean' },
    xp_cooldown: { type: 'seconds', min: 5, max: 3600, label: 'XP cooldown' },
    starboard_channel_id: { type: 'channel' },
    starboard_threshold: { type: 'integer', min: 1, max: 100, label: 'Stars needed' },
    staff_activity_enabled: { type: 'boolean' },
    daily_message_goal: { type: 'integer', min: 1, max: 1000000, label: 'Daily message goal' },
    staff_activity_role_ids: { type: 'roles' },
    ticket_staff_role_ids: { type: 'roles' },
    ticket_inactivity_hours: { type: 'integer', min: 0, max: 720, label: 'Inactivity hours' }
});

const TEXT_CHANNELS = [ChannelType.GuildText, ChannelType.GuildAnnouncement];

function createApi({ client, db, autorole = require('../services/autorole'), badWords = require('../services/badWords'), warnActions = require('../services/warnActions') }) {
    function guildOf(guildId) {
        return client.guilds.cache.get(guildId) || null;
    }

    function listValues(collection) {
        return typeof collection?.values === 'function' ? [...collection.values()] : [];
    }

    function hasChannel(guild, id, types) {
        const channel = guild.channels.cache.get(id);
        return !!channel && (!types || types.includes(channel.type));
    }

    // Channels and roles for the pickers.
    function meta(guild) {
        const channels = listValues(guild.channels.cache);
        const roles = listValues(guild.roles.cache).filter(r => r.id !== guild.id);
        return {
            id: guild.id,
            name: guild.name,
            icon: guild.iconURL?.({ size: 128, extension: 'png' }) || null,
            memberCount: guild.memberCount ?? null,
            channels: channels.filter(c => TEXT_CHANNELS.includes(c.type))
                .sort((a, b) => (a.rawPosition ?? 0) - (b.rawPosition ?? 0))
                .map(c => ({ id: c.id, name: c.name })),
            voiceChannels: channels.filter(c => c.type === ChannelType.GuildVoice || c.type === ChannelType.GuildStageVoice)
                .sort((a, b) => (a.rawPosition ?? 0) - (b.rawPosition ?? 0))
                .map(c => ({ id: c.id, name: c.name })),
            categories: channels.filter(c => c.type === ChannelType.GuildCategory)
                .sort((a, b) => (a.rawPosition ?? 0) - (b.rawPosition ?? 0))
                .map(c => ({ id: c.id, name: c.name })),
            roles: roles.sort((a, b) => (b.position ?? 0) - (a.position ?? 0))
                .map(r => ({ id: r.id, name: r.name, color: r.hexColor && r.hexColor !== '#000000' ? r.hexColor : null, managed: !!r.managed }))
        };
    }

    // SETTINGS

    function readSettings(guildId) {
        const row = db.guild(guildId);
        const out = {};
        for (const [key, rule] of Object.entries(SETTINGS)) {
            let value = row[key];
            if (rule.type === 'boolean') value = !!value;
            else if (rule.type === 'seconds') value = Math.round(Number(value || 60000) / 1000);
            else if (rule.type === 'roles') value = String(value || '').split(',').filter(Boolean);
            else if (rule.type === 'channel') value = value || '';
            else if (value === null || value === undefined) value = rule.type === 'integer' ? '' : '';
            out[key] = value;
        }
        return out;
    }

    function checkSetting(guild, key, raw) {
        const rule = SETTINGS[key];
        if (!rule) return { error: 'Unknown setting.' };
        const label = rule.label || key.replace(/_/g, ' ');
        switch (rule.type) {
            case 'boolean': return { value: raw === true || raw === 1 || raw === '1' || raw === 'true' ? 1 : 0 };
            case 'channel': {
                const id = String(raw ?? '').trim();
                if (!id) return { value: null };
                return SNOWFLAKE.test(id) && hasChannel(guild, id, TEXT_CHANNELS) ? { value: id } : { error: `${label}: pick a text channel from this server.` };
            }
            case 'roles': {
                const ids = [...new Set((Array.isArray(raw) ? raw : String(raw ?? '').split(/[\s,]+/)).map(String).filter(Boolean))];
                if (ids.length > 30) return { error: `${label}: choose up to 30 roles.` };
                if (ids.some(id => !SNOWFLAKE.test(id) || !guild.roles.cache.has(id))) return { error: `${label}: pick roles from this server.` };
                return { value: ids.join(',') };
            }
            case 'integer':
            case 'seconds': {
                const n = Number(raw);
                if (!Number.isInteger(n) || n < rule.min || n > rule.max) return { error: `${label} must be a whole number from ${rule.min} to ${rule.max}.` };
                return { value: rule.type === 'seconds' ? n * 1000 : n };
            }
            default: {
                const text = String(raw ?? '').trim();
                if (text.length > rule.max) return { error: `${label} can be at most ${rule.max} characters.` };
                return { value: key.endsWith('_message') && !text ? null : text };
            }
        }
    }

    /** Saves any of the SETTINGS keys in the body. Nothing is saved if one of them is wrong. */
    function saveSettings(guild, body = {}) {
        const updates = [];
        const errors = [];
        for (const key of Object.keys(body)) {
            if (!SETTINGS[key]) continue;
            const result = checkSetting(guild, key, body[key]);
            if (result.error) errors.push(result.error); else updates.push([key, result.value]);
        }
        if (errors.length) return { errors };
        for (const [key, value] of updates) db.setGuild(guild.id, key, value);
        return { settings: readSettings(guild.id) };
    }

    // AUTO ROLES, BAD WORDS, WARN ACTIONS

    function readAutoroles(guildId) {
        const rows = autorole.list(guildId);
        return {
            member: rows.filter(r => r.target === 'member').map(r => r.role_id),
            bot: rows.filter(r => r.target === 'bot').map(r => r.role_id),
            max: autorole.MAX_PER_TARGET
        };
    }

    function saveAutoroles(guild, body = {}) {
        const next = {};
        for (const target of ['member', 'bot']) {
            if (!Array.isArray(body[target])) continue;
            const ids = [...new Set(body[target].map(String))];
            if (ids.length > autorole.MAX_PER_TARGET) return { errors: [`Choose at most ${autorole.MAX_PER_TARGET} roles for ${target === 'bot' ? 'bots' : 'members'}.`] };
            if (ids.some(id => !guild.roles.cache.has(id))) return { errors: ['Pick roles from this server.'] };
            next[target] = ids;
        }
        for (const [target, ids] of Object.entries(next)) {
            autorole.clear(guild.id, target);
            for (const id of ids) autorole.add(guild.id, id, target);
        }
        return { autoroles: readAutoroles(guild.id) };
    }

    function saveBadWords(guild, body = {}) {
        const wanted = [...new Set((Array.isArray(body.words) ? body.words : []).map(w => String(w).trim().toLowerCase()).filter(Boolean))];
        if (wanted.some(w => w.length < 2 || w.length > 32)) return { errors: ['Each blocked word must be 2 to 32 characters.'] };
        if (wanted.length > 200) return { errors: ['Block at most 200 words.'] };
        const current = badWords.list(guild.id);
        for (const word of current) if (!wanted.includes(word)) badWords.remove(guild.id, word);
        for (const word of wanted) if (!current.includes(word)) badWords.add(guild.id, word);
        return { words: badWords.list(guild.id) };
    }

    function saveWarnActions(guild, body = {}) {
        const rows = Array.isArray(body.actions) ? body.actions : [];
        const clean = [];
        for (const row of rows) {
            const threshold = Number(row?.threshold);
            const action = String(row?.action ?? '');
            const minutes = action === 'timeout' ? Number(row?.minutes) : 0;
            if (!Number.isInteger(threshold) || threshold < 1 || threshold > 50) return { errors: ['Warnings must be a number from 1 to 50.'] };
            if (!warnActions.ACTIONS.includes(action)) return { errors: ['Choose timeout, kick or ban.'] };
            if (action === 'timeout' && (!Number.isInteger(minutes) || minutes < 1 || minutes > warnActions.MAX_TIMEOUT_MINUTES)) {
                return { errors: [`Timeout minutes must be from 1 to ${warnActions.MAX_TIMEOUT_MINUTES}.`] };
            }
            clean.push({ threshold, action, minutes });
        }
        if (new Set(clean.map(r => r.threshold)).size !== clean.length) return { errors: ['Each warning count can only have one action.'] };
        const keep = new Set(clean.map(r => r.threshold));
        for (const row of warnActions.list(guild.id)) if (!keep.has(row.threshold)) warnActions.remove(guild.id, row.threshold);
        for (const row of clean) warnActions.set(guild.id, row.threshold, row.action, row.minutes);
        return { actions: warnActions.list(guild.id) };
    }

    // TICKETS

    function checkTicketChannels(guild, patch) {
        for (const key of ['log_channel_id', 'transcript_channel_id']) {
            const id = String(patch[key] ?? '').trim();
            if (id && !hasChannel(guild, id, TEXT_CHANNELS)) return `Pick a text channel from this server for ${key === 'log_channel_id' ? 'ticket logs' : 'transcripts'}.`;
        }
        const category = String(patch.category_id ?? '').trim();
        if (category && !hasChannel(guild, category, [ChannelType.GuildCategory])) return 'Pick a Discord category from this server for new tickets.';
        return null;
    }

    function readTickets(guild) {
        const settings = ticketConfig.getSettings(guild.id);
        return {
            settings: {
                category_id: settings.category_id || '',
                log_channel_id: settings.log_channel_id || '',
                transcript_channel_id: settings.transcript_channel_id || '',
                max_open: settings.max_open,
                panel_style: settings.panel_style,
                panel_title: settings.panel_title,
                panel_description: settings.panel_description,
                panel_color: settings.panel_color,
                panel_image: settings.panel_image || '',
                panel_thumbnail: settings.panel_thumbnail || '',
                panel_button_label: settings.panel_button_label,
                welcome_message: settings.welcome_message,
                guidelines: settings.guidelines,
                panel_button_style: settings.panel_button_style,
                panel_button_emoji: settings.panel_button_emoji || '',
                panel_placeholder: settings.panel_placeholder,
                welcome_title: settings.welcome_title,
                welcome_image: settings.welcome_image || ''
            },
            panel: { channelId: settings.panel_channel_id || '', messageId: settings.panel_message_id || '' },
            serverNumber: serverNumbers.get(guild.id),
            staffRoleIds: readSettings(guild.id).ticket_staff_role_ids,
            inactivityHours: readSettings(guild.id).ticket_inactivity_hours,
            types: ticketConfig.listTypes(guild.id),
            limits: { maxTypes: ticketConfig.MAX_TYPES, maxQuestions: ticketConfig.MAX_QUESTIONS }
        };
    }

    function saveTicketSettings(guild, body = {}) {
        const problem = checkTicketChannels(guild, body);
        if (problem) return { errors: [problem] };
        const result = ticketConfig.updateSettings(guild.id, body);
        if (result.errors) return { errors: result.errors };
        // Staff roles and the inactivity timer live with the server's other settings.
        const shared = {};
        if (body.staffRoleIds !== undefined) shared.ticket_staff_role_ids = body.staffRoleIds;
        if (body.inactivityHours !== undefined) shared.ticket_inactivity_hours = body.inactivityHours;
        if (Object.keys(shared).length) {
            const saved = saveSettings(guild, shared);
            if (saved.errors) return { errors: saved.errors };
        }
        return { tickets: readTickets(guild) };
    }

    function saveTicketTypes(guild, body = {}) {
        const list = Array.isArray(body.types) ? body.types : null;
        if (!list) return { errors: ['Send a list of categories.'] };
        for (const type of list) {
            const id = String(type?.categoryId ?? '').trim();
            if (id && !hasChannel(guild, id, [ChannelType.GuildCategory])) return { errors: [`${type?.label || 'A category'}: pick a Discord category from this server.`] };
            if ((type?.staffRoleIds || []).some(r => !guild.roles.cache.has(String(r)))) return { errors: [`${type?.label || 'A category'}: pick staff roles from this server.`] };
        }
        const result = ticketConfig.saveTypes(guild.id, list);
        if (result.errors) return { errors: result.errors };
        return { tickets: readTickets(guild) };
    }

    function resetTicketTypes(guild) {
        ticketConfig.resetTypes(guild.id);
        return { tickets: readTickets(guild) };
    }

    async function postPanel(guild, body = {}) {
        const channelId = String(body.channelId ?? '').trim();
        if (!SNOWFLAKE.test(channelId)) return { errors: ['Pick the channel for the panel.'] };
        const result = await ticketPanel.publish(client, guild.id, channelId);
        if (!result.ok) return { errors: [result.error] };
        return { panel: { channelId: result.channelId, messageId: result.messageId }, updated: result.updated };
    }

    function overview(guild) {
        const s = readSettings(guild.id);
        const tickets = ticketConfig.getSettings(guild.id);
        return {
            modules: [
                { id: 'welcome', name: 'Welcome & goodbye', on: s.welcome_enabled || s.goodbye_enabled },
                { id: 'moderation', name: 'Moderation', on: s.automod_enabled || s.antispam_enabled || s.antiraid_enabled },
                { id: 'community', name: 'Levels & starboard', on: s.xp_enabled || !!s.starboard_channel_id },
                { id: 'staff', name: 'Staff activity', on: s.staff_activity_enabled },
                { id: 'tickets', name: 'Tickets', on: !!tickets.panel_message_id }
            ]
        };
    }

    return {
        SETTINGS, meta, overview,
        readSettings, saveSettings,
        readAutoroles, saveAutoroles,
        readBadWords: guildId => badWords.list(guildId),
        saveBadWords,
        readWarnActions: guildId => warnActions.list(guildId),
        saveWarnActions,
        readTickets, saveTicketSettings, saveTicketTypes, resetTicketTypes, postPanel,
        guildOf
    };
}

module.exports = { createApi, SETTINGS };
