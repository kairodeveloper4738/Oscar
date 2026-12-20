'use strict';

// MESSAGE ACTIVITY SERVICE
//
// Tracks aggregated (not raw-content) message activity per
// guild/user so the bot can expose:
//   - personal statistics (/message)
//   - all-time + daily leaderboards (/lb)
//   - staff activity / daily-goal tracking (/staffactivity)
//   - activity fields inside /userinfo
//
// Design notes (see also PR description in the final chat summary):
//   - Only aggregated counters are stored, never message content.
//   - Two tables: a per-day counter (message_activity_daily) and a
//     rolling total (message_activity_totals). The totals table lets
//     the all-time leaderboard and rank queries run directly off an
//     indexed column instead of summing every daily row for every
//     guild member on every lookup.
//   - Historical daily rows are never deleted, so weekly/monthly
//     aggregates and future features (attendance history, streaks,
//     graphs) can be built directly off message_activity_daily.
//   - "Daily key" is a plain YYYY-MM-DD string computed from the
//     configured activity timezone (config/app.js -> activity.timezone),
//     never the machine's local time and never a bare UTC assumption.

const db = require('./database').db;
const log = require('../utils/logger');
const app = require('../config/app');
const permission = require('../config/permission');

const PAGE_SIZE = 10;

// Schema

db.exec(`
CREATE TABLE IF NOT EXISTS message_activity_daily (
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    date TEXT NOT NULL,
    message_count INTEGER DEFAULT 0,
    created_at INTEGER DEFAULT (strftime('%s','now')),
    updated_at INTEGER DEFAULT (strftime('%s','now')),
    PRIMARY KEY (guild_id, user_id, date)
);

CREATE TABLE IF NOT EXISTS message_activity_totals (
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    total_messages INTEGER DEFAULT 0,
    current_streak INTEGER DEFAULT 0,
    best_streak INTEGER DEFAULT 0,
    last_active_date TEXT,
    last_message_at INTEGER DEFAULT 0,
    created_at INTEGER DEFAULT (strftime('%s','now')),
    updated_at INTEGER DEFAULT (strftime('%s','now')),
    PRIMARY KEY (guild_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_msgact_daily_guild_date
    ON message_activity_daily(guild_id, date);

CREATE INDEX IF NOT EXISTS idx_msgact_daily_guild_date_count
    ON message_activity_daily(guild_id, date, message_count DESC);

CREATE INDEX IF NOT EXISTS idx_msgact_daily_guild_user
    ON message_activity_daily(guild_id, user_id);

CREATE INDEX IF NOT EXISTS idx_msgact_totals_guild_count
    ON message_activity_totals(guild_id, total_messages DESC);
`);

// Date / timezone helpers

const dateKeyFormatters = new Map();

function getDateKeyFormatter(timezone) {
    let formatter = dateKeyFormatters.get(timezone);

    if (!formatter) {
        // en-CA formats as YYYY-MM-DD, exactly the key format we want.
        formatter = new Intl.DateTimeFormat('en-CA', {
            timeZone: timezone,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit'
        });

        dateKeyFormatters.set(timezone, formatter);
    }

    return formatter;
}

function getTimezone() {
    return app.activity?.timezone || 'UTC';
}

function dateKey(timestamp = Date.now(), timezone = getTimezone()) {
    try {
        return getDateKeyFormatter(timezone).format(new Date(timestamp));
    } catch (error) {
        // Invalid timezone in configuration - fall back to UTC rather
        // than crashing every message event.
        log.error(`Invalid ACTIVITY_TIMEZONE "${timezone}", falling back to UTC`, error);
        return getDateKeyFormatter('UTC').format(new Date(timestamp));
    }
}

// Pure calendar-date arithmetic on a YYYY-MM-DD key. Deliberately does
// NOT go back through Date + timezone conversion, so it can never be
// thrown off by DST transitions - a day is always exactly one day.
function addDaysToDateKey(key, delta) {
    const [year, month, day] = key.split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    date.setUTCDate(date.getUTCDate() + delta);

    const y = date.getUTCFullYear();
    const m = String(date.getUTCMonth() + 1).padStart(2, '0');
    const d = String(date.getUTCDate()).padStart(2, '0');

    return `${y}-${m}-${d}`;
}

// Monday-start ISO week, computed with pure calendar arithmetic on the
// date key (see addDaysToDateKey) so it is timezone-safe.
function weekStartDateKey(key) {
    const [year, month, day] = key.split('-').map(Number);
    const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay(); // 0=Sun..6=Sat
    const offsetFromMonday = (weekday + 6) % 7;
    return addDaysToDateKey(key, -offsetFromMonday);
}

function monthStartDateKey(key) {
    return `${key.slice(0, 7)}-01`;
}

// Tracking (write path)

const upsertDailyStmt = db.prepare(`
    INSERT INTO message_activity_daily (guild_id, user_id, date, message_count, updated_at)
    VALUES (?, ?, ?, 1, strftime('%s','now'))
    ON CONFLICT(guild_id, user_id, date) DO UPDATE SET
        message_count = message_count + 1,
        updated_at = excluded.updated_at
`);

const getTotalsStmt = db.prepare(
    'SELECT * FROM message_activity_totals WHERE guild_id = ? AND user_id = ?'
);

const upsertTotalsStmt = db.prepare(`
    INSERT INTO message_activity_totals
        (guild_id, user_id, total_messages, current_streak, best_streak, last_active_date, last_message_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, strftime('%s','now'))
    ON CONFLICT(guild_id, user_id) DO UPDATE SET
        total_messages = excluded.total_messages,
        current_streak = excluded.current_streak,
        best_streak = excluded.best_streak,
        last_active_date = excluded.last_active_date,
        last_message_at = excluded.last_message_at,
        updated_at = excluded.updated_at
`);

// Single atomic write per message: one daily upsert + one totals
// upsert. better-sqlite3 executes synchronously, so this never
// interleaves with another JS call - wrapping it in a transaction
// only batches the two statements into a single disk commit.
const trackMessageTxn = db.transaction((guildId, userId, today) => {
    upsertDailyStmt.run(guildId, userId, today);

    const existing = getTotalsStmt.get(guildId, userId);
    const previousTotal = existing?.total_messages || 0;
    const previousStreak = existing?.current_streak || 0;
    const bestStreak = existing?.best_streak || 0;
    const lastActiveDate = existing?.last_active_date || null;

    let currentStreak = previousStreak;

    if (lastActiveDate === today) {
        // Already counted a message today - streak does not change.
        currentStreak = previousStreak || 1;
    } else if (lastActiveDate === addDaysToDateKey(today, -1)) {
        // Consecutive day.
        currentStreak = previousStreak + 1;
    } else {
        // First message ever, or the streak was broken.
        currentStreak = 1;
    }

    upsertTotalsStmt.run(
        guildId,
        userId,
        previousTotal + 1,
        currentStreak,
        Math.max(bestStreak, currentStreak),
        today,
        Date.now()
    );
});

/**
 * Record one tracked message. Safe to call on every guild message;
 * callers are expected to already have filtered out bots, DMs,
 * webhooks and system messages.
 */
function trackMessage(guildId, userId, timestamp = Date.now()) {
    const today = dateKey(timestamp);
    trackMessageTxn(guildId, userId, today);
}

// Read path - personal statistics

const dailyCountStmt = db.prepare(
    'SELECT message_count FROM message_activity_daily WHERE guild_id = ? AND user_id = ? AND date = ?'
);

const rangeSumStmt = db.prepare(
    'SELECT COALESCE(SUM(message_count), 0) AS total FROM message_activity_daily WHERE guild_id = ? AND user_id = ? AND date >= ? AND date <= ?'
);

const allTimeRankStmt = db.prepare(`
    SELECT COUNT(*) + 1 AS rank FROM message_activity_totals
    WHERE guild_id = ? AND (
        total_messages > ?
        OR (total_messages = ? AND user_id < ?)
    )
`);

const dailyRankStmt = db.prepare(`
    SELECT COUNT(*) + 1 AS rank FROM message_activity_daily
    WHERE guild_id = ? AND date = ? AND (
        message_count > ?
        OR (message_count = ? AND user_id < ?)
    )
`);

function getTotals(guildId, userId) {
    return (
        getTotalsStmt.get(guildId, userId) || {
            total_messages: 0,
            current_streak: 0,
            best_streak: 0,
            last_active_date: null,
            last_message_at: 0
        }
    );
}

function getAllTimeRank(guildId, userId) {
    const totals = getTotals(guildId, userId);

    if (!totals.total_messages) {
        return null; // Unranked - never sent a tracked message.
    }

    const row = allTimeRankStmt.get(
        guildId,
        totals.total_messages,
        totals.total_messages,
        userId
    );

    return row?.rank || null;
}

function getDailyRank(guildId, userId, day = dateKey()) {
    const row = dailyCountStmt.get(guildId, userId, day);
    const count = row?.message_count || 0;

    if (!count) {
        return null;
    }

    const rankRow = dailyRankStmt.get(guildId, day, count, count, userId);
    return rankRow?.rank || null;
}

/**
 * Full statistics bundle used by /message and /userinfo.
 */
function getUserStats(guildId, userId, referenceTimestamp = Date.now()) {
    const today = dateKey(referenceTimestamp);
    const weekStart = weekStartDateKey(today);
    const monthStart = monthStartDateKey(today);

    const totals = getTotals(guildId, userId);

    const todayCount = dailyCountStmt.get(guildId, userId, today)?.message_count || 0;
    const weekCount = rangeSumStmt.get(guildId, userId, weekStart, today).total;
    const monthCount = rangeSumStmt.get(guildId, userId, monthStart, today).total;

    return {
        today: todayCount,
        week: weekCount,
        month: monthCount,
        allTime: totals.total_messages,
        currentStreak: totals.total_messages ? totals.current_streak : 0,
        bestStreak: totals.best_streak,
        rank: getAllTimeRank(guildId, userId)
    };
}

// Read path - leaderboards

const allTimeCountStmt = db.prepare(
    'SELECT COUNT(*) AS count FROM message_activity_totals WHERE guild_id = ? AND total_messages > 0'
);

const allTimePageStmt = db.prepare(`
    SELECT user_id, total_messages AS count FROM message_activity_totals
    WHERE guild_id = ? AND total_messages > 0
    ORDER BY total_messages DESC, user_id ASC
    LIMIT ? OFFSET ?
`);

const dailyCountAllStmt = db.prepare(
    'SELECT COUNT(*) AS count FROM message_activity_daily WHERE guild_id = ? AND date = ? AND message_count > 0'
);

const dailyPageStmt = db.prepare(`
    SELECT user_id, message_count AS count FROM message_activity_daily
    WHERE guild_id = ? AND date = ? AND message_count > 0
    ORDER BY message_count DESC, user_id ASC
    LIMIT ? OFFSET ?
`);

function clampPage(page, totalPages) {
    if (!Number.isFinite(page) || page < 1) return 1;
    if (totalPages > 0 && page > totalPages) return totalPages;
    return page;
}

/**
 * All-time message leaderboard, guild-scoped, paginated and sorted
 * database-side. Ties break deterministically by ascending user ID.
 */
function getAllTimeLeaderboardPage(guildId, page = 1, pageSize = PAGE_SIZE) {
    const totalCount = allTimeCountStmt.get(guildId).count;
    const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
    const safePage = clampPage(page, totalPages);
    const offset = (safePage - 1) * pageSize;

    const rows = allTimePageStmt.all(guildId, pageSize, offset);

    return { rows, page: safePage, totalPages, totalCount };
}

/**
 * Daily message leaderboard for a specific date key (defaults to
 * "today" in the configured activity timezone).
 */
function getDailyLeaderboardPage(guildId, day = dateKey(), page = 1, pageSize = PAGE_SIZE) {
    const totalCount = dailyCountAllStmt.get(guildId, day).count;
    const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
    const safePage = clampPage(page, totalPages);
    const offset = (safePage - 1) * pageSize;

    const rows = dailyPageStmt.all(guildId, day, pageSize, offset);

    return { rows, page: safePage, totalPages, totalCount, day };
}

// Staff activity / daily goals

// Sensible out-of-the-box staff role set for guilds that have not yet
// chosen staff roles on the dashboard, mirroring the same role aggregation
// utils/permissions.js already uses for moderation checks.
function defaultStaffRoleIds() {
    return [
        ...new Set([
            ...requiredStaffRoleIds(),
            ...app.staffRoleIds,
            ...Object.values(permission.roles || {})
        ])
    ];
}

// Roles that always count for staff activity (config/app.js ->
// activity.staffRoleIds). Kept separate from the permission roles in
// config/permission.js: being tracked for activity grants no command
// access, and a tracked role does not have to be a moderation role.
function requiredStaffRoleIds() {
    return [...(app.activity?.staffRoleIds || [])];
}

function getStaffRoleIds(guildConfig) {
    const configured = String(guildConfig?.staff_activity_role_ids || '')
        .split(',')
        .map(id => id.trim())
        .filter(Boolean);

    // A guild that has chosen staff roles on the dashboard replaces the
    // fallback defaults with its own list, but the required roles are
    // always included on top of it so they can never silently drop out.
    return configured.length
        ? [...new Set([...requiredStaffRoleIds(), ...configured])]
        : defaultStaffRoleIds();
}

function getDailyGoal(guildConfig) {
    const goal = Number(guildConfig?.daily_message_goal);
    return Number.isFinite(goal) && goal > 0 ? goal : app.activity.defaultDailyMessageGoal;
}

function isStaffActivityEnabled(guildConfig) {
    return !!guildConfig?.staff_activity_enabled;
}

const GOAL_THRESHOLDS = [
    { max: 24, emoji: '🔴', label: 'Very Low' },
    { max: 49, emoji: '🟠', label: 'Low' },
    { max: 79, emoji: '🟡', label: 'Progressing' },
    { max: 99, emoji: '🟢', label: 'Almost There' },
    { max: Infinity, emoji: '✅', label: 'Completed' }
];

/**
 * Centralized goal-status calculation so the thresholds only live in
 * one place. `count` is never capped - only the percentage used to
 * pick a bracket is capped for display purposes.
 */
function getGoalStatus(count, goal) {
    const safeGoal = goal > 0 ? goal : 1;
    const percent = (count / safeGoal) * 100;
    const bracketPercent = Math.min(percent, 999);

    const bracket =
        GOAL_THRESHOLDS.find(t => bracketPercent <= t.max) ||
        GOAL_THRESHOLDS[GOAL_THRESHOLDS.length - 1];

    return {
        percent,
        completed: count >= safeGoal,
        emoji: bracket.emoji,
        label: bracket.label
    };
}

/**
 * Builds today's (or a given date's) staff activity report for a
 * guild. `guild` must be a discord.js Guild so member/role caches can
 * be used instead of per-member API calls.
 */
function getStaffActivityReport(guild, guildConfig, day = dateKey()) {
    const staffRoleIds = getStaffRoleIds(guildConfig);
    const goal = getDailyGoal(guildConfig);

    const staffIds = new Set();

    for (const roleId of staffRoleIds) {
        const role = guild.roles.cache.get(roleId);
        if (!role) continue;

        for (const member of role.members.values()) {
            if (!member.user.bot) {
                staffIds.add(member.id);
            }
        }
    }

    if (!staffIds.size) {
        return { goal, day, members: [], completed: 0, total: 0 };
    }

    // One query for every staff member's count today instead of one
    // query per member.
    const placeholders = [...staffIds].map(() => '?').join(',');

    const rows = db
        .prepare(
            `SELECT user_id, message_count FROM message_activity_daily
             WHERE guild_id = ? AND date = ? AND user_id IN (${placeholders})`
        )
        .all(guild.id, day, ...staffIds);

    const countByUser = new Map(rows.map(r => [r.user_id, r.message_count]));

    const members = [...staffIds]
        .map(userId => {
            const count = countByUser.get(userId) || 0;
            const status = getGoalStatus(count, goal);
            return { userId, count, goal, ...status };
        })
        .sort((a, b) => b.count - a.count);

    const completed = members.filter(m => m.completed).length;

    return { goal, day, members, completed, total: members.length };
}

module.exports = {
    PAGE_SIZE,
    dateKey,
    addDaysToDateKey,
    weekStartDateKey,
    monthStartDateKey,
    trackMessage,
    getTotals,
    getUserStats,
    getAllTimeRank,
    getDailyRank,
    getAllTimeLeaderboardPage,
    getDailyLeaderboardPage,
    getStaffRoleIds,
    requiredStaffRoleIds,
    getDailyGoal,
    isStaffActivityEnabled,
    getGoalStatus,
    getStaffActivityReport
};
