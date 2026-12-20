'use strict';

// SNIPE SERVICE
//
// Backs /snipe: remembers recently deleted guild messages for the
// current day so staff can see what was removed.
//
// Design notes:
//   - Persistence lives in the snipe_messages table (services/
//     database.js), never an in-memory Map, so records survive a
//     restart.
//   - Messages are captured when they are CREATED (captureMessage,
//     called from events/messageCreate.js). Discord's message cache
//     is not reliable, so by the time messageDelete fires the content
//     may already be gone; the stored copy is what makes recovery
//     dependable.
//   - Retention is bounded: deleted rows are kept for the current day
//     in the configured activity timezone (config/app.js ->
//     activity.timezone, same as message/staff activity), never-deleted
//     rows for 24h. Reads filter on the same day boundary, so a stale
//     row can never be shown even if a cleanup has not run yet.
//   - messageDelete does NOT say who deleted a message. The author is
//     recorded as the author, never as the deleter. A deleter is only
//     recorded when exactly one audit log entry can be matched with
//     evidence (see resolveDeleterBatch); otherwise it stays unknown.
//   - Nothing in here may throw into an event handler: every entry
//     point catches and logs through utils/logger.

const { AuditLogEvent, PermissionFlagsBits } = require('discord.js');

const db = require('./database');
const messageActivity = require('./messageActivity');
const app = require('../config/app');
const log = require('../utils/logger');

// Constants

// Discord's maximum message length (Nitro). Longer content cannot exist.
const MAX_CONTENT_LENGTH = 4000;

// Attachment metadata only; the files themselves are never downloaded.
const MAX_ATTACHMENTS = 10;

// Largest numeric `count` /snipe accepts. `all` is separate and paginated.
const MAX_COUNT = 10;

// How long a message that has NOT been deleted stays in the cache. Must
// cover a message sent late one day and deleted early the next.
const PENDING_RETENTION_MS = 24 * 60 * 60 * 1000;

const CLEANUP_INTERVAL_MS = 60 * 60 * 1000;

// Audit log entries show up shortly after the delete event, so lookups
// are delayed and batched per guild (one fetch per batch, which also
// keeps us well inside Discord's rate limits).
const AUDIT_DELAY_MS = 1500;
const AUDIT_FETCH_LIMIT = 25;

// A never-before-seen audit entry only counts as evidence if it was
// created around the time of the deletion.
const AUDIT_FRESH_WINDOW_MS = 15 * 1000;

// Timezone / "today"

function activityTimezone() {
    const timezone = app.activity?.timezone || 'UTC';

    try {
        new Intl.DateTimeFormat('en-US', { timeZone: timezone });
        return timezone;
    } catch {
        // Same fallback messageActivity.dateKey applies for a bad
        // ACTIVITY_TIMEZONE, so both always agree on what "today" is.
        return 'UTC';
    }
}

/**
 * Epoch ms of the first instant of the calendar day containing
 * `timestamp` in the activity timezone.
 *
 * Found by searching for the earliest instant whose date key (the same
 * YYYY-MM-DD key message activity uses) equals the day's key, rather
 * than doing offset arithmetic, so DST transitions and half-hour
 * offsets cannot shift the boundary. Never uses the machine's local
 * timezone.
 */
function dayStartMs(timestamp = Date.now(), timezone = activityTimezone()) {
    const key = messageActivity.dateKey(timestamp, timezone);

    // Calendar days are at most 25h long, so 27h back is always a
    // previous day (predicate false) and `timestamp` itself is always
    // today (predicate true).
    let low = timestamp - 27 * 60 * 60 * 1000;
    let high = timestamp;

    while (high - low > 1) {
        const mid = Math.floor((low + high) / 2);

        if (messageActivity.dateKey(mid, timezone) === key) {
            high = mid;
        } else {
            low = mid;
        }
    }

    return high;
}

// Capture

function clipContent(content) {
    return String(content || '').slice(0, MAX_CONTENT_LENGTH);
}

function serializeAttachments(message) {
    const values = message?.attachments?.values?.();

    if (!values) {
        return null;
    }

    const list = [...values].slice(0, MAX_ATTACHMENTS).map(attachment => ({
        name: attachment.name || 'attachment',
        url: attachment.url,
        size: attachment.size ?? null,
        contentType: attachment.contentType || null
    })).filter(attachment => attachment.url);

    return list.length ? JSON.stringify(list) : null;
}

function parseAttachments(json) {
    if (!json) {
        return [];
    }

    try {
        const list = JSON.parse(json);
        return Array.isArray(list) ? list : [];
    } catch {
        return [];
    }
}

/**
 * Remember a newly created guild message so it can be recovered if it
 * is deleted later. Callers (events/messageCreate.js) have already
 * filtered out bots, DMs, webhooks and system messages. Messages with
 * neither text nor attachments are not stored - there would be nothing
 * to show.
 */
function captureMessage(message) {
    try {
        const guildId = message.guildId || message.guild?.id;
        const authorId = message.author?.id;

        if (!guildId || !authorId || message.author?.bot) {
            return false;
        }

        const content = clipContent(message.content);
        const attachments = serializeAttachments(message);

        if (!content && !attachments) {
            return false;
        }

        return db.snipeCapture(guildId, {
            messageId: message.id,
            channelId: message.channelId || message.channel?.id,
            authorId,
            content,
            attachments,
            createdAt: message.createdTimestamp || Date.now()
        });

    } catch (error) {
        log.error('Snipe capture failed', error);
        return false;
    }
}

// Deletion

/**
 * Record that a message was deleted. Synchronous and fast (one
 * transaction) so it never delays other messageDelete handling; the
 * slow audit-log lookup is scheduled separately and never awaited.
 *
 * `message` may be a partial: whatever the event does not provide is
 * filled in from the copy captured at creation time. If the author
 * cannot be established from either, nothing is recorded - a row
 * without a reliable author would be misleading.
 *
 * @param {object} message
 * @param {{ resolveDeleter?: boolean }} [options]
 */
function recordDeletion(message, { resolveDeleter = true } = {}) {
    try {
        const guildId = message.guildId || message.guild?.id;

        if (!guildId || message.author?.bot) {
            return null;
        }

        const stored = db.getSnipe(guildId, message.id);
        const authorId = stored?.author_id || message.author?.id;

        if (!authorId) {
            return null;
        }

        // Fresher content from the event wins (it reflects edits);
        // otherwise the stored copy is used by the database layer.
        const content = clipContent(message.content);
        const attachments = serializeAttachments(message);

        if (!content && !attachments && !stored?.content && !stored?.attachments) {
            return null;
        }

        const row = db.snipeRecordDeletion(
            guildId,
            {
                messageId: message.id,
                channelId: stored?.channel_id || message.channelId || message.channel?.id,
                authorId,
                content,
                attachments,
                createdAt: stored?.created_at || message.createdTimestamp || Date.now()
            },
            Date.now()
        );

        if (!row) {
            return null; // Duplicate delete event.
        }

        if (resolveDeleter && message.guild) {
            scheduleDeleterLookup(message.guild, row);
        }

        return row;

    } catch (error) {
        log.error('Snipe deletion tracking failed', error);
        return null;
    }
}

/**
 * messageDeleteBulk (used by /clear and /purge). Discord's audit log
 * does not identify which message belonged to which bulk entry, so no
 * deleter lookup is attempted - the deleter stays unknown.
 */
function recordBulkDeletion(messages) {
    let recorded = 0;

    for (const message of messages.values()) {
        if (recordDeletion(message, { resolveDeleter: false })) {
            recorded++;
        }
    }

    return recorded;
}

// DELETER RESOLUTION (audit log)
//
// Discord's MessageDelete audit entries identify the executor, the
// target (the message AUTHOR) and the channel, but NOT the message id.
// Consecutive deletions by the same executor of the same author's
// messages in the same channel are folded into ONE entry whose
// `extra.count` goes up. Self-deletions create no entry at all.
//
// So a deletion is only attributed when there is positive evidence:
//   - the entry is new (created around the deletion time) or its
//     count increased since we last looked, AND
//   - it matches the message's author and channel, AND
//   - it is the ONLY such entry for that author/channel, AND
//   - the increase equals the number of deletions of that
//     author/channel waiting to be matched.
// Anything else (self-delete, two moderators at once, deletions we
// never saw, no ViewAuditLog permission, API error) stays unknown.

// guildId -> { guild, items[], timer }: deletions waiting for a lookup.
const pendingLookups = new Map();

// guildId -> Promise: serializes batches so the count snapshot below
// is never read and written by two lookups at once.
const lookupChains = new Map();

// guildId -> Map(entryId -> last seen count).
const auditSnapshots = new Map();

function scheduleDeleterLookup(guild, row) {
    let state = pendingLookups.get(guild.id);

    if (!state) {
        state = { guild, items: [], timer: null };
        pendingLookups.set(guild.id, state);

        state.timer = setTimeout(() => {
            pendingLookups.delete(guild.id);

            const chain = (lookupChains.get(guild.id) || Promise.resolve())
                .then(() => resolveDeleterBatch(state.guild, state.items))
                .catch(error => {
                    log.error('Snipe deleter lookup failed', error);
                });

            lookupChains.set(guild.id, chain);
        }, AUDIT_DELAY_MS);

        state.timer.unref?.();
    }

    state.items.push({
        messageId: row.message_id,
        authorId: row.author_id,
        channelId: row.channel_id,
        deletedAt: row.deleted_at
    });
}

/**
 * Resolve deleters for a batch of recorded deletions in one guild.
 * Exposed for tests; normally reached through scheduleDeleterLookup.
 * Returns the number of rows a deleter was recorded for.
 */
async function resolveDeleterBatch(guild, items) {
    if (!items.length) {
        return 0;
    }

    const me = guild.members?.me;

    if (!me?.permissions?.has?.(PermissionFlagsBits.ViewAuditLog)) {
        // Cannot look; leave every deleter unknown.
        return 0;
    }

    const logs = await guild.fetchAuditLogs({
        type: AuditLogEvent.MessageDelete,
        limit: AUDIT_FETCH_LIMIT
    });

    const previous = auditSnapshots.get(guild.id);
    const current = new Map();
    const earliestDeletion = Math.min(...items.map(item => item.deletedAt));

    // How many deletions each entry accounts for since we last looked.
    const entries = [];

    for (const entry of logs.entries.values()) {
        const count = Number(entry.extra?.count ?? 1);
        const seen = previous?.get(entry.id);

        let delta = 0;

        if (seen !== undefined) {
            delta = count - seen;
        } else if (entry.createdTimestamp >= earliestDeletion - AUDIT_FRESH_WINDOW_MS) {
            delta = count;
        }
        // else: an old entry we have no baseline for - not evidence.

        current.set(entry.id, count);

        if (delta > 0) {
            entries.push({
                delta,
                targetId: entry.target?.id,
                channelId: entry.extra?.channel?.id,
                executorId: entry.executorId || entry.executor?.id || null
            });
        }
    }

    auditSnapshots.set(guild.id, current);

    // Group waiting deletions by author + channel.
    const groups = new Map();

    for (const item of items) {
        const key = `${item.authorId}:${item.channelId}`;

        if (!groups.has(key)) {
            groups.set(key, []);
        }

        groups.get(key).push(item);
    }

    let resolved = 0;

    for (const group of groups.values()) {
        const { authorId, channelId } = group[0];

        const candidates = entries.filter(entry =>
            entry.targetId === authorId &&
            entry.channelId === channelId
        );

        if (
            candidates.length !== 1 ||
            candidates[0].delta !== group.length ||
            !candidates[0].executorId
        ) {
            continue;
        }

        for (const item of group) {
            if (db.snipeSetDeleter(guild.id, item.messageId, candidates[0].executorId)) {
                resolved++;
            }
        }
    }

    return resolved;
}

// Query

/**
 * Deleted messages for the current day (activity timezone), newest
 * first, scoped to one guild.
 *
 * @param {string} guildId
 * @param {{ limit?: number, all?: boolean, authorId?: string|null }} [options]
 *   limit - newest N rows (ignored when `all` is set)
 *   all   - every deleted message for the day
 * @returns {{ rows: object[], total: number, day: string }}
 */
function getDeleted(guildId, { limit = 1, all = false, authorId = null } = {}) {
    const now = Date.now();
    const since = dayStartMs(now);

    const total = db.snipeDeletedCount(guildId, { since, authorId });

    const rows = total
        ? db.snipeDeleted(guildId, {
            since,
            authorId,
            limit: all ? total : Math.max(1, limit)
        })
        : [];

    return {
        rows: rows.map(row => ({ ...row, attachmentList: parseAttachments(row.attachments) })),
        total,
        day: messageActivity.dateKey(now, activityTimezone())
    };
}

// Retention

/**
 * Delete expired rows: deleted messages from before today (activity
 * timezone) and never-deleted messages older than 24h. Returns the
 * number of rows removed. Never throws.
 */
function cleanup(now = Date.now()) {
    try {
        return db.snipeCleanup(dayStartMs(now), now - PENDING_RETENTION_MS);
    } catch (error) {
        log.error('Snipe cleanup failed', error);
        return 0;
    }
}

let cleanupTimer = null;

/**
 * Run a cleanup now and then hourly. Reads already filter on the day
 * boundary, so the interval only controls disk usage, not correctness.
 */
function startCleanup() {
    if (cleanupTimer) {
        return;
    }

    cleanup();

    cleanupTimer = setInterval(() => cleanup(), CLEANUP_INTERVAL_MS);
    cleanupTimer.unref?.();
}

module.exports = {
    MAX_COUNT,
    MAX_CONTENT_LENGTH,
    PENDING_RETENTION_MS,
    AUDIT_DELAY_MS,

    dayStartMs,
    captureMessage,
    recordDeletion,
    recordBulkDeletion,
    resolveDeleterBatch,
    getDeleted,
    cleanup,
    startCleanup
};
