'use strict';

// A counts-only record of which commands get used: the command name, the server,
// how many times and when it was last used. It never stores who used it.
// Counts are kept in memory and written once a minute, so a busy server does not
// cause a database write for every command.

const db = require('./database');

const FLUSH_MS = 60 * 1000;
let pending = new Map();
let timer = null;

function record(guildId, command, now = Date.now()) {
    if (!guildId || !command) return;

    const key = `${guildId}\u0000${command}`;
    const entry = pending.get(key) ?? { guildId, command, uses: 0, last: now };
    entry.uses += 1;
    entry.last = now;
    pending.set(key, entry);
}

function flush() {
    if (!pending.size) return 0;

    const batch = [...pending.values()];
    pending = new Map();

    const upsert = db.db.prepare(
        'INSERT INTO command_usage(guild_id, command, uses, last_used) VALUES(?,?,?,?) ' +
        'ON CONFLICT(guild_id, command) DO UPDATE SET uses=uses+excluded.uses, last_used=excluded.last_used'
    );
    db.db.transaction(rows => { for (const r of rows) upsert.run(r.guildId, r.command, r.uses, r.last); })(batch);
    return batch.length;
}

function start() {
    if (timer) return;
    timer = setInterval(() => { try { flush(); } catch { /* the next flush tries again */ } }, FLUSH_MS);
    timer.unref?.();
    process.once('beforeExit', () => { try { flush(); } catch { /* nothing to do */ } });
}

module.exports = { record, flush, start };
