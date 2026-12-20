'use strict';

// TEMPORARY CHANNELS
//
// Members create their own text channel, forum or announcement channel from a
// panel. They own it, can invite people, and it removes itself when it has
// been quiet for too long, when its lifetime ends, or when the owner leaves.
//
// Everything is stored, so channels, limits and timers survive a restart.
// Channels are created private by default: only the owner, invited members,
// the moderator role and Oscar can see them.

const { ChannelType, PermissionFlagsBits: P, EmbedBuilder } = require('discord.js');

const db = require('./database');
const badWords = require('./badWords');
const embeds = require('../utils/embeds');
const log = require('../utils/logger');

const HOUR = 3600 * 1000;
const SWEEP_MS = 5 * 60 * 1000;
const WARN_BEFORE_MS = HOUR;
const MIN_HOURS_FOR_WARNING = 3;
const MAX_INVITED = 25;
const MAX_NAME = 90;
const MAX_TOPIC = 1000;

const TYPES = {
    text: { label: 'Text channel', channelType: ChannelType.GuildText, needsCommunity: false },
    forum: { label: 'Forum', channelType: ChannelType.GuildForum, needsCommunity: true },
    announcement: { label: 'Announcement channel', channelType: ChannelType.GuildAnnouncement, needsCommunity: true }
};

const DEFAULTS = {
    category_id: null,
    moderator_role_id: null,
    log_channel_id: null,
    types: 'text,forum,announcement',
    max_per_member: 1,
    inactivity_hours: 24,
    lifetime_hours: 0,
    private_default: 1
};

const LIMITS = {
    max_per_member: [1, 5],
    inactivity_hours: [0, 720],
    lifetime_hours: [0, 720]
};

// Permissions

const MEMBER_PERMS = [
    P.ViewChannel, P.SendMessages, P.SendMessagesInThreads, P.CreatePublicThreads,
    P.ReadMessageHistory, P.EmbedLinks, P.AttachFiles, P.AddReactions
];
const OWNER_PERMS = [...MEMBER_PERMS, P.ManageMessages, P.ManageThreads];
const BOT_PERMS = [P.ViewChannel, P.SendMessages, P.EmbedLinks, P.ReadMessageHistory, P.ManageChannels, P.ManageMessages, P.ManageThreads];

// Settings

function getConfig(guildId) {
    const row = db.db.prepare('SELECT * FROM temp_channel_config WHERE guild_id=?').get(guildId);
    return { ...DEFAULTS, ...(row || {}), guild_id: guildId };
}

const EDITABLE = Object.keys(DEFAULTS);

/** True once staff have saved any setting for this server. */
const isConfigured = guildId => !!db.db.prepare('SELECT 1 FROM temp_channel_config WHERE guild_id=?').get(guildId);

function setConfig(guildId, patch) {
    db.db.prepare('INSERT OR IGNORE INTO temp_channel_config(guild_id) VALUES(?)').run(guildId);

    for (const [key, raw] of Object.entries(patch)) {
        if (!EDITABLE.includes(key)) continue;

        let value = raw;

        if (LIMITS[key]) {
            const [min, max] = LIMITS[key];
            value = Math.min(Math.max(Math.trunc(Number(raw)), min), max);
            if (!Number.isFinite(value)) continue;
        }

        if (key === 'types') {
            const kept = String(raw).split(',').filter(t => TYPES[t]);
            value = [...new Set(kept)].join(',');
        }

        if (key === 'private_default') value = raw ? 1 : 0;

        db.db.prepare(`UPDATE temp_channel_config SET ${key}=? WHERE guild_id=?`).run(value, guildId);
    }

    return getConfig(guildId);
}

const hasCommunity = guild => !!guild.features?.includes?.('COMMUNITY');

/** Channel types this server can offer right now. */
function availableTypes(guild, config = getConfig(guild.id)) {
    return config.types.split(',').filter(t => TYPES[t] && (!TYPES[t].needsCommunity || hasCommunity(guild)));
}

// Records

const get = channelId => db.db.prepare('SELECT * FROM temp_channels WHERE channel_id=?').get(channelId) || null;
const listForGuild = guildId => db.db.prepare('SELECT * FROM temp_channels WHERE guild_id=? ORDER BY created_at').all(guildId);
const listOwned = (guildId, ownerId) => db.db.prepare('SELECT * FROM temp_channels WHERE guild_id=? AND owner_id=?').all(guildId, ownerId);
const forget = channelId => db.db.prepare('DELETE FROM temp_channels WHERE channel_id=?').run(channelId).changes > 0;

// Names

/** Lowercase, hyphenated and safe for a channel name. Returns null when nothing usable is left. */
function sanitizeName(input) {
    const name = String(input ?? '')
        .toLowerCase()
        .trim()
        .replace(/\s+/g, '-')
        .replace(/[^\p{L}\p{N}_-]/gu, '')
        .replace(/-{2,}/g, '-')
        .replace(/^[-_]+|[-_]+$/g, '')
        .slice(0, MAX_NAME);

    return name || null;
}

// Overwrites

function buildOverwrites(guild, { ownerId, botId, visibility, moderatorRoleId, type }) {
    const everyone = guild.roles.everyone.id;
    const overwrites = [];

    if (visibility === 'private') {
        overwrites.push({ id: everyone, deny: [P.ViewChannel] });
    } else {
        // Public: everyone can read, only the owner and invited members can write.
        const deny = [P.SendMessages, P.AddReactions];
        if (type === 'forum') deny.push(P.CreatePublicThreads, P.SendMessagesInThreads);
        overwrites.push({ id: everyone, allow: [P.ViewChannel, P.ReadMessageHistory], deny });
    }

    overwrites.push({ id: ownerId, allow: OWNER_PERMS });
    overwrites.push({ id: botId, allow: BOT_PERMS });

    if (moderatorRoleId) {
        overwrites.push({ id: moderatorRoleId, allow: [P.ViewChannel, P.ReadMessageHistory, P.ManageMessages, P.ManageThreads] });
    }

    return overwrites;
}

// Creating

/**
 * Returns { ok: true, channel, record } or { ok: false, reason, ...detail }.
 * Reasons: type-unavailable, limit, bad-name, filtered-name, bot-permissions,
 * category-missing, category-full, failed.
 */
async function createChannel({ guild, member, type, name, topic = null, visibility = null }, now = Date.now()) {
    const config = getConfig(guild.id);

    if (!availableTypes(guild, config).includes(type)) return { ok: false, reason: 'type-unavailable' };

    // Forget channels that were deleted by hand so they do not count against the limit.
    for (const row of listOwned(guild.id, member.id)) {
        if (!guild.channels.cache.has(row.channel_id)) forget(row.channel_id);
    }

    const owned = listOwned(guild.id, member.id);
    if (owned.length >= config.max_per_member) return { ok: false, reason: 'limit', limit: config.max_per_member };

    const clean = sanitizeName(name);
    if (!clean) return { ok: false, reason: 'bad-name' };
    if (badWords.match(guild.id, clean.replace(/[-_]+/g, ' '))) return { ok: false, reason: 'filtered-name' };
    if (topic && badWords.match(guild.id, topic)) return { ok: false, reason: 'filtered-name' };

    const me = guild.members.me;
    if (!me?.permissions?.has([P.ManageChannels, P.ManageRoles])) return { ok: false, reason: 'bot-permissions' };

    let parent = null;
    if (config.category_id) {
        parent = guild.channels.cache.get(config.category_id) ?? null;
        if (!parent) return { ok: false, reason: 'category-missing' };
        if (parent.children?.cache?.size >= 50) return { ok: false, reason: 'category-full' };
    }

    const mode = visibility ?? (config.private_default ? 'private' : 'public');

    try {
        const channel = await guild.channels.create({
            name: clean,
            type: TYPES[type].channelType,
            parent: parent?.id,
            topic: topic ? topic.slice(0, MAX_TOPIC) : undefined,
            permissionOverwrites: buildOverwrites(guild, {
                ownerId: member.id, botId: me.id, visibility: mode,
                moderatorRoleId: config.moderator_role_id && guild.roles.cache.has(config.moderator_role_id) ? config.moderator_role_id : null,
                type
            }),
            reason: `Temporary channel for ${member.user?.tag ?? member.id}`
        });

        const expiresAt = config.lifetime_hours ? now + config.lifetime_hours * HOUR : null;

        db.db.prepare(
            'INSERT INTO temp_channels(channel_id, guild_id, owner_id, type, name, created_at, expires_at) VALUES(?,?,?,?,?,?,?)'
        ).run(channel.id, guild.id, member.id, type, clean, now, expiresAt);

        await logEvent(guild, config, `${member} created ${channel} (${TYPES[type].label.toLowerCase()}).`);

        return { ok: true, channel, record: get(channel.id) };
    } catch (error) {
        log.warn(`Could not create a temporary channel in ${guild.name}`, { error: error.message });
        return { ok: false, reason: 'failed', detail: error.message };
    }
}

// Managing

const isOwner = (record, userId) => record?.owner_id === userId;

function invitedIds(channel, record) {
    return [...channel.permissionOverwrites.cache.values()]
        .filter(o => o.type === 1 /* member */ && o.id !== record.owner_id && o.id !== channel.client.user.id)
        .map(o => o.id);
}

async function invite(channel, record, userId) {
    if (userId === record.owner_id) return 'owner';
    const current = invitedIds(channel, record);
    if (current.includes(userId)) return 'exists';
    if (current.length >= MAX_INVITED) return 'full';

    await channel.permissionOverwrites.edit(userId, grant(MEMBER_PERMS), { reason: 'Temporary channel invite' });
    return 'added';
}

async function uninvite(channel, record, userId) {
    if (userId === record.owner_id) return 'owner';
    if (!invitedIds(channel, record).includes(userId)) return 'missing';
    await channel.permissionOverwrites.delete(userId, 'Temporary channel member removed');
    return 'removed';
}

function permName(flag) {
    return Object.entries(P).find(([, v]) => v === flag)?.[0];
}

async function setVisibility(channel, record, mode) {
    const everyone = channel.guild.roles.everyone.id;

    if (mode === 'private') {
        await channel.permissionOverwrites.edit(everyone, {
            ViewChannel: false, ReadMessageHistory: null, SendMessages: null, AddReactions: null,
            CreatePublicThreads: null, SendMessagesInThreads: null
        }, { reason: 'Temporary channel made private' });
    } else {
        const patch = { ViewChannel: true, ReadMessageHistory: true, SendMessages: false, AddReactions: false };
        if (record.type === 'forum') Object.assign(patch, { CreatePublicThreads: false, SendMessagesInThreads: false });
        await channel.permissionOverwrites.edit(everyone, patch, { reason: 'Temporary channel made public' });
    }
}

const grant = perms => Object.fromEntries(perms.map(p => [permName(p), true]));

async function transfer(channel, record, newOwnerId) {
    const oldOwner = record.owner_id;
    if (newOwnerId === oldOwner) return false;

    await channel.permissionOverwrites.edit(newOwnerId, grant(OWNER_PERMS), { reason: 'Temporary channel ownership transferred' });

    // The previous owner stays as an ordinary member without the manage rights.
    await channel.permissionOverwrites.edit(
        oldOwner,
        { ...grant(MEMBER_PERMS), ManageMessages: null, ManageThreads: null },
        { reason: 'Temporary channel ownership transferred' }
    ).catch(() => {});

    db.db.prepare('UPDATE temp_channels SET owner_id=? WHERE channel_id=?').run(newOwnerId, channel.id);
    return true;
}

async function removeChannel(guild, record, reason) {
    const channel = guild.channels.cache.get(record.channel_id);
    forget(record.channel_id);

    if (channel) await channel.delete(reason).catch(error => {
        log.warn(`Could not delete temporary channel ${record.channel_id}`, { error: error.message });
    });

    await logEvent(guild, getConfig(guild.id), `${record.name} was removed. ${reason}`);
}

async function logEvent(guild, config, text) {
    if (!config.log_channel_id) return;

    const channel = guild.channels.cache.get(config.log_channel_id);
    await channel?.send?.({
        embeds: [new EmbedBuilder().setColor(embeds.COLORS.neutral).setTitle('Temporary channels').setDescription(text)],
        allowedMentions: { parse: [] }
    }).catch(() => {});
}

// Clean-up

function lastActivity(channel, record) {
    const { SnowflakeUtil } = require('discord.js');
    let last = record.created_at;

    const stamp = id => (id ? SnowflakeUtil.timestampFrom(id) : 0);
    last = Math.max(last, stamp(channel.lastMessageId));

    // A forum's own last message is its newest post; replies live in the posts.
    if (record.type === 'forum' && channel.threads?.cache) {
        for (const thread of channel.threads.cache.values()) last = Math.max(last, stamp(thread.lastMessageId));
    }

    return last;
}

/**
 * One pass over every stored channel. Returns what it did, for logging and tests.
 */
async function sweep(client, now = Date.now()) {
    const result = { removed: 0, warned: 0, forgotten: 0 };

    for (const record of db.db.prepare('SELECT * FROM temp_channels').all()) {
        try {
            const guild = client.guilds.cache.get(record.guild_id);

            if (!guild) {
                forget(record.channel_id);
                result.forgotten += 1;
                continue;
            }

            const channel = guild.channels.cache.get(record.channel_id);

            if (!channel) {
                forget(record.channel_id);
                result.forgotten += 1;
                continue;
            }

            const config = getConfig(guild.id);

            const owner = guild.members.cache.get(record.owner_id) ?? await guild.members.fetch(record.owner_id).catch(() => null);
            if (!owner) {
                await removeChannel(guild, record, 'The owner left the server.');
                result.removed += 1;
                continue;
            }

            if (record.expires_at && record.expires_at <= now) {
                await removeChannel(guild, record, 'Its lifetime ended.');
                result.removed += 1;
                continue;
            }

            const hours = config.inactivity_hours;
            if (!hours) continue;

            const last = lastActivity(channel, record);

            if (record.warned_at) {
                if (last > record.warned_at + 5000) {
                    db.db.prepare('UPDATE temp_channels SET warned_at=NULL WHERE channel_id=?').run(record.channel_id);
                } else if (now - record.warned_at >= WARN_BEFORE_MS) {
                    await removeChannel(guild, record, 'No activity.');
                    result.removed += 1;
                }
                continue;
            }

            if (now - last < hours * HOUR) continue;

            // Forums cannot hold a notice, and very short limits get no warning.
            if (record.type === 'forum' || hours < MIN_HOURS_FOR_WARNING) {
                await removeChannel(guild, record, 'No activity.');
                result.removed += 1;
                continue;
            }

            db.db.prepare('UPDATE temp_channels SET warned_at=? WHERE channel_id=?').run(now, record.channel_id);
            await channel.send({
                content: `<@${record.owner_id}>`,
                embeds: [new EmbedBuilder().setColor(embeds.COLORS.warning)
                    .setDescription(`There has been no activity here for ${hours} hours. This channel will be deleted <t:${Math.floor((now + WARN_BEFORE_MS) / 1000)}:R> unless someone sends a message.`)],
                allowedMentions: { users: [record.owner_id] }
            }).catch(() => {});
            result.warned += 1;
        } catch (error) {
            log.warn(`Temporary channel check failed for ${record.channel_id}`, { error: error.message });
        }
    }

    return result;
}

let timer = null;

function start(client) {
    if (timer) return;
    sweep(client).catch(() => {});
    timer = setInterval(() => sweep(client).catch(() => {}), SWEEP_MS);
    timer.unref?.();
}

module.exports = {
    TYPES, DEFAULTS, LIMITS, MAX_INVITED, MAX_NAME, MAX_TOPIC, WARN_BEFORE_MS,
    getConfig, setConfig, isConfigured, availableTypes, hasCommunity,
    get, listForGuild, listOwned, forget, isOwner,
    sanitizeName, buildOverwrites, createChannel,
    invitedIds, invite, uninvite, setVisibility, transfer, removeChannel,
    lastActivity, sweep, start
};
