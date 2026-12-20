'use strict';

// CONFIG HISTORY
//
// Every change to a server setting is recorded: which setting, the old and new
// value, who changed it and from where (the dashboard, a command, Oscar
// itself, or a revert). Staff can see what changed and put a setting back.
//
// Recording happens inside setGuild() in database.js, the one place settings
// are written, so every way of changing a setting is covered, including ones
// added later. Callers that know who is acting wrap the write in runAs().

const { AsyncLocalStorage } = require('async_hooks');

const context = new AsyncLocalStorage();
const MAX_VALUE_LENGTH = 2000;
const KEEP_PER_GUILD = 500;

/** Runs fn with an actor attached to every setting it changes. */
function runAs(actor, source, fn) {
    return context.run({ actor: actor || null, source: source || 'bot' }, fn);
}

function currentContext() {
    return context.getStore() || { actor: null, source: 'bot' };
}

function text(value) {
    if (value === null || value === undefined) return null;
    return String(value).slice(0, MAX_VALUE_LENGTH);
}

module.exports = function createStore(db) {
    const insert = db.prepare(`INSERT INTO config_history(guild_id, key, old_value, new_value, actor_id, actor_name, source)
        VALUES(?, ?, ?, ?, ?, ?, ?)`);
    const prune = db.prepare(`DELETE FROM config_history WHERE guild_id = ? AND id <= (
        SELECT id FROM config_history WHERE guild_id = ? ORDER BY id DESC LIMIT 1 OFFSET ?)`);

    /** Records a change. Nothing is written when the value did not change. */
    function record(guildId, key, oldValue, newValue) {
        const before = text(oldValue);
        const after = text(newValue);
        // A setting that was never filled in and one saved as blank are both "nothing".
        if ((before ?? '') === (after ?? '')) return null;

        const { actor, source } = currentContext();
        const id = Number(insert.run(
            guildId, key, before, after,
            actor?.id ? String(actor.id) : null,
            actor?.name ? String(actor.name).slice(0, 100) : null,
            source
        ).lastInsertRowid);

        if (id % 50 === 0) prune.run(guildId, guildId, KEEP_PER_GUILD);
        return id;
    }

    /** Newest first. Pass the last id you saw as `before` to get the next page. */
    function list(guildId, { limit = 25, before = null, key = null } = {}) {
        const size = Math.min(Math.max(Math.trunc(Number(limit)) || 25, 1), 100);
        const rows = db.prepare(`SELECT * FROM config_history
            WHERE guild_id = ? AND (? IS NULL OR id < ?) AND (? IS NULL OR key = ?)
            ORDER BY id DESC LIMIT ?`).all(guildId, before, before, key, key, size + 1);

        const more = rows.length > size;
        const entries = rows.slice(0, size);
        return { entries, nextBefore: more ? entries.at(-1).id : null };
    }

    function get(guildId, id) {
        return db.prepare('SELECT * FROM config_history WHERE guild_id = ? AND id = ?').get(guildId, id) || null;
    }

    function markReverted(id, revertId) {
        db.prepare('UPDATE config_history SET reverted_by = ? WHERE id = ?').run(revertId, id);
    }

    function latestId(guildId, key) {
        return db.prepare('SELECT MAX(id) AS id FROM config_history WHERE guild_id = ? AND key = ?').get(guildId, key)?.id ?? null;
    }

    return { record, list, get, markReverted, latestId };
};

module.exports.runAs = runAs;
module.exports.KEEP_PER_GUILD = KEEP_PER_GUILD;
