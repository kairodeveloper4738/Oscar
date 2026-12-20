'use strict';

// TEMPORARY ROLES
//
// A role given for a set time. The end time is stored, so the role still comes
// off after a restart, and one that expired while the bot was offline is removed
// on the next check. A role the member already had for good is never taken away.

const db = require('./database');
const log = require('../utils/logger');
const { parseDuration } = require('../utils/duration');

const TICK_MS = 60 * 1000;
const MAX_ATTEMPTS = 5;
const MAX_DURATION_MS = 365 * 24 * 60 * 60 * 1000;
const MAX_REASON = 200;

const get = (guildId, userId, roleId) =>
    db.db.prepare('SELECT * FROM temp_roles WHERE guild_id=? AND user_id=? AND role_id=?').get(guildId, userId, roleId) || null;

const remove = (guildId, userId, roleId) =>
    db.db.prepare('DELETE FROM temp_roles WHERE guild_id=? AND user_id=? AND role_id=?').run(guildId, userId, roleId).changes > 0;

const due = (now = Date.now()) => db.db.prepare('SELECT * FROM temp_roles WHERE expires_at <= ? ORDER BY expires_at LIMIT 200').all(now);

function list(guildId, { userId = null, limit = 25 } = {}) {
    const sql = `SELECT * FROM temp_roles WHERE guild_id=? ${userId ? 'AND user_id=?' : ''} ORDER BY expires_at LIMIT ?`;
    return db.db.prepare(sql).all(...(userId ? [guildId, userId, limit] : [guildId, limit]));
}

const count = guildId => db.db.prepare('SELECT COUNT(*) AS n FROM temp_roles WHERE guild_id=?').get(guildId).n;

/** Reads "30m", "12h", "7d", "2w" or a mix such as "1d12h". Returns null when it cannot be used. */
const parseLength = input => parseDuration(input, MAX_DURATION_MS);

/**
 * Gives the role and records when it ends. Giving it again changes the end time
 * but keeps what was true the first time: whether the member had the role for good.
 */
async function grant(member, role, { durationMs, grantedBy = null, reason = null, now = Date.now() }) {
    const existing = get(member.guild.id, member.id, role.id);
    const hadBefore = existing ? !!existing.had_before : member.roles.cache.has(role.id);

    if (!member.roles.cache.has(role.id)) {
        await member.roles.add(role, `Temporary role${reason ? `: ${reason}` : ''}`.slice(0, 480));
    }

    const expiresAt = now + durationMs;

    db.db.prepare(
        'INSERT INTO temp_roles(guild_id, user_id, role_id, granted_by, reason, granted_at, expires_at, had_before, attempts) VALUES(?,?,?,?,?,?,?,?,0) ' +
        'ON CONFLICT(guild_id, user_id, role_id) DO UPDATE SET granted_by=excluded.granted_by, reason=excluded.reason, ' +
        'expires_at=excluded.expires_at, attempts=0'
    ).run(member.guild.id, member.id, role.id, grantedBy, reason ? String(reason).slice(0, MAX_REASON) : null, now, expiresAt, hadBefore ? 1 : 0);

    return { expiresAt, hadBefore, changed: !!existing };
}

/** Adds time to the end of a grant that is still running. Returns the new end time, or null when there is no grant. */
function extend(guildId, userId, roleId, addMs) {
    const row = get(guildId, userId, roleId);
    if (!row) return null;

    const expiresAt = row.expires_at + addMs;
    db.db.prepare('UPDATE temp_roles SET expires_at=?, attempts=0 WHERE guild_id=? AND user_id=? AND role_id=?').run(expiresAt, guildId, userId, roleId);
    return expiresAt;
}

/** Ends a grant now. Takes the role off unless the member had it for good. */
async function end(guild, row, reason = 'Temporary role ended') {
    const member = await guild.members.fetch(row.user_id).catch(() => null);
    const role = guild.roles.cache.get(row.role_id);

    if (member && role && !row.had_before && member.roles.cache.has(role.id)) {
        await member.roles.remove(role, reason);
    }

    remove(row.guild_id, row.user_id, row.role_id);
    return { hadBefore: !!row.had_before, memberFound: !!member, roleFound: !!role };
}

async function tick(client, now = Date.now()) {
    for (const row of due(now)) {
        const guild = client.guilds.cache.get(row.guild_id);

        // The bot left the server: nothing is left to do.
        if (!guild) {
            remove(row.guild_id, row.user_id, row.role_id);
            continue;
        }

        try {
            await end(guild, row, 'Temporary role expired');
        } catch (error) {
            const attempts = row.attempts + 1;

            if (attempts >= MAX_ATTEMPTS) {
                log.warn(`Gave up removing a temporary role in ${guild.name}`, { error: error.message });
                remove(row.guild_id, row.user_id, row.role_id);
            } else {
                db.db.prepare('UPDATE temp_roles SET attempts=? WHERE guild_id=? AND user_id=? AND role_id=?').run(attempts, row.guild_id, row.user_id, row.role_id);
            }
        }
    }
}

let timer = null;

function start(client) {
    if (timer) return;
    tick(client).catch(() => {});
    timer = setInterval(() => tick(client).catch(() => {}), TICK_MS);
    timer.unref?.();
}

module.exports = { MAX_DURATION_MS, MAX_REASON, parseLength, get, list, count, due, grant, extend, end, remove, tick, start };
