'use strict';

const { db } = require('./database');

// Schema

db.exec(`
CREATE TABLE IF NOT EXISTS voice_settings (
    guild_id TEXT PRIMARY KEY,
    hub_channel_id TEXT,
    category_id TEXT,
    panel_channel_id TEXT,
    moderator_role_id TEXT,
    name_template TEXT DEFAULT '{user}''s channel',
    default_limit INTEGER DEFAULT 0,
    default_locked INTEGER DEFAULT 0,
    language TEXT DEFAULT 'EN',
    log_channel_id TEXT,
    creator_channels TEXT DEFAULT '[]',
    updated_at INTEGER DEFAULT (strftime('%s','now'))
);

CREATE TABLE IF NOT EXISTS voice_channels (
    channel_id TEXT PRIMARY KEY,
    guild_id TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    hub_channel_id TEXT,
    locked INTEGER DEFAULT 0,
    text_locked INTEGER DEFAULT 0,
    panel_message_id TEXT,
    created_at INTEGER DEFAULT (strftime('%s','now'))
);

CREATE TABLE IF NOT EXISTS voice_blocks (
    channel_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    PRIMARY KEY (channel_id, user_id)
);

CREATE TABLE IF NOT EXISTS voice_stats (
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    channels_created INTEGER DEFAULT 0,
    seconds_spent INTEGER DEFAULT 0,
    PRIMARY KEY (guild_id, user_id)
);
`);

const ALLOWED_SETTINGS = [
    'hub_channel_id',
    'category_id',
    'panel_channel_id',
    'moderator_role_id',
    'name_template',
    'default_limit',
    'default_locked',
    'language',
    'log_channel_id',
    'creator_channels'
];

function defaultSettings(guildId) {
    return {
        guild_id: guildId,
        hub_channel_id: null,
        category_id: null,
        panel_channel_id: null,
        moderator_role_id: null,
        name_template: '{user}\'s channel',
        default_limit: 0,
        default_locked: 0,
        language: 'EN',
        log_channel_id: null,
        creator_channels: '[]'
    };
}

function ensureSettings(guildId) {
    db.prepare('INSERT OR IGNORE INTO voice_settings(guild_id) VALUES(?)').run(guildId);
    return db.prepare('SELECT * FROM voice_settings WHERE guild_id = ?').get(guildId);
}

function getSettings(guildId) {
    const row = db.prepare('SELECT * FROM voice_settings WHERE guild_id = ?').get(guildId);
    return row || defaultSettings(guildId);
}

function setSettings(guildId, patch) {
    ensureSettings(guildId);

    const entries = Object.entries(patch).filter(([key]) => ALLOWED_SETTINGS.includes(key));

    if (!entries.length) {
        return getSettings(guildId);
    }

    const assignments = entries.map(([key]) => `${key} = ?`).join(', ');
    const values = entries.map(([, value]) => value);

    db.prepare(
        `UPDATE voice_settings SET ${assignments}, updated_at = strftime('%s','now') WHERE guild_id = ?`
    ).run(...values, guildId);

    return getSettings(guildId);
}

function creatorChannels(guildId) {
    const settings = getSettings(guildId);

    try {
        const parsed = JSON.parse(settings.creator_channels || '[]');
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

function addCreatorChannel(guildId, channelId) {
    const list = creatorChannels(guildId);

    if (!list.includes(channelId)) {
        list.push(channelId);
    }

    return setSettings(guildId, { creator_channels: JSON.stringify(list) });
}

function removeCreatorChannel(guildId, channelId) {
    const list = creatorChannels(guildId).filter(id => id !== channelId);
    return setSettings(guildId, { creator_channels: JSON.stringify(list) });
}

function isHubChannel(guildId, channelId) {
    const settings = getSettings(guildId);

    if (settings.hub_channel_id === channelId) {
        return true;
    }

    return creatorChannels(guildId).includes(channelId);
}

function createChannel(guildId, channelId, ownerId, hubChannelId) {
    db.prepare(
        'INSERT INTO voice_channels(channel_id, guild_id, owner_id, hub_channel_id) VALUES(?,?,?,?)'
    ).run(channelId, guildId, ownerId, hubChannelId || null);

    db.prepare(
        `INSERT INTO voice_stats(guild_id, user_id, channels_created)
         VALUES(?,?,1)
         ON CONFLICT(guild_id, user_id) DO UPDATE SET channels_created = channels_created + 1`
    ).run(guildId, ownerId);

    return getChannel(channelId);
}

function getChannel(channelId) {
    return db.prepare('SELECT * FROM voice_channels WHERE channel_id = ?').get(channelId) || null;
}

function deleteChannel(channelId) {
    db.prepare('DELETE FROM voice_channels WHERE channel_id = ?').run(channelId);
    db.prepare('DELETE FROM voice_blocks WHERE channel_id = ?').run(channelId);
}

function setOwner(channelId, ownerId) {
    db.prepare('UPDATE voice_channels SET owner_id = ? WHERE channel_id = ?').run(ownerId, channelId);
}

function setLocked(channelId, locked) {
    db.prepare('UPDATE voice_channels SET locked = ? WHERE channel_id = ?').run(locked ? 1 : 0, channelId);
}

function setTextLocked(channelId, locked) {
    db.prepare('UPDATE voice_channels SET text_locked = ? WHERE channel_id = ?').run(locked ? 1 : 0, channelId);
}

function setPanelMessage(channelId, messageId) {
    db.prepare('UPDATE voice_channels SET panel_message_id = ? WHERE channel_id = ?').run(messageId, channelId);
}

function ownedChannels(guildId, ownerId) {
    return db.prepare('SELECT * FROM voice_channels WHERE guild_id = ? AND owner_id = ?').all(guildId, ownerId);
}

function blockUser(channelId, userId) {
    db.prepare('INSERT OR IGNORE INTO voice_blocks(channel_id, user_id) VALUES(?,?)').run(channelId, userId);
}

function unblockUser(channelId, userId) {
    db.prepare('DELETE FROM voice_blocks WHERE channel_id = ? AND user_id = ?').run(channelId, userId);
}

function isBlocked(channelId, userId) {
    return !!db.prepare('SELECT 1 FROM voice_blocks WHERE channel_id = ? AND user_id = ?').get(channelId, userId);
}

function blockedUsers(channelId) {
    return db.prepare('SELECT user_id FROM voice_blocks WHERE channel_id = ?').all(channelId).map(r => r.user_id);
}

function addSeconds(guildId, userId, seconds) {
    db.prepare(
        `INSERT INTO voice_stats(guild_id, user_id, seconds_spent)
         VALUES(?,?,?)
         ON CONFLICT(guild_id, user_id) DO UPDATE SET seconds_spent = seconds_spent + excluded.seconds_spent`
    ).run(guildId, userId, seconds);
}

function stats(guildId, userId) {
    return db.prepare('SELECT * FROM voice_stats WHERE guild_id = ? AND user_id = ?').get(guildId, userId)
        || { guild_id: guildId, user_id: userId, channels_created: 0, seconds_spent: 0 };
}

function leaderboard(guildId, limit = 10) {
    return db.prepare(
        'SELECT * FROM voice_stats WHERE guild_id = ? ORDER BY channels_created DESC, seconds_spent DESC LIMIT ?'
    ).all(guildId, limit);
}

function allChannels(guildId) {
    return db.prepare('SELECT * FROM voice_channels WHERE guild_id = ?').all(guildId);
}

module.exports = {
    getSettings,
    setSettings,
    creatorChannels,
    addCreatorChannel,
    removeCreatorChannel,
    isHubChannel,
    createChannel,
    getChannel,
    deleteChannel,
    setOwner,
    setLocked,
    setTextLocked,
    setPanelMessage,
    ownedChannels,
    blockUser,
    unblockUser,
    isBlocked,
    blockedUsers,
    addSeconds,
    stats,
    leaderboard,
    allChannels
};
