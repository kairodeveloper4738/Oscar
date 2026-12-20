'use strict';

const database = require('./database');
const { createCase } = require('./moderation');

const ACTIONS = ['timeout', 'kick', 'ban'];
const MAX_TIMEOUT_MINUTES = 40320;

function db() {
    return database.db;
}

function list(guildId) {
    return db().prepare('SELECT * FROM warn_actions WHERE guild_id = ? ORDER BY threshold').all(guildId);
}

function set(guildId, threshold, action, minutes) {
    db().prepare(
        'INSERT INTO warn_actions (guild_id, threshold, action, minutes) VALUES (?, ?, ?, ?) ' +
        'ON CONFLICT(guild_id, threshold) DO UPDATE SET action = excluded.action, minutes = excluded.minutes'
    ).run(guildId, threshold, action, minutes);
}

function remove(guildId, threshold) {
    return db().prepare('DELETE FROM warn_actions WHERE guild_id = ? AND threshold = ?').run(guildId, threshold).changes > 0;
}

function describe(row) {
    return row.action === 'timeout' ? `timeout for ${row.minutes} min` : row.action;
}

// Runs the action set for exactly this many warnings. Returns a short
// description for the moderator, or null when nothing is configured.
async function apply(guild, member, count) {
    const row = db().prepare('SELECT * FROM warn_actions WHERE guild_id = ? AND threshold = ?').get(guild.id, count);
    if (!row) return null;

    const reason = `Reached ${count} warning${count === 1 ? '' : 's'}`;
    const botId = guild.client.user.id;

    try {
        if (row.action === 'timeout') {
            if (!member.moderatable) return 'Automatic timeout skipped: I cannot moderate this member.';
            const ms = row.minutes * 60 * 1000;
            await member.timeout(ms, reason);
            await createCase(guild, member.id, botId, 'TIMEOUT', reason, ms).catch(() => {});
            return `Timed out for ${row.minutes} min`;
        }

        if (row.action === 'kick') {
            if (!member.kickable) return 'Automatic kick skipped: I cannot kick this member.';
            await member.kick(reason);
            await createCase(guild, member.id, botId, 'KICK', reason).catch(() => {});
            return 'Kicked';
        }

        if (!member.bannable) return 'Automatic ban skipped: I cannot ban this member.';
        await member.ban({ reason });
        await createCase(guild, member.id, botId, 'BAN', reason).catch(() => {});
        return 'Banned';
    } catch {
        return `Automatic ${row.action} failed.`;
    }
}

module.exports = { ACTIONS, MAX_TIMEOUT_MINUTES, list, set, remove, describe, apply };
