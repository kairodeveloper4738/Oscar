'use strict';

// VERSIONED MIGRATIONS
//
// New tables and columns are added here, one numbered step at a time, instead
// of running on every start. Each step runs once, inside a transaction: if it
// fails nothing from that step is kept and Oscar stops with a clear error
// instead of starting on a half-changed database. Applied steps are listed in
// schema_migrations.
//
// The older tables in database.js and schemaExtra.js stay as they are. They
// are safe to repeat, so they are not rewritten. Add new work below, never
// edit a step that has shipped, and keep the numbers in order.

const MIGRATIONS = [
    {
        version: 1,
        name: 'baseline',
        // Marks a database made by database.js and schemaExtra.js. Nothing to change.
        up() {}
    },
    {
        version: 2,
        name: 'config_history',
        up(db) {
            db.exec(`
CREATE TABLE config_history(
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 guild_id TEXT NOT NULL,
 key TEXT NOT NULL,
 old_value TEXT,
 new_value TEXT,
 actor_id TEXT,
 actor_name TEXT,
 source TEXT NOT NULL DEFAULT 'bot',
 reverted_by INTEGER,
 created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);
CREATE INDEX idx_config_history_guild ON config_history(guild_id, id DESC);
CREATE INDEX idx_config_history_key ON config_history(guild_id, key, id DESC);
`);
        }
    }
];

/** Applies every step that has not run yet. Returns the versions that ran. */
function run(db, list = MIGRATIONS) {
    db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations(
 version INTEGER PRIMARY KEY,
 name TEXT NOT NULL,
 applied_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
)`);

    const versions = list.map(m => m.version);
    if (new Set(versions).size !== versions.length || versions.some((v, i) => i && v <= versions[i - 1])) {
        throw new Error('Migration versions must be unique and in increasing order');
    }

    const applied = new Set(db.prepare('SELECT version FROM schema_migrations').all().map(r => r.version));
    const ran = [];

    for (const migration of list) {
        if (applied.has(migration.version)) continue;

        db.exec('BEGIN');
        try {
            migration.up(db);
            db.prepare('INSERT INTO schema_migrations(version, name) VALUES(?, ?)').run(migration.version, migration.name);
            db.exec('COMMIT');
        } catch (error) {
            db.exec('ROLLBACK');
            error.message = `Migration ${migration.version} (${migration.name}) failed and was rolled back: ${error.message}`;
            throw error;
        }

        ran.push(migration.version);
    }

    return ran;
}

module.exports = { MIGRATIONS, run };
