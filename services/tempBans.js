'use strict';

// TEMPORARY BANS
//
// A ban with an end time. The unban time is stored, so it still happens
// after a restart, and a ban that expired while the bot was offline is
// lifted on the next check.

const db = require('./database');
const { createCase } = require('./moderation');
const log = require('../utils/logger');

const TICK_MS = 60 * 1000;

function add(guildId, userId, unbanAt) {
    db.db.prepare(
        'INSERT INTO temp_bans(guild_id, user_id, unban_at) VALUES(?,?,?) ON CONFLICT(guild_id, user_id) DO UPDATE SET unban_at=excluded.unban_at'
    ).run(guildId, userId, unbanAt);
}

const remove = (guildId, userId) =>
    db.db.prepare('DELETE FROM temp_bans WHERE guild_id=? AND user_id=?').run(guildId, userId).changes > 0;

const get = (guildId, userId) =>
    db.db.prepare('SELECT * FROM temp_bans WHERE guild_id=? AND user_id=?').get(guildId, userId) || null;

const due = (now = Date.now()) => db.db.prepare('SELECT * FROM temp_bans WHERE unban_at <= ?').all(now);

async function tick(client, now = Date.now()) {
    for (const row of due(now)) {
        const guild = client.guilds.cache.get(row.guild_id);

        // The bot left the server; there is nothing left to do.
        if (!guild) {
            remove(row.guild_id, row.user_id);
            continue;
        }

        try {
            await guild.members.unban(row.user_id, 'Temporary ban expired');
        } catch (error) {
            // 10026 = the user is not banned any more (someone unbanned them by hand).
            if (error.code !== 10026) {
                log.warn(`Could not lift a temporary ban in ${guild.name}`, { error: error.message });
                continue;
            }
        }

        remove(row.guild_id, row.user_id);
        await createCase(guild, row.user_id, client.user.id, 'UNBAN', 'Temporary ban expired').catch(() => {});
    }
}

let timer = null;

function start(client) {
    if (timer) return;
    tick(client).catch(() => {});
    timer = setInterval(() => tick(client).catch(() => {}), TICK_MS);
    timer.unref?.();
}

module.exports = { add, remove, get, due, tick, start };
