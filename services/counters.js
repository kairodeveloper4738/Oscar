'use strict';

// STAT COUNTERS
//
// Voice or text channels whose name shows a live number, such as
// "Members: 1,204". Discord only allows two renames per channel every
// ten minutes, so counters refresh on that schedule and only when the
// number has actually changed.

const { ChannelType, PermissionFlagsBits } = require('discord.js');

const db = require('./database');
const log = require('../utils/logger');

const MAX_PER_GUILD = 10;
const REFRESH_MS = 10 * 60 * 1000;
const MEMBER_FETCH_MS = 60 * 60 * 1000;

const TYPES = {
    members: 'All members',
    humans: 'Humans',
    bots: 'Bots',
    online: 'Online members',
    boosts: 'Server boosts',
    boosters: 'Boosters',
    channels: 'Channels',
    roles: 'Roles',
    voice: 'Members in voice',
    role: 'Members with a role'
};

const DEFAULT_FORMATS = {
    members: 'Members: {count}',
    humans: 'Humans: {count}',
    bots: 'Bots: {count}',
    online: 'Online: {count}',
    boosts: 'Boosts: {count}',
    boosters: 'Boosters: {count}',
    channels: 'Channels: {count}',
    roles: 'Roles: {count}',
    voice: 'In voice: {count}',
    role: 'Members: {count}'
};

const lastFetch = new Map();

const list = guildId => db.db.prepare('SELECT * FROM counters WHERE guild_id=? ORDER BY id').all(guildId);
const get = channelId => db.db.prepare('SELECT * FROM counters WHERE channel_id=?').get(channelId) || null;

function add(guildId, channelId, type, format, roleId = null) {
    if (!TYPES[type]) throw new Error('Unknown counter type');
    if (list(guildId).length >= MAX_PER_GUILD) return 'full';
    if (get(channelId)) return 'exists';

    db.db.prepare('INSERT INTO counters(guild_id, channel_id, type, format, role_id) VALUES(?,?,?,?,?)')
        .run(guildId, channelId, type, format, roleId);
    return 'added';
}

const remove = channelId => db.db.prepare('DELETE FROM counters WHERE channel_id=?').run(channelId).changes > 0;

function formatName(format, count) {
    // Channel names are capped at 100 characters.
    return format.replaceAll('{count}', Number(count).toLocaleString('en-US')).slice(0, 100);
}

async function ensureMembers(guild) {
    if (guild.members.cache.size >= guild.memberCount) return;

    const last = lastFetch.get(guild.id) ?? 0;
    if (Date.now() - last < MEMBER_FETCH_MS) return;

    lastFetch.set(guild.id, Date.now());
    await guild.members.fetch().catch(() => {});
}

async function countFor(guild, counter) {
    switch (counter.type) {
        case 'members':
            return guild.memberCount;
        case 'humans':
        case 'bots': {
            await ensureMembers(guild);
            const bots = guild.members.cache.filter(m => m.user.bot).size;
            return counter.type === 'bots' ? bots : Math.max(guild.memberCount - bots, 0);
        }
        case 'online': {
            const fresh = await guild.client.guilds.fetch({ guild: guild.id, withCounts: true }).catch(() => null);
            return fresh?.approximatePresenceCount ?? null;
        }
        case 'boosts':
            return guild.premiumSubscriptionCount ?? 0;
        case 'boosters':
            await ensureMembers(guild);
            return guild.members.cache.filter(m => m.premiumSince).size;
        case 'channels':
            return guild.channels.cache.filter(c => !c.isThread()).size;
        case 'roles':
            return guild.roles.cache.size - 1; // exclude @everyone
        case 'voice':
            return guild.voiceStates.cache.filter(v => v.channelId).size;
        case 'role': {
            const role = guild.roles.cache.get(counter.role_id);
            if (!role) return null;
            await ensureMembers(guild);
            return role.members.size;
        }
        default:
            return null;
    }
}

async function refreshOne(guild, counter) {
    const channel = guild.channels.cache.get(counter.channel_id);

    if (!channel) {
        remove(counter.channel_id);
        return 'removed';
    }

    const count = await countFor(guild, counter);
    if (count === null) return 'skipped';

    const name = formatName(counter.format, count);
    if (name === counter.last_name || name === channel.name) {
        db.db.prepare('UPDATE counters SET last_name=? WHERE id=?').run(name, counter.id);
        return 'unchanged';
    }

    if (!channel.permissionsFor(guild.members.me)?.has(PermissionFlagsBits.ManageChannels)) return 'no-permission';

    await channel.setName(name, 'Oscar counter');
    db.db.prepare('UPDATE counters SET last_name=? WHERE id=?').run(name, counter.id);
    return 'updated';
}

async function refreshGuild(guild) {
    for (const counter of list(guild.id)) {
        try {
            await refreshOne(guild, counter);
        } catch (error) {
            log.warn(`Counter refresh failed in ${guild.name}`, { error: error.message });
        }
    }
}

async function refreshAll(client) {
    for (const guild of client.guilds.cache.values()) {
        if (list(guild.id).length) await refreshGuild(guild);
    }
}

let timer = null;

function start(client) {
    if (timer) return;
    refreshAll(client).catch(() => {});
    timer = setInterval(() => refreshAll(client).catch(() => {}), REFRESH_MS);
    timer.unref?.();
}

module.exports = {
    MAX_PER_GUILD, TYPES, DEFAULT_FORMATS, list, get, add, remove, formatName, countFor, refreshOne, refreshGuild, start
};
