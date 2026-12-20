'use strict';

// INVITE STATISTICS AND REWARDS
//
// Who invited whom is worked out in services/inviteTracker.js and
// stored in invite_joins (one row per member: who invited them, with
// which code, when, and whether they have since left).

const db = require('./database');
const log = require('../utils/logger');
const { canBotManageRole } = require('../utils/permissions');

const MAX_REWARDS = 15;

function stats(guildId, userId) {
    const row = db.db.prepare(
        `SELECT COUNT(*) AS joins,
                COALESCE(SUM(CASE WHEN left_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS left,
                COALESCE(SUM(rejoins), 0) AS rejoins
           FROM invite_joins WHERE guild_id=? AND inviter_id=?`
    ).get(guildId, userId);

    return { joins: row.joins, left: row.left, rejoins: row.rejoins, active: row.joins - row.left };
}

function leaderboard(guildId, limit = 10, offset = 0) {
    return db.db.prepare(
        `SELECT inviter_id AS user_id,
                COUNT(*) AS joins,
                COALESCE(SUM(CASE WHEN left_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS left,
                COUNT(*) - COALESCE(SUM(CASE WHEN left_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS active
           FROM invite_joins WHERE guild_id=?
          GROUP BY inviter_id
          ORDER BY active DESC, joins DESC, inviter_id ASC
          LIMIT ? OFFSET ?`
    ).all(guildId, limit, offset);
}

function leaderboardSize(guildId) {
    return db.db.prepare('SELECT COUNT(DISTINCT inviter_id) AS n FROM invite_joins WHERE guild_id=?').get(guildId).n;
}

function inviterOf(guildId, userId) {
    return db.db.prepare('SELECT * FROM invite_joins WHERE guild_id=? AND user_id=?').get(guildId, userId) || null;
}

function history(guildId, inviterId, limit = 10) {
    return db.db.prepare(
        'SELECT user_id, code, joined_at, left_at FROM invite_joins WHERE guild_id=? AND inviter_id=? ORDER BY joined_at DESC LIMIT ?'
    ).all(guildId, inviterId, limit);
}

function codeStats(guildId, code) {
    return db.db.prepare(
        `SELECT inviter_id, COUNT(*) AS joins,
                COALESCE(SUM(CASE WHEN left_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS left
           FROM invite_joins WHERE guild_id=? AND code=? GROUP BY inviter_id`
    ).get(guildId, code) || null;
}

function markLeft(guildId, userId, now = Date.now()) {
    return db.db.prepare('UPDATE invite_joins SET left_at=? WHERE guild_id=? AND user_id=?').run(now, guildId, userId).changes > 0;
}

// Rewards: a role given to an inviter once they have this many
// members still in the server.

function listRewards(guildId) {
    return db.db.prepare('SELECT invites, role_id FROM invite_rewards WHERE guild_id=? ORDER BY invites').all(guildId);
}

function addReward(guildId, invites, roleId) {
    const existing = listRewards(guildId);
    if (!existing.some(r => r.invites === invites) && existing.length >= MAX_REWARDS) return 'full';
    db.db.prepare(
        'INSERT INTO invite_rewards(guild_id, invites, role_id) VALUES(?,?,?) ON CONFLICT(guild_id, invites) DO UPDATE SET role_id=excluded.role_id'
    ).run(guildId, invites, roleId);
    return 'saved';
}

function removeReward(guildId, invites) {
    return db.db.prepare('DELETE FROM invite_rewards WHERE guild_id=? AND invites=?').run(guildId, invites).changes > 0;
}

/**
 * Give the inviter every reward role they now qualify for.
 * Returns the role IDs added. Never throws.
 */
async function applyRewards(guild, inviterId) {
    try {
        const rewards = listRewards(guild.id);
        if (!rewards.length) return [];

        const { active } = stats(guild.id, inviterId);
        const member = guild.members.cache.get(inviterId) ?? await guild.members.fetch(inviterId).catch(() => null);
        if (!member) return [];

        const given = [];

        for (const reward of rewards) {
            if (active < reward.invites || member.roles.cache.has(reward.role_id)) continue;

            const role = guild.roles.cache.get(reward.role_id);
            if (!role) continue;

            const check = await canBotManageRole(guild, role);
            if (!check.ok) continue;

            await member.roles.add(role, `Oscar invite reward (${reward.invites} invites)`).then(() => given.push(role.id)).catch(() => {});
        }

        return given;
    } catch (error) {
        log.warn(`Invite rewards failed in ${guild.name}`, { error: error.message });
        return [];
    }
}

module.exports = {
    MAX_REWARDS, stats, leaderboard, leaderboardSize, inviterOf, history, codeStats,
    markLeft, listRewards, addReward, removeReward, applyRewards
};
