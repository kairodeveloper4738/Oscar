'use strict';

// INVITE TRACKER
//
// Discord never says which invite a new member used. The standard
// way to find out is to remember every invite's use count, and when
// someone joins, fetch the invites again and see which one went up.
//
//   cacheGuild()     remember the current invites (on startup, when
//                    the bot joins a server, and whenever invites
//                    are created or deleted)
//   trackJoin()      called on every join; returns who invited the
//                    member and how many invites that person has
//
// Needs the "Manage Server" permission (to read invites) and the
// GuildInvites intent. Without them it simply reports "unknown"
// and the welcome card leaves the invite line out.

const { AuditLogEvent, PermissionFlagsBits } = require('discord.js');

const db = require('./database');
const log = require('../utils/logger');

// guildId -> Map(code -> { code, uses, maxUses, inviterId })
const caches = new Map();

// guildId -> Map(code -> entry + deletedAt). A single-use invite is
// deleted by Discord the moment it is used, which can land before the
// join event, so deleted invites are remembered for a few seconds.
const recentlyDeleted = new Map();
const DELETED_MEMORY_MS = 15000;

// guildId -> number of the last join processed, so two people joining
// at nearly the same time are worked out one after the other and
// never compare against each other's half-updated cache.
const queues = new Map();

// Servers where we already warned about missing permissions, so the
// log is not flooded on every join.
const warned = new Set();

const VANITY = '__vanity__';

// Helpers

function toEntry(invite) {
    return {
        code: invite.code,
        uses: invite.uses ?? 0,
        maxUses: invite.maxUses ?? 0,
        inviterId: invite.inviterId ?? invite.inviter?.id ?? null
    };
}

function warnOnce(guild, error) {
    if (warned.has(guild.id)) {
        return;
    }

    warned.add(guild.id);

    log.warn(
        `Invite tracker cannot read invites in ${guild.name} (${guild.id}). ` +
        'Give Oscar the Manage Server permission.',
        { error: error?.message }
    );
}

async function fetchSnapshot(guild) {
    let invites;

    try {
        invites = await guild.invites.fetch();
    } catch (error) {
        warnOnce(guild, error);
        return null;
    }

    warned.delete(guild.id);

    const snapshot = new Map();

    for (const invite of invites.values()) {
        snapshot.set(invite.code, toEntry(invite));
    }

    // Servers with a custom invite link (vanity URL) count uses
    // separately from normal invites.
    if (guild.vanityURLCode) {
        try {
            const vanity = await guild.fetchVanityData();

            snapshot.set(VANITY, {
                code: vanity.code,
                uses: vanity.uses ?? 0,
                maxUses: 0,
                inviterId: null,
                vanity: true
            });
        } catch {
            // Not fatal: normal invites still work.
        }
    }

    return snapshot;
}

function rememberDeleted(guildId, entry) {
    let map = recentlyDeleted.get(guildId);

    if (!map) {
        map = new Map();
        recentlyDeleted.set(guildId, map);
    }

    map.set(entry.code, { ...entry, deletedAt: Date.now() });
}

function freshDeleted(guildId) {
    const map = recentlyDeleted.get(guildId);

    if (!map) {
        return [];
    }

    const now = Date.now();
    const out = [];

    for (const [code, entry] of map) {
        if (now - entry.deletedAt > DELETED_MEMORY_MS) {
            map.delete(code);
        } else {
            out.push(entry);
        }
    }

    return out;
}

// An invite that has just hit its use limit is deleted by Discord.
// This is the only case where "the invite disappeared" means "it was
// used", so it is the only case treated that way.
function wasUsedUp(entry) {
    return entry.maxUses > 0 && entry.uses + 1 >= entry.maxUses;
}

/**
 * Which invite did this join use? Returns the invite entry, or null
 * when it cannot be told apart reliably. Never guesses between
 * several candidates, because crediting the wrong person is worse
 * than saying nothing.
 */
function findUsedInvite(guildId, before, after) {
    // 1. An invite whose use count went up (the normal case, and also
    //    an invite that was created and used between two snapshots).
    const increased = [];

    for (const [key, entry] of after) {
        if (entry.uses > (before.get(key)?.uses ?? 0)) {
            increased.push(entry);
        }
    }

    if (increased.length === 1) {
        return increased[0];
    }

    if (increased.length > 1) {
        return null;
    }

    // 2. A limited-use invite that vanished because it ran out.
    const consumed = new Map();

    for (const [key, entry] of before) {
        if (!after.has(key) && wasUsedUp(entry)) {
            consumed.set(entry.code, entry);
        }
    }

    for (const entry of freshDeleted(guildId)) {
        if (!after.has(entry.code) && wasUsedUp(entry)) {
            consumed.set(entry.code, entry);
        }
    }

    if (consumed.size === 1) {
        return [...consumed.values()][0];
    }

    return null;
}

function totalInvites(guildId, inviterId, snapshot) {
    // Whatever Oscar has attributed to this person so far, or the use
    // counts Discord reports for their live invites if that is higher
    // (covers invites that existed before Oscar started tracking).
    const tracked = db.inviteCount(guildId, inviterId);
    let live = 0;

    for (const entry of snapshot.values()) {
        if (entry.inviterId === inviterId) {
            live += entry.uses;
        }
    }

    return Math.max(tracked, live);
}

// Cache keeping

async function cacheGuild(guild) {
    const snapshot = await fetchSnapshot(guild);

    if (snapshot) {
        caches.set(guild.id, snapshot);
    }

    return Boolean(snapshot);
}

async function cacheAll(client) {
    for (const guild of client.guilds.cache.values()) {
        try {
            await cacheGuild(guild);
        } catch (error) {
            log.warn(`Invite cache failed for ${guild.name}`, { error: error.message });
        }
    }
}

function onInviteCreate(invite) {
    if (!invite.guild) {
        return;
    }

    let cache = caches.get(invite.guild.id);

    if (!cache) {
        cache = new Map();
        caches.set(invite.guild.id, cache);
    }

    cache.set(invite.code, toEntry(invite));
}

function onInviteDelete(invite) {
    const guildId = invite.guild?.id;

    if (!guildId) {
        return;
    }

    const cache = caches.get(guildId);
    const entry = cache?.get(invite.code);

    if (entry) {
        rememberDeleted(guildId, entry);
        cache.delete(invite.code);
    }
}

// Join tracking

async function resolveJoin(member) {
    const guild = member.guild;
    const before = caches.get(guild.id) ?? new Map();
    const after = await fetchSnapshot(guild);

    if (!after) {
        return null;
    }

    const used = findUsedInvite(guild.id, before, after);

    caches.set(guild.id, after);

    if (!used) {
        return null;
    }

    if (used.vanity) {
        return { vanity: true, inviterId: null, code: used.code, invites: null, uses: used.uses };
    }

    if (!used.inviterId) {
        return null;
    }

    db.recordInviteJoin(guild.id, member.id, used.inviterId, used.code);

    return {
        vanity: false,
        inviterId: used.inviterId,
        code: used.code,
        uses: used.uses,
        invites: totalInvites(guild.id, used.inviterId, after)
    };
}

/**
 * Work out who invited a member who just joined.
 *
 * Resolves to { inviterId, invites, code, uses, vanity }, or null when
 * it could not be determined. `uses` is how many times that invite code
 * has been used so far. Never throws.
 */
function trackJoin(member) {
    const key = member.guild.id;
    const previous = queues.get(key) ?? Promise.resolve();

    const run = previous
        .catch(() => {})
        .then(() => resolveJoin(member))
        .catch(error => {
            log.warn(
                `Invite tracking failed in ${member.guild.name}`,
                { error: error.message }
            );

            return null;
        });

    queues.set(key, run);

    return run;
}

// BOT ADDED BY
//
// Bots do not join through an invite. Discord records who added one
// in the audit log, which needs the View Audit Log permission. The
// entry can show up a moment after the join event, so look a few
// times before giving up.

const BOT_ADD_MAX_AGE_MS = 60000;
const BOT_ADD_ATTEMPTS = 4;
const BOT_ADD_RETRY_MS = 1000;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Who added this bot to the server? Resolves to the user id, or null
 * when it cannot be told. Never throws.
 *
 * options.retryMs / options.attempts exist for tests.
 */
async function findBotAdder(member, options = {}) {
    const guild = member.guild;
    const attempts = options.attempts ?? BOT_ADD_ATTEMPTS;
    const retryMs = options.retryMs ?? BOT_ADD_RETRY_MS;

    if (!guild.members?.me?.permissions?.has(PermissionFlagsBits.ViewAuditLog)) {
        return null;
    }

    for (let attempt = 0; attempt < attempts; attempt++) {
        try {
            const logs = await guild.fetchAuditLogs({
                type: AuditLogEvent.BotAdd,
                limit: 10
            });

            const entry = [...logs.entries.values()].find(e =>
                e.targetId === member.id &&
                Date.now() - e.createdTimestamp < BOT_ADD_MAX_AGE_MS
            );

            if (entry) {
                return entry.executorId ?? entry.executor?.id ?? null;
            }
        } catch (error) {
            log.warn(
                `Could not read the audit log in ${guild.name} to see who added a bot`,
                { error: error.message }
            );

            return null;
        }

        if (attempt < attempts - 1) {
            await sleep(retryMs);
        }
    }

    return null;
}

// Test helper.
function _reset() {
    caches.clear();
    recentlyDeleted.clear();
    queues.clear();
    warned.clear();
}

module.exports = {
    cacheGuild,
    cacheAll,
    onInviteCreate,
    onInviteDelete,
    trackJoin,
    findBotAdder,
    findUsedInvite,
    _reset
};
