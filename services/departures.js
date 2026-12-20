'use strict';

// JOINS AND DEPARTURES
//
// Two small tables keep the history the leave card needs:
//
//   member_joins       how each member got in (invite, vanity link,
//                      or who added them if they are a bot)
//   member_departures  one row every time someone leaves, with how
//                      they left and who did it
//
// Working out HOW someone left is the tricky part. Discord sends the
// same "member removed" event for a person who clicked Leave, a kick
// and a ban. The only place that tells them apart is the audit log, so
// resolveDeparture() looks there (needs View Audit Log).
//
// When the kick or ban came from one of Oscar's own commands, the
// audit log only says "Oscar did it". The person who actually ran the
// command is stored in mod_cases, so that is used instead.

const { AuditLogEvent, PermissionFlagsBits } = require('discord.js');

const db = require('./database');
const log = require('../utils/logger');

const AUDIT_MAX_AGE_MS = 30000;
const AUDIT_ATTEMPTS = 3;
const AUDIT_RETRY_MS = 800;
const CASE_MAX_AGE_S = 120;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// Servers where we already warned about the audit log, so one
// missing permission does not fill the log on every leave.
const warned = new Set();

// Joins

function recordJoin(guildId, userId, info = {}) {
    db.db.prepare(
        `INSERT INTO member_joins(guild_id, user_id, joined_at, source, inviter_id, code, added_by)
         VALUES(?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(guild_id, user_id) DO UPDATE SET
            joined_at = excluded.joined_at,
            source = excluded.source,
            inviter_id = excluded.inviter_id,
            code = excluded.code,
            added_by = excluded.added_by`
    ).run(
        guildId,
        userId,
        info.joinedAt ?? Date.now(),
        info.source ?? 'unknown',
        info.inviterId ?? null,
        info.code ?? null,
        info.addedBy ?? null
    );
}

function joinOf(guildId, userId) {
    return db.db.prepare('SELECT * FROM member_joins WHERE guild_id=? AND user_id=?').get(guildId, userId) || null;
}

/**
 * Turns what trackJoin() / findBotAdder() found into the row we keep.
 */
function describeJoin(member, { invite, addedBy } = {}) {
    if (member.user?.bot) {
        return { source: 'bot', addedBy: addedBy ?? null };
    }

    if (invite?.vanity) {
        return { source: 'vanity', code: invite.code ?? null };
    }

    if (invite?.inviterId) {
        return { source: 'invite', inviterId: invite.inviterId, code: invite.code ?? null };
    }

    return { source: 'unknown' };
}

// Departures

function record(departure) {
    const result = db.db.prepare(
        `INSERT INTO member_departures(
            guild_id, user_id, username, left_at, joined_at, kind, action,
            moderator_id, reason, case_id, ban_ms, inviter_id, code, source, role_ids
         ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
        departure.guildId,
        departure.userId,
        departure.username ?? null,
        departure.leftAt ?? Date.now(),
        departure.joinedAt ?? null,
        departure.kind ?? 'left',
        departure.action ?? null,
        departure.moderatorId ?? null,
        departure.reason ?? null,
        departure.caseId ?? null,
        departure.banMs ?? 0,
        departure.inviterId ?? null,
        departure.code ?? null,
        departure.source ?? null,
        Array.isArray(departure.roleIds) ? departure.roleIds.join(',') : null
    );

    return Number(result.lastInsertRowid);
}

function previousDepartures(guildId, userId, limit = 5) {
    return db.db.prepare(
        'SELECT * FROM member_departures WHERE guild_id=? AND user_id=? ORDER BY left_at DESC, id DESC LIMIT ?'
    ).all(guildId, userId, limit);
}

function departureCount(guildId, userId) {
    return db.db.prepare(
        'SELECT COUNT(*) AS n FROM member_departures WHERE guild_id=? AND user_id=?'
    ).get(guildId, userId).n;
}

/**
 * Newest first. kind: 'left' | 'kick' | 'ban' | undefined for all.
 */
function recent(guildId, { kind, limit = 10, offset = 0 } = {}) {
    if (kind) {
        return db.db.prepare(
            'SELECT * FROM member_departures WHERE guild_id=? AND kind=? ORDER BY left_at DESC, id DESC LIMIT ? OFFSET ?'
        ).all(guildId, kind, limit, offset);
    }

    return db.db.prepare(
        'SELECT * FROM member_departures WHERE guild_id=? ORDER BY left_at DESC, id DESC LIMIT ? OFFSET ?'
    ).all(guildId, limit, offset);
}

function count(guildId, kind) {
    if (kind) {
        return db.db.prepare('SELECT COUNT(*) AS n FROM member_departures WHERE guild_id=? AND kind=?').get(guildId, kind).n;
    }

    return db.db.prepare('SELECT COUNT(*) AS n FROM member_departures WHERE guild_id=?').get(guildId).n;
}

/**
 * Numbers for /leavers stats since a point in time.
 */
function stats(guildId, sinceMs) {
    const rows = db.db.prepare(
        `SELECT kind, COUNT(*) AS n,
                AVG(CASE WHEN joined_at IS NOT NULL AND joined_at < left_at THEN left_at - joined_at END) AS avg_stay
           FROM member_departures
          WHERE guild_id=? AND left_at>=?
          GROUP BY kind`
    ).all(guildId, sinceMs);

    const out = { total: 0, left: 0, kick: 0, ban: 0, unknown: 0, avgStayMs: null };
    let stayWeight = 0;
    let stayTotal = 0;

    for (const row of rows) {
        out.total += row.n;
        out[row.kind] = (out[row.kind] ?? 0) + row.n;

        if (row.avg_stay) {
            stayTotal += row.avg_stay * row.n;
            stayWeight += row.n;
        }
    }

    if (stayWeight) {
        out.avgStayMs = Math.round(stayTotal / stayWeight);
    }

    out.topInviters = db.db.prepare(
        `SELECT inviter_id, COUNT(*) AS n
           FROM member_departures
          WHERE guild_id=? AND left_at>=? AND inviter_id IS NOT NULL
          GROUP BY inviter_id ORDER BY n DESC, inviter_id ASC LIMIT 3`
    ).all(guildId, sinceMs);

    return out;
}

// Audit log

const CASE_KINDS = {
    KICK: { kind: 'kick', label: 'Kicked' },
    BAN: { kind: 'ban', label: 'Banned' },
    TEMPBAN: { kind: 'ban', label: 'Temporarily banned' },
    SOFTBAN: { kind: 'ban', label: 'Softbanned' }
};

/**
 * Wording for a departure row, for cards and lists.
 */
function labelFor(departure) {
    const fromCase = departure.action ? CASE_KINDS[departure.action] : null;

    if (fromCase) {
        return fromCase.label;
    }

    switch (departure.kind) {
        case 'kick': return 'Kicked';
        case 'ban': return 'Banned';
        case 'left': return 'Left on their own';
        default: return 'Left or was removed';
    }
}

function caseFor(guildId, userId) {
    const since = Math.floor(Date.now() / 1000) - CASE_MAX_AGE_S;

    return db.db.prepare(
        `SELECT * FROM mod_cases
          WHERE guild_id=? AND user_id=? AND created_at>=?
            AND action IN ('KICK','BAN','TEMPBAN','SOFTBAN')
          ORDER BY id DESC LIMIT 1`
    ).get(guildId, userId, since) || null;
}

async function findEntry(guild, userId, type) {
    const logs = await guild.fetchAuditLogs({ type, limit: 6 });

    return [...logs.entries.values()].find(entry =>
        (entry.targetId ?? entry.target?.id) === userId &&
        Date.now() - entry.createdTimestamp < AUDIT_MAX_AGE_MS
    ) || null;
}

/**
 * How did this member leave?
 *
 * Resolves to:
 *   kind          'left' | 'kick' | 'ban' | 'unknown'
 *   action        the Oscar case action (BAN, TEMPBAN, KICK...) if any
 *   moderatorId   who kicked or banned them, when known
 *   automatic     true when Oscar did it on its own (no staff member)
 *   reason, caseId, banMs
 *
 * 'unknown' means the audit log could not be read, so a voluntary
 * leave cannot be told apart from a removal. Never throws.
 *
 * options.attempts / options.retryMs exist for tests.
 */
async function resolveDeparture(member, options = {}) {
    const guild = member.guild;
    const attempts = options.attempts ?? AUDIT_ATTEMPTS;
    const retryMs = options.retryMs ?? AUDIT_RETRY_MS;
    const botId = guild.client?.user?.id ?? guild.members?.me?.id ?? null;

    if (!guild.members?.me?.permissions?.has(PermissionFlagsBits.ViewAuditLog)) {
        if (!warned.has(guild.id)) {
            warned.add(guild.id);
            log.warn(
                `Oscar cannot tell kicks and bans from normal leaves in ${guild.name} (${guild.id}). ` +
                'Give Oscar the View Audit Log permission.'
            );
        }

        return { kind: 'unknown' };
    }

    warned.delete(guild.id);

    for (let attempt = 0; attempt < attempts; attempt++) {
        try {
            const [ban, kick] = await Promise.all([
                findEntry(guild, member.id, AuditLogEvent.MemberBanAdd),
                findEntry(guild, member.id, AuditLogEvent.MemberKick)
            ]);

            const entry = ban || kick;

            if (entry) {
                const result = {
                    kind: ban ? 'ban' : 'kick',
                    action: null,
                    moderatorId: entry.executorId ?? entry.executor?.id ?? null,
                    automatic: false,
                    reason: entry.reason || null,
                    caseId: null,
                    banMs: 0
                };

                // Oscar did it. If a staff member ran the command there
                // is a case saying who; if not, it was automatic (anti
                // raid, honeypot and so on).
                if (botId && result.moderatorId === botId) {
                    const moderationCase = caseFor(guild.id, member.id);

                    if (moderationCase) {
                        const mapped = CASE_KINDS[moderationCase.action];

                        result.kind = mapped.kind;
                        result.action = moderationCase.action;
                        result.moderatorId = moderationCase.moderator_id;
                        result.caseId = moderationCase.id;
                        result.banMs = moderationCase.duration || 0;
                        result.reason = moderationCase.reason || result.reason;
                    } else if (attempt < attempts - 1) {
                        // The case is written just after the ban or
                        // kick goes through, so give it a moment.
                        await sleep(retryMs);
                        continue;
                    } else {
                        result.automatic = true;
                    }
                }

                return result;
            }
        } catch (error) {
            log.warn(
                `Could not read the audit log in ${guild.name} to see how someone left`,
                { error: error.message }
            );

            return { kind: 'unknown' };
        }

        if (attempt < attempts - 1) {
            await sleep(retryMs);
        }
    }

    return { kind: 'left' };
}

// Test helper.
function _reset() {
    warned.clear();
}

module.exports = {
    recordJoin,
    joinOf,
    describeJoin,
    record,
    previousDepartures,
    departureCount,
    recent,
    count,
    stats,
    labelFor,
    resolveDeparture,
    _reset
};
