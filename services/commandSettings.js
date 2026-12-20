'use strict';

// COMMAND SWITCHES
//
// A server can turn any command off from the dashboard. Nothing is stored for a
// command that is on, so a new server starts with everything working. The check
// runs for every slash command and text command, so it is kept in memory.

const database = require('./database');

const { db } = database;

// Help has to keep working or members cannot find out what is off.
const PROTECTED = Object.freeze(new Set(['help']));

db.exec(`
CREATE TABLE IF NOT EXISTS disabled_commands(
    guild_id TEXT NOT NULL,
    command TEXT NOT NULL,
    PRIMARY KEY(guild_id, command)
);
`);

const cache = new Map();

function setFor(guildId) {
    let set = cache.get(guildId);
    if (!set) {
        set = new Set(db.prepare('SELECT command FROM disabled_commands WHERE guild_id=?').all(guildId).map(r => r.command));
        cache.set(guildId, set);
    }
    return set;
}

const clean = name => String(name ?? '').trim().toLowerCase();

/** True when the server turned this command off. */
function isDisabled(guildId, command) {
    if (!guildId) return false;
    const name = clean(command);
    return !PROTECTED.has(name) && setFor(guildId).has(name);
}

const list = guildId => [...setFor(guildId)].sort();

/**
 * Replaces the whole list. `known` is every real command name, so a name that
 * does not exist (or cannot be turned off) is dropped instead of saved.
 */
function replace(guildId, names, known = null) {
    const wanted = [...new Set((Array.isArray(names) ? names : []).map(clean))]
        .filter(name => name && !PROTECTED.has(name) && (!known || known.has(name)));

    const write = db.transaction(() => {
        db.prepare('DELETE FROM disabled_commands WHERE guild_id=?').run(guildId);
        for (const name of wanted) db.prepare('INSERT INTO disabled_commands(guild_id, command) VALUES(?,?)').run(guildId, name);
    });
    write();

    cache.set(guildId, new Set(wanted));
    return wanted;
}

function clearCache() { cache.clear(); }

module.exports = { PROTECTED, isDisabled, list, replace, clearCache };
