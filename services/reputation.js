'use strict';

// REPUTATION
//
// Members can give each other a point of reputation, once per cooldown
// period, never to themselves or to bots.

const db = require('./database');

const COOLDOWN_MS = 12 * 60 * 60 * 1000;
const MAX_REASON = 200;

const points = (guildId, userId) =>
    db.db.prepare('SELECT points FROM reputation WHERE guild_id=? AND user_id=?').get(guildId, userId)?.points ?? 0;

function cooldownLeft(guildId, giverId, now = Date.now()) {
    const last = db.db.prepare('SELECT MAX(created_at) AS t FROM reputation_log WHERE guild_id=? AND giver_id=?').get(guildId, giverId)?.t;
    if (!last) return 0;
    return Math.max(0, COOLDOWN_MS - (now - last));
}

/** Returns { ok: true, points } or { ok: false, reason, retryMs? }. */
function give({ guildId, giverId, receiverId, receiverIsBot = false, reason = null }, now = Date.now()) {
    if (giverId === receiverId) return { ok: false, reason: 'self' };
    if (receiverIsBot) return { ok: false, reason: 'bot' };

    const wait = cooldownLeft(guildId, giverId, now);
    if (wait) return { ok: false, reason: 'cooldown', retryMs: wait };

    const apply = db.db.transaction(() => {
        db.db.prepare(
            'INSERT INTO reputation(guild_id, user_id, points) VALUES(?,?,1) ON CONFLICT(guild_id, user_id) DO UPDATE SET points=points+1'
        ).run(guildId, receiverId);

        db.db.prepare('INSERT INTO reputation_log(guild_id, giver_id, receiver_id, reason, created_at) VALUES(?,?,?,?,?)')
            .run(guildId, giverId, receiverId, reason ? reason.slice(0, MAX_REASON) : null, now);
    });

    apply();
    return { ok: true, points: points(guildId, receiverId) };
}

const leaderboard = (guildId, limit = 10) =>
    db.db.prepare('SELECT user_id, points FROM reputation WHERE guild_id=? AND points>0 ORDER BY points DESC, user_id LIMIT ?').all(guildId, limit);

const recent = (guildId, userId, limit = 5) =>
    db.db.prepare('SELECT giver_id, reason, created_at FROM reputation_log WHERE guild_id=? AND receiver_id=? ORDER BY created_at DESC LIMIT ?').all(guildId, userId, limit);

function rankOf(guildId, userId) {
    const mine = points(guildId, userId);
    if (!mine) return null;
    return 1 + db.db.prepare('SELECT COUNT(*) AS n FROM reputation WHERE guild_id=? AND points>?').get(guildId, mine).n;
}

module.exports = { COOLDOWN_MS, MAX_REASON, points, cooldownLeft, give, leaderboard, recent, rankOf };
