'use strict';

// AUTO RESPONSES
//
// When a message matches a trigger, Oscar answers with a saved reply.
// Matching is case-insensitive. Each trigger has a per-channel cooldown so
// it cannot be used to flood a channel.

const db = require('./database');
const featureSettings = require('./featureSettings');
const log = require('../utils/logger');

const MAX_PER_GUILD = 50;
const MAX_TRIGGER = 100;
const MAX_RESPONSE = 1000;
const MATCH_TYPES = ['contains', 'exact', 'startswith', 'word'];
const SNOWFLAKE = /^\d{17,20}$/;
const MAX_CHANNELS = 25;

// Columns added when replies became editable on the dashboard. Older servers keep
// working: every new column has a default that matches how replies always behaved.
const existing = new Set(db.db.prepare('PRAGMA table_info(auto_responses)').all().map(c => c.name));
for (const [name, ddl] of [
    ['enabled', 'INTEGER NOT NULL DEFAULT 1'],
    ['channel_ids', "TEXT NOT NULL DEFAULT ''"],
    ['reply_mode', 'INTEGER NOT NULL DEFAULT 1'],
    ['delete_trigger', 'INTEGER NOT NULL DEFAULT 0']
]) {
    if (!existing.has(name)) db.db.exec(`ALTER TABLE auto_responses ADD COLUMN ${name} ${ddl}`);
}

// guildId -> compiled rules. Read for every message, so kept in memory.
const cache = new Map();
const lastUsed = new Map();

function rulesFor(guildId) {
    let rules = cache.get(guildId);

    if (!rules) {
        rules = db.db.prepare('SELECT * FROM auto_responses WHERE guild_id=? ORDER BY id').all(guildId).map(row => ({
            ...row,
            channels: String(row.channel_ids || '').split(',').filter(Boolean),
            needle: row.trigger.toLowerCase(),
            wordRegex: row.match_type === 'word'
                ? new RegExp(`(^|[^\\p{L}\\p{N}_])${row.trigger.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}\\p{N}_])`, 'u')
                : null
        }));
        cache.set(guildId, rules);
    }

    return rules;
}

const list = guildId => rulesFor(guildId).map(({ id, trigger, response, match_type, cooldown, enabled, channels, reply_mode, delete_trigger }) => ({
    id, trigger, response, match_type, cooldown,
    enabled: !!enabled, channelIds: channels, reply: !!reply_mode, deleteTrigger: !!delete_trigger
}));

/** The whole feature can be switched off without losing the replies. */
const isOn = guildId => featureSettings.isEnabled(guildId, 'autoresponder', true);
const setOn = (guildId, on) => featureSettings.setEnabled(guildId, 'autoresponder', on);

/**
 * Creates a reply (no id) or changes one (with its id). Used by the dashboard.
 * Returns { rule } or { errors }.
 */
function save(guildId, input = {}, id = null, guild = null) {
    const errors = [];
    const trigger = String(input.trigger ?? '').trim();
    const response = String(input.response ?? '').trim();
    const matchType = input.matchType ?? 'contains';
    const cooldown = Number(input.cooldown ?? 10);
    const channelIds = [...new Set((Array.isArray(input.channelIds) ? input.channelIds : []).map(String))];

    if (!trigger) errors.push('Type the word or phrase to look for.');
    else if (trigger.length > MAX_TRIGGER) errors.push(`The trigger can be at most ${MAX_TRIGGER} characters.`);
    if (!response) errors.push('Write the reply.');
    else if (response.length > MAX_RESPONSE) errors.push(`The reply can be at most ${MAX_RESPONSE} characters.`);
    if (!MATCH_TYPES.includes(matchType)) errors.push('Choose how the trigger should match.');
    if (!Number.isInteger(cooldown) || cooldown < 0 || cooldown > 3600) errors.push('The cooldown must be from 0 to 3600 seconds.');
    if (channelIds.length > MAX_CHANNELS) errors.push(`Choose at most ${MAX_CHANNELS} channels.`);
    if (channelIds.some(c => !SNOWFLAKE.test(c) || (guild && !guild.channels?.cache?.has(c)))) errors.push('Pick channels from this server.');

    const rows = rulesFor(guildId);
    if (trigger && rows.some(r => r.needle === trigger.toLowerCase() && r.id !== id)) errors.push('Another reply already uses that trigger.');
    if (!id && rows.length >= MAX_PER_GUILD) errors.push(`A server can have up to ${MAX_PER_GUILD} automatic replies.`);
    if (id && !rows.some(r => r.id === id)) errors.push('That reply no longer exists.');
    if (errors.length) return { errors };

    const values = [trigger, response, matchType, cooldown, input.enabled === false ? 0 : 1, channelIds.join(','), input.reply === false ? 0 : 1, input.deleteTrigger ? 1 : 0];

    if (id) {
        db.db.prepare('UPDATE auto_responses SET trigger=?, response=?, match_type=?, cooldown=?, enabled=?, channel_ids=?, reply_mode=?, delete_trigger=? WHERE guild_id=? AND id=?')
            .run(...values, guildId, id);
    } else {
        db.db.prepare('INSERT INTO auto_responses(guild_id, trigger, response, match_type, cooldown, enabled, channel_ids, reply_mode, delete_trigger) VALUES(?,?,?,?,?,?,?,?,?)')
            .run(guildId, ...values);
    }

    cache.delete(guildId);
    return { rules: list(guildId) };
}

function removeById(guildId, id) {
    const changed = db.db.prepare('DELETE FROM auto_responses WHERE guild_id=? AND id=?').run(guildId, id).changes > 0;
    cache.delete(guildId);
    return changed;
}

function add({ guildId, trigger, response, matchType = 'contains', cooldown = 10 }) {
    const clean = trigger.trim();

    if (!clean || clean.length > MAX_TRIGGER) return 'bad-trigger';
    if (!response.trim() || response.length > MAX_RESPONSE) return 'bad-response';
    if (!MATCH_TYPES.includes(matchType)) return 'bad-match';
    if (rulesFor(guildId).some(r => r.needle === clean.toLowerCase())) return 'exists';
    if (rulesFor(guildId).length >= MAX_PER_GUILD) return 'full';

    db.db.prepare('INSERT INTO auto_responses(guild_id, trigger, response, match_type, cooldown) VALUES(?,?,?,?,?)')
        .run(guildId, clean, response, matchType, Math.min(Math.max(cooldown, 0), 3600));

    cache.delete(guildId);
    return 'added';
}

function remove(guildId, trigger) {
    const changed = db.db.prepare('DELETE FROM auto_responses WHERE guild_id=? AND trigger=? COLLATE NOCASE').run(guildId, trigger.trim()).changes > 0;
    cache.delete(guildId);
    return changed;
}

function matches(rule, text) {
    switch (rule.match_type) {
        case 'exact': return text === rule.needle;
        case 'startswith': return text.startsWith(rule.needle);
        case 'word': return rule.wordRegex.test(text);
        default: return text.includes(rule.needle);
    }
}

function fill(template, message) {
    return template
        .replaceAll('{user}', `<@${message.author.id}>`)
        .replaceAll('{username}', message.author.username ?? 'member')
        .replaceAll('{server}', message.guild.name ?? 'this server')
        .replaceAll('{channel}', `<#${message.channel.id}>`);
}

/** Answers the first matching rule. Resolves true when a reply was sent. */
async function handleMessage(message, now = Date.now()) {
    if (!message.guild || message.author.bot || !message.content) return false;

    const rules = rulesFor(message.guild.id);
    if (!rules.length || !isOn(message.guild.id)) return false;

    const text = message.content.toLowerCase();
    const where = message.channel.id;
    const parent = message.channel.parentId;
    const rule = rules.find(r =>
        r.enabled !== 0 &&
        (!r.channels.length || r.channels.includes(where) || (parent && r.channels.includes(parent))) &&
        matches(r, text));
    if (!rule) return false;

    const key = `${rule.id}:${message.channel.id}`;
    const last = lastUsed.get(key);
    if (last !== undefined && now - last < rule.cooldown * 1000) return false;

    if (lastUsed.size > 5000) {
        for (const [k, t] of lastUsed) if (now - t > 3600000) lastUsed.delete(k);
    }

    lastUsed.set(key, now);

    try {
        const payload = {
            content: fill(rule.response, message),
            allowedMentions: { users: [message.author.id] }
        };
        if (rule.reply_mode !== 0) payload.reply = { messageReference: message.id, failIfNotExists: false };

        await message.channel.send(payload);
        if (rule.delete_trigger) await message.delete?.().catch(() => {});
        return true;
    } catch (error) {
        log.warn(`Auto response failed in ${message.guild.name}`, { error: error.message });
        return false;
    }
}

module.exports = { MAX_PER_GUILD, MAX_TRIGGER, MAX_RESPONSE, MATCH_TYPES, MAX_CHANNELS, list, add, remove, save, removeById, isOn, setOn, handleMessage };
