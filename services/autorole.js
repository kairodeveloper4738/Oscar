'use strict';

// AUTOROLE
//
// Roles given to new members (humans) and to new bots. A server can
// have several of each. This has nothing to do with the welcome
// message: it works whether welcome is on or off, and a problem in
// one never stops the other.

const db = require('./database');
const log = require('../utils/logger');
const { canBotManageRole, denyMessage } = require('../utils/permissions');

const MAX_PER_TARGET = 5;
const TARGETS = ['member', 'bot'];

function list(guildId, target = null) {
    const rows = target
        ? db.db.prepare('SELECT role_id, target FROM auto_roles WHERE guild_id=? AND target=?').all(guildId, target)
        : db.db.prepare('SELECT role_id, target FROM auto_roles WHERE guild_id=? ORDER BY target').all(guildId);
    return rows;
}

function add(guildId, roleId, target) {
    if (!TARGETS.includes(target)) throw new Error('Invalid autorole target');
    if (list(guildId, target).some(r => r.role_id === roleId)) return 'exists';
    if (list(guildId, target).length >= MAX_PER_TARGET) return 'full';
    db.db.prepare('INSERT INTO auto_roles(guild_id, role_id, target) VALUES(?,?,?)').run(guildId, roleId, target);
    return 'added';
}

function remove(guildId, roleId, target) {
    return db.db.prepare('DELETE FROM auto_roles WHERE guild_id=? AND role_id=? AND target=?')
        .run(guildId, roleId, target).changes > 0;
}

function clear(guildId, target) {
    return db.db.prepare('DELETE FROM auto_roles WHERE guild_id=? AND target=?').run(guildId, target).changes;
}

/**
 * Give a newly joined member (or bot) every role configured for it.
 * Returns the role IDs that were actually added. Never throws.
 */
async function apply(member) {
    const target = member.user?.bot ? 'bot' : 'member';
    const configured = list(member.guild.id, target);

    if (!configured.length) return [];

    const given = [];

    for (const { role_id: roleId } of configured) {
        const role = member.guild.roles.cache.get(roleId);

        if (!role) continue;

        // Automated action with no human actor, so only the bot's own
        // live role hierarchy matters here.
        const check = await canBotManageRole(member.guild, role);

        if (!check.ok) {
            log.warn(`Skipped autorole ${role.name} in ${member.guild.name}: ${denyMessage(check)}`);
            continue;
        }

        try {
            await member.roles.add(role, 'Oscar autorole');
            given.push(role.id);
        } catch (error) {
            log.warn(`Failed to apply autorole in ${member.guild.name}`, { error: error.message });
        }
    }

    return given;
}

module.exports = { MAX_PER_TARGET, list, add, remove, clear, apply };
