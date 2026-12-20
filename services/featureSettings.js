'use strict';

// Small per-server settings for features that do not need a table of their own.
// Values are stored as JSON, so they can be text, numbers, true or false, or lists.

const db = require('./database');

function get(guildId, feature, key, fallback = null) {
    const row = db.db.prepare('SELECT value FROM feature_settings WHERE guild_id=? AND feature=? AND key=?').get(guildId, feature, key);
    if (!row) return fallback;

    try { return JSON.parse(row.value); } catch { return fallback; }
}

function set(guildId, feature, key, value) {
    if (value === null || value === undefined) return remove(guildId, feature, key);

    db.db.prepare(
        'INSERT INTO feature_settings(guild_id, feature, key, value) VALUES(?,?,?,?) ' +
        'ON CONFLICT(guild_id, feature, key) DO UPDATE SET value=excluded.value'
    ).run(guildId, feature, key, JSON.stringify(value));
}

const remove = (guildId, feature, key) =>
    db.db.prepare('DELETE FROM feature_settings WHERE guild_id=? AND feature=? AND key=?').run(guildId, feature, key).changes > 0;

/** True unless staff switched the feature off, or it is off by default and staff never switched it on. */
const isEnabled = (guildId, feature, defaultOn = true) => get(guildId, feature, 'enabled', defaultOn) !== false;

const setEnabled = (guildId, feature, on) => set(guildId, feature, 'enabled', !!on);

const hasAny = (guildId, feature) =>
    !!db.db.prepare('SELECT 1 FROM feature_settings WHERE guild_id=? AND feature=? LIMIT 1').get(guildId, feature);

module.exports = { get, set, remove, isEnabled, setEnabled, hasAny };
