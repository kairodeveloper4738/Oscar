'use strict';

// STICKY MESSAGES
//
// A message that stays at the bottom of a channel. After people post,
// Oscar waits a moment and then moves the sticky back below them.

const db = require('./database');
const embeds = require('../utils/embeds');
const log = require('../utils/logger');

const MAX_PER_GUILD = 10;
const MAX_LENGTH = 1500;
const SETTLE_MS = 2500;

const timers = new Map();

// Which channels have a sticky message. Checked for every message in every
// channel, so it is kept in memory and updated by set() and remove().
let stickyChannels = null;

function channelSet() {
    if (!stickyChannels) {
        stickyChannels = new Set(db.db.prepare('SELECT channel_id FROM sticky_messages').all().map(r => r.channel_id));
    }
    return stickyChannels;
}

const get = channelId => db.db.prepare('SELECT * FROM sticky_messages WHERE channel_id=?').get(channelId) || null;
const list = guildId => db.db.prepare('SELECT * FROM sticky_messages WHERE guild_id=?').all(guildId);

function set(guildId, channelId, content, userId) {
    if (!get(channelId) && list(guildId).length >= MAX_PER_GUILD) return 'full';

    db.db.prepare(
        `INSERT INTO sticky_messages(channel_id, guild_id, content, message_id, created_by) VALUES(?,?,?,NULL,?)
         ON CONFLICT(channel_id) DO UPDATE SET content=excluded.content, created_by=excluded.created_by`
    ).run(channelId, guildId, content.slice(0, MAX_LENGTH), userId);

    channelSet().add(channelId);
    return 'saved';
}

function remove(channelId) {
    clearTimeout(timers.get(channelId));
    timers.delete(channelId);
    channelSet().delete(channelId);
    return db.db.prepare('DELETE FROM sticky_messages WHERE channel_id=?').run(channelId).changes > 0;
}

async function repost(channel) {
    const row = get(channel.id);
    if (!row) return false;

    try {
        if (row.message_id) {
            await channel.messages.delete(row.message_id).catch(() => {});
        }

        const sent = await channel.send({
            embeds: [embeds.card({ description: row.content })],
            allowedMentions: { parse: [] }
        });

        db.db.prepare('UPDATE sticky_messages SET message_id=? WHERE channel_id=?').run(sent.id, channel.id);
        return true;
    } catch (error) {
        log.warn(`Could not repost sticky message in ${channel.id}`, { error: error.message });
        return false;
    }
}

async function handleMessage(message, settleMs = SETTLE_MS) {
    if (!message.guild || !channelSet().has(message.channel.id)) return false;
    if (get(message.channel.id)?.message_id === message.id) return false;

    const channelId = message.channel.id;
    clearTimeout(timers.get(channelId));

    const timer = setTimeout(() => {
        timers.delete(channelId);
        repost(message.channel).catch(() => {});
    }, settleMs);

    timer.unref?.();
    timers.set(channelId, timer);

    return true;
}

module.exports = { MAX_PER_GUILD, MAX_LENGTH, get, list, set, remove, repost, handleMessage };
