'use strict';

// MEMBER FEEDBACK
//
// Members tell the server how it is going, with a rating, a topic and a few words.
// Staff read it in an inbox, mark what they will do about it, and answer by DM.
// A member who sends feedback anonymously stays anonymous: staff never see who it
// was, and the answer still reaches them through Oscar.

const db = require('./database');
const featureSettings = require('./featureSettings');
const messageActivity = require('./messageActivity');

const FEATURE = 'feedback';
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_COMMENT = 1000;
const MIN_GAP_MS = 10 * 60 * 1000;      // between two pieces of feedback from one member
const CHECKIN_MIN_MEMBERS = 30;         // asking three people for a rating is silly
const CHECKIN_ASK_GAP_MS = 30 * DAY_MS; // never more than one request in 30 days
const CHECKIN_AFTER_JOIN = [7 * DAY_MS, 30 * DAY_MS]; // then every 90 days
const CHECKIN_REPEAT_MS = 90 * DAY_MS;
const EXIT_GAP_MS = DAY_MS;
const DEFAULT_RETENTION_DAYS = 180;

const TOPICS = [
    { id: 'community', label: 'Community' },
    { id: 'events', label: 'Events' },
    { id: 'staff', label: 'Staff' },
    { id: 'channels', label: 'Channels' },
    { id: 'bots', label: 'Bots' },
    { id: 'other', label: 'Other' }
];

const EXIT_REASONS = [
    { id: 'noisy', label: 'Too noisy' },
    { id: 'quiet', label: 'Too quiet' },
    { id: 'expected', label: 'Not what I expected' },
    { id: 'friendly', label: 'Not friendly' },
    { id: 'other', label: 'Other' }
];

const STATUSES = [
    { id: 'new', label: 'New' },
    { id: 'planned', label: 'Planned' },
    { id: 'done', label: 'Done' },
    { id: 'wontdo', label: 'Will not do' }
];

const labelOf = (list, id) => list.find(x => x.id === id)?.label ?? null;
const validRating = n => Number.isInteger(n) && n >= 1 && n <= 5;

// Settings

const DEFAULTS = {
    enabled: false,
    inbox_channel_id: null,
    ping_role_id: null,
    welcome_dm: true,
    checkins: true,
    exit_survey: true,
    retention_days: DEFAULT_RETENTION_DAYS
};

function settings(guildId) {
    const out = {};
    for (const [key, fallback] of Object.entries(DEFAULTS)) out[key] = featureSettings.get(guildId, FEATURE, key, fallback);
    return out;
}

const setSetting = (guildId, key, value) => featureSettings.set(guildId, FEATURE, key, value);
const isEnabled = guildId => featureSettings.get(guildId, FEATURE, 'enabled', false) === true;

// Per-member state: welcome, check-in history, opt out

function state(guildId, userId) {
    return db.db.prepare('SELECT * FROM feedback_state WHERE guild_id=? AND user_id=?').get(guildId, userId)
        ?? { guild_id: guildId, user_id: userId, welcomed_at: null, last_asked_at: null, checkins_sent: 0, opted_out: 0, last_response_at: null, exit_asked_at: null };
}

function patchState(guildId, userId, patch) {
    const next = { ...state(guildId, userId), ...patch };
    db.db.prepare(
        'INSERT INTO feedback_state(guild_id, user_id, welcomed_at, last_asked_at, checkins_sent, opted_out, last_response_at, exit_asked_at) VALUES(?,?,?,?,?,?,?,?) ' +
        'ON CONFLICT(guild_id, user_id) DO UPDATE SET welcomed_at=excluded.welcomed_at, last_asked_at=excluded.last_asked_at, checkins_sent=excluded.checkins_sent, ' +
        'opted_out=excluded.opted_out, last_response_at=excluded.last_response_at, exit_asked_at=excluded.exit_asked_at'
    ).run(guildId, userId, next.welcomed_at, next.last_asked_at, next.checkins_sent, next.opted_out, next.last_response_at, next.exit_asked_at);
    return next;
}

const optOut = (guildId, userId) => patchState(guildId, userId, { opted_out: 1 });

// Responses

function create({ guildId, userId, kind = 'feedback', rating, topic = null, reason = null, comment = null, anonymous = false, now = Date.now() }) {
    if (!validRating(rating)) return { ok: false, reason: 'rating' };

    const text = String(comment ?? '').trim().slice(0, MAX_COMMENT) || null;
    const last = state(guildId, userId).last_response_at;
    if (kind === 'feedback' && last && now - last < MIN_GAP_MS) return { ok: false, reason: 'slow', waitMs: MIN_GAP_MS - (now - last) };

    const id = db.db.prepare(
        'INSERT INTO feedback_responses(guild_id, user_id, kind, rating, topic, reason, comment, anonymous, created_at) VALUES(?,?,?,?,?,?,?,?,?)'
    ).run(guildId, userId, kind, rating, topic, reason, text, anonymous || kind === 'exit' ? 1 : 0, now).lastInsertRowid;

    patchState(guildId, userId, { last_response_at: now });
    return { ok: true, id: Number(id) };
}

const get = id => db.db.prepare('SELECT * FROM feedback_responses WHERE id=?').get(id) || null;

function setInboxMessage(id, channelId, messageId) {
    db.db.prepare('UPDATE feedback_responses SET inbox_channel_id=?, inbox_message_id=? WHERE id=?').run(channelId, messageId, id);
}

function setStatus(id, status, byId, now = Date.now()) {
    if (!STATUSES.some(s => s.id === status)) return null;
    db.db.prepare('UPDATE feedback_responses SET status=?, status_by=?, status_at=? WHERE id=?').run(status, byId, now, id);
    return get(id);
}

/** Removes everything a member sent in this server. */
function deleteFor(guildId, userId) {
    const removed = db.db.prepare('DELETE FROM feedback_responses WHERE guild_id=? AND user_id=?').run(guildId, userId).changes;
    db.db.prepare('DELETE FROM feedback_state WHERE guild_id=? AND user_id=?').run(guildId, userId);
    return removed;
}

/** What a member can download: their own entries, without the status staff gave them. */
function exportFor(guildId, userId) {
    return db.db.prepare('SELECT id, kind, rating, topic, reason, comment, anonymous, created_at FROM feedback_responses WHERE guild_id=? AND user_id=? ORDER BY created_at').all(guildId, userId);
}

// Delivery counts, so staff can see why exit survey numbers are lower than leaves

const dayKey = (now = Date.now()) => new Date(now).toISOString().slice(0, 10);

function recordDelivery(guildId, kind, ok, now = Date.now()) {
    db.db.prepare(
        `INSERT INTO feedback_delivery(guild_id, kind, day, sent, failed) VALUES(?,?,?,?,?)
         ON CONFLICT(guild_id, kind, day) DO UPDATE SET sent=sent+excluded.sent, failed=failed+excluded.failed`
    ).run(guildId, kind, dayKey(now), ok ? 1 : 0, ok ? 0 : 1);
}

function summary(guildId, days = 30, now = Date.now()) {
    const since = now - days * DAY_MS;
    const rows = db.db.prepare('SELECT kind, rating, topic, reason FROM feedback_responses WHERE guild_id=? AND created_at>=?').all(guildId, since);

    const count = list => list.reduce((acc, key) => (key ? ((acc[key] = (acc[key] ?? 0) + 1), acc) : acc), {});
    const top = counts => Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 3);
    const average = list => (list.length ? Math.round((list.reduce((n, r) => n + r.rating, 0) / list.length) * 10) / 10 : null);

    const delivery = db.db.prepare('SELECT kind, SUM(sent) AS sent, SUM(failed) AS failed FROM feedback_delivery WHERE guild_id=? AND day>=? GROUP BY kind').all(guildId, dayKey(since));
    const stat = kind => delivery.find(d => d.kind === kind) ?? { sent: 0, failed: 0 };

    return {
        days,
        total: rows.length,
        average: average(rows),
        topics: top(count(rows.filter(r => r.kind !== 'exit').map(r => r.topic))),
        exitReasons: top(count(rows.filter(r => r.kind === 'exit').map(r => r.reason))),
        exits: rows.filter(r => r.kind === 'exit').length,
        exitNotDelivered: Number(stat('exit').failed),
        exitDelivered: Number(stat('exit').sent)
    };
}

// Who is asked for a check-in

/**
 * Members who are due a quick rating right now. Only members who have been active,
 * who have not opted out, who were not asked in the last 30 days, and whose
 * schedule says it is time: about 7 days after joining, then 30, then every 90.
 */
function dueForCheckin(guildId, memberCount, { now = Date.now(), limit = 20 } = {}) {
    if (memberCount < CHECKIN_MIN_MEMBERS) return [];

    const cutoff = messageActivity.dateKey(now - 30 * DAY_MS);
    const rows = db.db.prepare(
        `SELECT j.user_id, j.joined_at, COALESCE(s.checkins_sent, 0) AS sent, s.last_asked_at AS asked
           FROM member_joins j
           JOIN message_activity_totals a ON a.guild_id=j.guild_id AND a.user_id=j.user_id
           LEFT JOIN feedback_state s ON s.guild_id=j.guild_id AND s.user_id=j.user_id
          WHERE j.guild_id=? AND j.joined_at<=? AND a.total_messages>=5 AND a.last_active_date>=?
            AND COALESCE(s.opted_out, 0)=0
          ORDER BY j.joined_at LIMIT 400`
    ).all(guildId, now - CHECKIN_AFTER_JOIN[0], cutoff);

    const due = rows.filter(r => {
        if (r.asked && now - r.asked < CHECKIN_ASK_GAP_MS) return false;
        if (r.sent === 0) return true;
        if (r.sent === 1) return now - r.joined_at >= CHECKIN_AFTER_JOIN[1];
        return !r.asked || now - r.asked >= CHECKIN_REPEAT_MS;
    });

    return due.slice(0, limit).map(r => r.user_id);
}

/** Drops answers older than the server's retention period and old delivery counts. */
function cleanup(now = Date.now()) {
    let removed = 0;
    const guilds = db.db.prepare('SELECT DISTINCT guild_id FROM feedback_responses').all();

    for (const { guild_id } of guilds) {
        const days = Number(featureSettings.get(guild_id, FEATURE, 'retention_days', DEFAULT_RETENTION_DAYS)) || DEFAULT_RETENTION_DAYS;
        removed += db.db.prepare('DELETE FROM feedback_responses WHERE guild_id=? AND created_at<?').run(guild_id, now - days * DAY_MS).changes;
    }

    db.db.prepare('DELETE FROM feedback_delivery WHERE day<?').run(dayKey(now - 400 * DAY_MS));
    return removed;
}

module.exports = {
    FEATURE, TOPICS, EXIT_REASONS, STATUSES, MAX_COMMENT, MIN_GAP_MS, CHECKIN_MIN_MEMBERS, DEFAULT_RETENTION_DAYS,
    labelOf, validRating, settings, setSetting, isEnabled,
    state, patchState, optOut, create, get, setInboxMessage, setStatus, deleteFor, exportFor,
    recordDelivery, summary, dueForCheckin, cleanup
};
