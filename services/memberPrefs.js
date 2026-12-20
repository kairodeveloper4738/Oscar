'use strict';

// What each member chose for themselves in one server: quiet hours, their time
// zone and how Oscar may contact them. Every feature that sends a DM asks here first.

const db = require('./database');
const { parseOffset } = require('./scheduledEvents');

const DM_LEVELS = ['never', 'important', 'everything'];
const DEFAULTS = { quiet_start: null, quiet_end: null, tz: null, dm_level: 'important' };

function get(guildId, userId) {
    const row = db.db.prepare('SELECT * FROM member_prefs WHERE guild_id=? AND user_id=?').get(guildId, userId);
    return { ...DEFAULTS, ...(row ?? {}), guild_id: guildId, user_id: userId };
}

function set(guildId, userId, patch) {
    const next = { ...get(guildId, userId), ...patch };

    db.db.prepare(
        'INSERT INTO member_prefs(guild_id, user_id, quiet_start, quiet_end, tz, dm_level) VALUES(?,?,?,?,?,?) ' +
        'ON CONFLICT(guild_id, user_id) DO UPDATE SET quiet_start=excluded.quiet_start, quiet_end=excluded.quiet_end, tz=excluded.tz, dm_level=excluded.dm_level'
    ).run(guildId, userId, next.quiet_start, next.quiet_end, next.tz, next.dm_level);

    return next;
}

const clearQuiet = (guildId, userId) => set(guildId, userId, { quiet_start: null, quiet_end: null });

/** "22:30" or "6" to minutes after midnight. Returns null when it is not a time of day. */
function parseClock(input) {
    const m = /^\s*(\d{1,2})(?::(\d{2}))?\s*$/.exec(String(input ?? ''));
    if (!m) return null;

    const hours = Number(m[1]);
    const minutes = Number(m[2] ?? 0);
    return hours > 23 || minutes > 59 ? null : hours * 60 + minutes;
}

const formatClock = minutes => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/**
 * A time zone is either a name such as Europe/London (which follows daylight saving)
 * or a fixed offset such as +05:45. Returns { ok, tz } or { ok: false }.
 */
function parseZone(input) {
    const text = String(input ?? '').trim();
    if (!text) return { ok: false };

    if (/^(?:utc|gmt)?\s*[+-]?\d/i.test(text)) {
        const offset = parseOffset(text);
        if (offset === null) return { ok: false };
        const sign = offset < 0 ? '-' : '+';
        const abs = Math.abs(offset);
        return { ok: true, tz: `${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}` };
    }

    try {
        new Intl.DateTimeFormat('en-GB', { timeZone: text });
        return { ok: true, tz: text };
    } catch {
        return { ok: false };
    }
}

/** Removes everything stored about a member in this server. Returns what was removed. */
function deleteAll(guildId, userId) {
    const prefs = db.db.prepare('DELETE FROM member_prefs WHERE guild_id=? AND user_id=?').run(guildId, userId).changes;
    const capsules = db.db.prepare('DELETE FROM time_capsules WHERE guild_id=? AND user_id=?').run(guildId, userId).changes;
    const feedback = db.db.prepare('DELETE FROM feedback_responses WHERE guild_id=? AND user_id=?').run(guildId, userId).changes;
    db.db.prepare('DELETE FROM feedback_state WHERE guild_id=? AND user_id=?').run(guildId, userId);
    return { prefs, capsules, feedback };
}

/** Everything stored about a member here, as plain data they can download. */
function exportData(guildId, userId) {
    const prefs = db.db.prepare('SELECT quiet_start, quiet_end, tz, dm_level FROM member_prefs WHERE guild_id=? AND user_id=?').get(guildId, userId) ?? null;
    const capsules = db.db.prepare('SELECT id, channel_id, content, created_at, post_at FROM time_capsules WHERE guild_id=? AND user_id=? ORDER BY post_at').all(guildId, userId);
    const tempRoles = db.db.prepare('SELECT role_id, granted_at, expires_at FROM temp_roles WHERE guild_id=? AND user_id=?').all(guildId, userId);

    const feedback = db.db.prepare('SELECT id, kind, rating, topic, reason, comment, anonymous, created_at FROM feedback_responses WHERE guild_id=? AND user_id=? ORDER BY created_at').all(guildId, userId);

    return { guildId, userId, exportedAt: new Date().toISOString(), preferences: prefs, timeCapsules: capsules, temporaryRoles: tempRoles, feedback };
}

/** True when Oscar may DM this member at the given importance ('important' or 'everything'). */
function allowsDm(guildId, userId, importance = 'everything') {
    const level = get(guildId, userId).dm_level;
    if (level === 'never') return false;
    return level === 'everything' || importance === 'important';
}

module.exports = { DM_LEVELS, get, set, clearQuiet, parseClock, formatClock, parseZone, deleteAll, exportData, allowsDm };
