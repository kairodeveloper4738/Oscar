'use strict';

const crypto = require('crypto');
const db = require('./database');
const logger = require('../utils/logger');
const gm = require('./giveawayMessage');

// Oscar Giveaways
//
// Fully SQLite-backed - nothing about an active giveaway lives only
// in memory. A restart never loses entries, the end time, or winner
// state; see start()/recover() at the bottom for how the sweep loop
// picks exactly where it left off instead of re-running anything.
//
// Rendering (embeds/buttons/results/DMs) is delegated entirely to
// services/giveawayMessage.js - the canonical, DB-agnostic message
// builder also used by the interactive builder's live preview. This
// file's job is turning a database row into the plain config object
// that module expects (configFromRow) and back (columnsFromConfig),
// never building Discord payloads by hand itself.

const STATUS = {
    SCHEDULED: 'scheduled',
    ACTIVE: 'active',
    PAUSED: 'paused',
    ENDED: 'ended',
    CANCELLED: 'cancelled'
};

// Low-level queries

const q = {
    insert: db.db.prepare(`INSERT INTO giveaways
        (guild_id, channel_id, message_id, host_id, prize, description, image_url, color,
         winner_count, status, created_at, ends_at, required_role_ids, blocked_role_ids,
         min_account_age_days, min_join_age_days, min_level, booster_required, bonus_rules,
         created_by, sponsor, mode, content, embed_config, button_config, allowed_mentions,
         requirement_mode, result_config, dm_config, template, show_entry_count, edit_on_end,
         scheduled_post_at, duration_ms)
        VALUES (@guild_id,@channel_id,@message_id,@host_id,@prize,@description,@image_url,@color,
         @winner_count,@status,@created_at,@ends_at,@required_role_ids,@blocked_role_ids,
         @min_account_age_days,@min_join_age_days,@min_level,@booster_required,@bonus_rules,
         @created_by,@sponsor,@mode,@content,@embed_config,@button_config,@allowed_mentions,
         @requirement_mode,@result_config,@dm_config,@template,@show_entry_count,@edit_on_end,
         @scheduled_post_at,@duration_ms)`),
    setMessageId: db.db.prepare(`UPDATE giveaways SET message_id=? WHERE id=?`),
    get: db.db.prepare(`SELECT * FROM giveaways WHERE id=? AND guild_id=?`),
    getById: db.db.prepare(`SELECT * FROM giveaways WHERE id=?`),
    listByGuildStatus: db.db.prepare(`SELECT * FROM giveaways WHERE guild_id=? AND status=? ORDER BY created_at DESC LIMIT ?`),
    listByGuild: db.db.prepare(`SELECT * FROM giveaways WHERE guild_id=? ORDER BY created_at DESC LIMIT ?`),
    dueActive: db.db.prepare(`SELECT * FROM giveaways WHERE status='active' AND ends_at<=?`),
    duePosts: db.db.prepare(`SELECT * FROM giveaways WHERE status='scheduled' AND scheduled_post_at<=?`),
    allActive: db.db.prepare(`SELECT * FROM giveaways WHERE status IN ('active','paused')`),
    allScheduled: db.db.prepare(`SELECT * FROM giveaways WHERE status='scheduled'`),
    setStatus: db.db.prepare(`UPDATE giveaways SET status=?, ended_at=? WHERE id=?`),
    activateScheduled: db.db.prepare(`UPDATE giveaways SET status='active', message_id=?, ends_at=? WHERE id=? AND status='scheduled'`),
    cancel: db.db.prepare(`UPDATE giveaways SET status='cancelled', ended_at=?, cancelled_reason=? WHERE id=?`),

    addEntry: db.db.prepare(`INSERT OR IGNORE INTO giveaway_entries (giveaway_id,user_id,weight,entered_at) VALUES (?,?,?,?)`),
    getEntry: db.db.prepare(`SELECT * FROM giveaway_entries WHERE giveaway_id=? AND user_id=?`),
    entryStats: db.db.prepare(`SELECT COUNT(*) entries, COALESCE(SUM(weight),0) totalWeight FROM giveaway_entries WHERE giveaway_id=?`),
    allEntries: db.db.prepare(`SELECT * FROM giveaway_entries WHERE giveaway_id=?`),
    entriesPage: db.db.prepare(`SELECT * FROM giveaway_entries WHERE giveaway_id=? ORDER BY entered_at ASC LIMIT ? OFFSET ?`),

    addWinner: db.db.prepare(`INSERT INTO giveaway_winners (giveaway_id,user_id,won_at,reroll_id) VALUES (?,?,?,?)`),
    revokeWinners: db.db.prepare(`UPDATE giveaway_winners SET revoked=1 WHERE giveaway_id=? AND revoked=0`),
    activeWinners: db.db.prepare(`SELECT * FROM giveaway_winners WHERE giveaway_id=? AND revoked=0 ORDER BY id ASC`),
    allWinnersEver: db.db.prepare(`SELECT * FROM giveaway_winners WHERE giveaway_id=? ORDER BY id ASC`),

    addReroll: db.db.prepare(`INSERT INTO giveaway_rerolls (giveaway_id,performed_by,performed_at,reason,winner_count) VALUES (?,?,?,?,?)`),
    listRerolls: db.db.prepare(`SELECT * FROM giveaway_rerolls WHERE giveaway_id=? ORDER BY id ASC`),

    addEvent: db.db.prepare(`INSERT INTO giveaway_events (giveaway_id,action,actor_id,details,created_at) VALUES (?,?,?,?,?)`),
    listEvents: db.db.prepare(`SELECT * FROM giveaway_events WHERE giveaway_id=? ORDER BY id ASC`)
};

function csv(ids) { return (ids || []).filter(Boolean).join(','); }
function fromCsv(value) { return String(value || '').split(',').map(v => v.trim()).filter(Boolean); }

function logEvent(giveawayId, action, actorId, details) {
    q.addEvent.run(giveawayId, action, actorId || null, details ? String(details).slice(0, 500) : null, Date.now());
}

// Create

/**
 * @param {object} opts  Accepts both the original simple fields
 *   (prize, description, imageUrl, color, requiredRoleIds, ...) AND
 *   the advanced builder's config additions (mode, content, embed,
 *   button, requirementMode, bonusRules, result, dm, advanced,
 *   scheduledPostAt). Every advanced field is optional with a sane
 *   default, so a caller using only the original fields (e.g. a
 *   script or future compatibility shim) still works unchanged.
 * @returns {object} the created giveaway row (with real `id`)
 */
function createGiveaway(opts) {
    const now = Date.now();
    const isScheduled = !!opts.scheduledPostAt && opts.scheduledPostAt > now;
    const durationMs = opts.endsAt && (isScheduled ? opts.endsAt - opts.scheduledPostAt : null);

    const embedExtra = {
        url: opts.embed?.url || null,
        author: opts.embed?.author || null,
        thumbnail: opts.embed?.thumbnail || null,
        showDefaultFields: opts.embed?.showDefaultFields !== false,
        fields: opts.embed?.fields || []
    };

    const row = {
        guild_id: opts.guildId,
        channel_id: opts.channelId,
        message_id: null,
        host_id: opts.hostId,
        prize: opts.prize,
        description: opts.description || opts.embed?.description || null,
        image_url: opts.imageUrl || opts.embed?.image || null,
        color: gm.normalizeHexColor(opts.color ?? opts.embed?.color) ?? gm.COLOR_PRESETS.default,
        winner_count: opts.winnerCount || 1,
        status: isScheduled ? STATUS.SCHEDULED : STATUS.ACTIVE,
        created_at: now,
        ends_at: opts.endsAt,
        required_role_ids: csv(opts.requiredRoleIds),
        blocked_role_ids: csv(opts.blockedRoleIds),
        min_account_age_days: opts.minAccountAgeDays || 0,
        min_join_age_days: opts.minJoinAgeDays || 0,
        min_level: opts.minLevel || 0,
        booster_required: opts.boosterRequired ? 1 : 0,
        bonus_rules: JSON.stringify(opts.bonusRules || []),
        created_by: opts.hostId,
        sponsor: opts.sponsor || null,
        mode: opts.mode || 'embed',
        content: opts.content || null,
        embed_config: JSON.stringify(embedExtra),
        button_config: JSON.stringify(opts.button || {}),
        allowed_mentions: JSON.stringify(opts.allowedMentions || {}),
        requirement_mode: opts.requirementMode === 'ANY' ? 'ANY' : 'ALL',
        result_config: JSON.stringify(opts.result || {}),
        dm_config: JSON.stringify(opts.dm || {}),
        template: opts.template || 'default',
        show_entry_count: opts.advanced?.showEntryCount === false ? 0 : 1,
        edit_on_end: opts.advanced?.editOnEnd === false ? 0 : 1,
        scheduled_post_at: isScheduled ? opts.scheduledPostAt : null,
        duration_ms: durationMs || null
    };

    const result = q.insert.run(row);
    const giveaway = q.getById.get(result.lastInsertRowid);
    logEvent(giveaway.id, isScheduled ? 'scheduled' : 'created', opts.hostId, `Prize: ${opts.prize}`);
    return giveaway;
}

function setMessageId(id, messageId) {
    q.setMessageId.run(messageId, id);
}

function getGiveaway(guildId, id) {
    return q.get.get(id, guildId) || null;
}

function listGiveaways(guildId, status, limit = 25) {
    return status
        ? q.listByGuildStatus.all(guildId, status, limit)
        : q.listByGuild.all(guildId, limit);
}

// ROW ↔ CONFIG ADAPTER
//
// The only place a database row is translated into the plain config
// shape services/giveawayMessage.js renders - and the only place that
// needs to know both "shapes" exist. `extra.guildName` lets callers
// pass a live guild name for {{guild_name}}/{{guild}} placeholders
// without storing a value that could go stale if the server renames.

function configFromRow(row, extra = {}) {
    const parseJson = (value, fallback) => {
        try { return value ? JSON.parse(value) : fallback; } catch { return fallback; }
    };

    const embedExtra = parseJson(row.embed_config, {});
    const stats = getEntryStats(row.id);

    return {
        id: row.id,
        guildId: row.guild_id,
        channelId: row.channel_id,
        hostId: row.host_id,
        sponsor: row.sponsor,
        prize: row.prize,
        winnerCount: row.winner_count,
        endsAt: row.ends_at,
        createdAt: row.created_at,
        endedAt: row.ended_at,
        status: row.status,
        entryCount: stats.entries,
        guildName: extra.guildName || null,

        mode: row.mode || 'embed',
        content: row.content,
        embed: {
            description: row.description,
            color: row.color,
            image: row.image_url,
            url: embedExtra.url || null,
            author: embedExtra.author || null,
            thumbnail: embedExtra.thumbnail || null,
            showDefaultFields: embedExtra.showDefaultFields !== false,
            fields: embedExtra.fields || []
        },
        button: parseJson(row.button_config, {}),
        allowedMentions: parseJson(row.allowed_mentions, {}),

        requirements: {
            requiredRoleIds: fromCsv(row.required_role_ids),
            requiredMode: row.requirement_mode === 'ANY' ? 'ANY' : 'ALL',
            blockedRoleIds: fromCsv(row.blocked_role_ids),
            minAccountAgeDays: row.min_account_age_days || 0,
            minJoinAgeDays: row.min_join_age_days || 0,
            minLevel: row.min_level || 0,
            boosterRequired: !!row.booster_required
        },
        bonusRules: parseJson(row.bonus_rules, []),

        result: parseJson(row.result_config, {}),
        dm: parseJson(row.dm_config, {}),
        advanced: {
            showEntryCount: row.show_entry_count !== 0,
            editOnEnd: row.edit_on_end !== 0,
            template: row.template || 'default'
        }
    };
}

// ELIGIBILITY & WEIGHT
//
// Policy for a member who entered while eligible but later loses a
// required role/level/boost before the giveaway ends: eligibility is
// re-checked at END time, not just entry time (see pickWinners()),
// so someone who is no longer eligible when winners are drawn is
// excluded from the draw. Their entry row isn't deleted - it stays
// as a historical record of who tried to enter - they just aren't
// eligible to be selected. This is enforced, not merely documented,
// in pickWinners() below.

function checkEligibility(giveaway, member) {
    const reasons = [];

    const requiredRoles = fromCsv(giveaway.required_role_ids);
    const blockedRoles = fromCsv(giveaway.blocked_role_ids);
    const requireAny = giveaway.requirement_mode === 'ANY';

    if (requiredRoles.length) {
        const satisfied = requireAny
            ? requiredRoles.some(id => member.roles?.cache?.has(id))
            : requiredRoles.every(id => member.roles?.cache?.has(id));

        if (!satisfied) {
            reasons.push('You do not have the required role(s) for this giveaway.');
        }
    }

    if (blockedRoles.length && blockedRoles.some(id => member.roles?.cache?.has(id))) {
        reasons.push('You are not eligible to enter this giveaway.');
    }

    if (giveaway.min_account_age_days > 0) {
        const ageDays = (Date.now() - member.user.createdTimestamp) / 86_400_000;
        if (ageDays < giveaway.min_account_age_days) {
            reasons.push(`Your account must be at least ${giveaway.min_account_age_days} day(s) old.`);
        }
    }

    if (giveaway.min_join_age_days > 0 && member.joinedTimestamp) {
        const ageDays = (Date.now() - member.joinedTimestamp) / 86_400_000;
        if (ageDays < giveaway.min_join_age_days) {
            reasons.push(`You must have been a member for at least ${giveaway.min_join_age_days} day(s).`);
        }
    }

    if (giveaway.min_level > 0) {
        const xp = db.xp(giveaway.guild_id, member.id);
        if ((xp.level || 0) < giveaway.min_level) {
            reasons.push(`You must be at least level ${giveaway.min_level}.`);
        }
    }

    if (giveaway.booster_required && !member.premiumSince) {
        reasons.push('This giveaway is only open to Server Boosters.');
    }

    return { eligible: reasons.length === 0, reasons };
}

/**
 * Entry weight service. Base weight is always 1; every bonus rule
 * only ever adds on top. Deliberately data-driven (bonus_rules JSON)
 * rather than one growing if/else chain, so a new bonus type is a
 * new rule shape here, not a new column and a new branch everywhere
 * weight is computed.
 */
function computeWeight(giveaway, member) {
    let weight = 1;
    let rules = [];

    try { rules = JSON.parse(giveaway.bonus_rules || '[]'); } catch { rules = []; }

    for (const rule of rules) {
        if (!rule || typeof rule.weight !== 'number' || rule.weight <= 0) continue;

        if (rule.type === 'booster' && member.premiumSince) {
            weight += rule.weight;
        } else if (rule.type === 'role' && rule.roleId && member.roles?.cache?.has(rule.roleId)) {
            weight += rule.weight;
        }
    }

    // Hard cap so a misconfigured/malicious bonus_rules value can't
    // blow up the weighted-draw cost or unbalance the giveaway.
    return Math.min(weight, 25);
}

// Entry

function enterGiveaway(giveaway, member) {
    if (giveaway.status !== STATUS.ACTIVE) {
        return { ok: false, reason: 'This giveaway is not currently accepting entries.' };
    }

    if (member.user.bot) {
        return { ok: false, reason: 'Bots cannot enter giveaways.' };
    }

    if (q.getEntry.get(giveaway.id, member.id)) {
        return { ok: false, reason: 'already_entered' };
    }

    const eligibility = checkEligibility(giveaway, member);

    if (!eligibility.eligible) {
        return { ok: false, reason: eligibility.reasons.join(' ') };
    }

    const weight = computeWeight(giveaway, member);

    // INSERT OR IGNORE: if two clicks race for the same user, only
    // one row is ever created - the primary key on
    // (giveaway_id,user_id) is the real duplicate-entry guard, this
    // check above is just what lets us reply accurately.
    const result = q.addEntry.run(giveaway.id, member.id, weight, Date.now());

    if (result.changes === 0) {
        return { ok: false, reason: 'already_entered' };
    }

    return { ok: true, weight };
}

function getEntryStats(giveawayId) {
    return q.entryStats.get(giveawayId);
}

function getEntries(giveawayId, limit = 25, offset = 0) {
    return q.entriesPage.all(giveawayId, limit, offset);
}

// WINNER SELECTION
//
// Weighted random sampling without replacement, drawn with
// crypto.randomInt (CSPRNG) rather than Math.random() - giveaway
// winner selection should never be predictable/reproducible.

function pickWinners(guild, giveaway, count, { excludeUserIds = [] } = {}) {
    const entries = q.allEntries.all(giveaway.id).filter(e => !excludeUserIds.includes(e.user_id));

    // Re-validate eligibility at draw time (see checkEligibility policy
    // note above) - a member who left the guild, or lost a required
    // role/boost since entering, is excluded from the draw here.
    const pool = [];
    for (const entry of entries) {
        const member = guild.members.cache.get(entry.user_id);
        if (!member) continue; // left the guild
        const { eligible } = checkEligibility(giveaway, member);
        if (!eligible) continue;
        pool.push({ userId: entry.user_id, weight: Math.max(1, entry.weight) });
    }

    const winners = [];
    const working = [...pool];

    while (winners.length < count && working.length > 0) {
        const totalWeight = working.reduce((sum, e) => sum + e.weight, 0);
        let roll = crypto.randomInt(0, totalWeight);
        let index = 0;

        for (; index < working.length; index++) {
            roll -= working[index].weight;
            if (roll < 0) break;
        }

        const [chosen] = working.splice(Math.min(index, working.length - 1), 1);
        winners.push(chosen.userId);
    }

    return winners;
}

// EMBEDS / COMPONENTS
//
// Thin wrappers kept for backward compatibility with call sites that
// still want "just an embed" or "just the button row" (e.g.
// commands/giveaway.js posting the very first message). Both delegate
// to the single canonical builder in services/giveawayMessage.js,
// see the header comment above for why nothing here builds a Discord
// payload by hand.

function entryButtonRow(giveaway, disabled = false) {
    return gm.buildEntryButtonRow(configFromRow(giveaway), { disabled, giveawayId: giveaway.id });
}

function buildRequirementLines(giveaway) {
    return gm.buildRequirementLines(configFromRow(giveaway));
}

function buildGiveawayEmbed(giveaway, extra = {}) {
    return gm.buildGiveawayMessage(configFromRow(giveaway, extra)).embeds[0];
}

function buildGiveawayPayload(giveaway, opts = {}) {
    return gm.buildGiveawayMessage(configFromRow(giveaway, opts), opts);
}

function buildResultsEmbed(giveaway, winnerIds, opts = {}) {
    return gm.buildResultMessage(configFromRow(giveaway, opts), winnerIds).embeds[0];
}

// Message sync

async function fetchGiveawayChannelMessage(client, giveaway) {
    const guild = client.guilds.cache.get(giveaway.guild_id);
    if (!guild) return { guild: null, channel: null, message: null };

    const channel = guild.channels.cache.get(giveaway.channel_id);
    if (!channel || !channel.isTextBased?.()) return { guild, channel: null, message: null };

    const message = giveaway.message_id
        ? await channel.messages.fetch(giveaway.message_id).catch(() => null)
        : null;

    return { guild, channel, message };
}

async function refreshGiveawayMessage(client, giveaway, { disabled = false } = {}) {
    const { guild, channel, message } = await fetchGiveawayChannelMessage(client, giveaway);
    if (!channel) return;

    const payload = gm.buildGiveawayMessage(configFromRow(giveaway, { guildName: guild?.name }), {
        disabled: disabled || giveaway.status !== STATUS.ACTIVE
    });

    if (giveaway.status === STATUS.CANCELLED) payload.components = [];

    if (message) {
        await message.edit(payload).catch(err => logger.warn('Failed to refresh giveaway message', { id: giveaway.id, err: err?.message }));
    }
}

// WINNER DMs
//
// A DM failure (closed DMs, blocked bot, etc.) is expected and
// common - it must never affect giveaway completion. Every call site
// below awaits this but never lets it throw past itself.

async function sendWinnerDMs(client, giveaway, winnerIds) {
    const config = configFromRow(giveaway);
    const dmPayload = gm.buildDMMessage(config, null);
    if (!dmPayload) return;

    for (const userId of winnerIds) {
        try {
            const user = await client.users.fetch(userId);
            await user.send(dmPayload);
            logEvent(giveaway.id, 'dm_sent', null, userId);
        } catch (error) {
            logger.warn(`Failed to DM giveaway winner ${userId} for giveaway ${giveaway.id}`, { err: error?.message });
            logEvent(giveaway.id, 'dm_failed', null, userId);
        }
    }
}

// Lifecycle: end / cancel / pause / resume / reroll

async function endGiveaway(client, giveaway, { actorId = null, silent = false } = {}) {
    // Guard against double-ending (recovery sweep + a manual /giveaway
    // end firing close together): only the first caller to flip
    // status away from 'active'/'paused' actually announces winners.
    const claimed = db.db.prepare(`UPDATE giveaways SET status='ended', ended_at=? WHERE id=? AND status IN ('active','paused')`)
        .run(Date.now(), giveaway.id);

    if (claimed.changes === 0) {
        return null; // already ended by another path
    }

    const fresh = q.getById.get(giveaway.id);
    const { guild } = await fetchGiveawayChannelMessage(client, fresh);

    let winnerIds = [];

    if (guild) {
        winnerIds = pickWinners(guild, fresh, fresh.winner_count);
    } else {
        logger.warn(`Giveaway ${fresh.id} ended but its guild ${fresh.guild_id} is no longer available; ending with no winners.`);
    }

    for (const userId of winnerIds) {
        q.addWinner.run(fresh.id, userId, Date.now(), null);
    }

    logEvent(fresh.id, 'ended', actorId, `Winners: ${winnerIds.join(', ') || 'none'}`);

    // "Whether to edit original message after ending" is configurable
    // per giveaway (advanced.editOnEnd) - when disabled, the original
    // announcement is left exactly as it was and only the results
    // message (if any) announces the outcome.
    const config = configFromRow(fresh);
    if (config.advanced.editOnEnd) {
        await refreshGiveawayMessage(client, fresh, { disabled: true });
    }

    if (!silent) {
        const { channel, guild } = await fetchGiveawayChannelMessage(client, fresh);
        if (channel) {
            const resultPayload = gm.buildResultMessage(configFromRow(fresh, { guildName: guild?.name }), winnerIds);
            await channel.send(resultPayload).catch(err =>
                logger.error(`Failed to announce giveaway ${fresh.id} results`, err));
        }
    }

    if (winnerIds.length) {
        await sendWinnerDMs(client, fresh, winnerIds);
    }

    return { giveaway: fresh, winnerIds };
}

async function cancelGiveaway(client, giveaway, actor, reason) {
    q.cancel.run(Date.now(), reason || null, giveaway.id);
    const fresh = q.getById.get(giveaway.id);
    logEvent(fresh.id, 'cancelled', actor?.id, reason);
    await refreshGiveawayMessage(client, fresh, { disabled: true });
    return fresh;
}

function setPaused(giveaway, paused, actorId) {
    if (giveaway.status !== STATUS.ACTIVE && giveaway.status !== STATUS.PAUSED) return giveaway;
    db.db.prepare(`UPDATE giveaways SET status=? WHERE id=?`).run(paused ? STATUS.PAUSED : STATUS.ACTIVE, giveaway.id);
    logEvent(giveaway.id, paused ? 'paused' : 'resumed', actorId, null);
    return q.getById.get(giveaway.id);
}

async function rerollGiveaway(client, giveaway, { count, excludePrevious = true, performedBy, reason }) {
    if (giveaway.status !== STATUS.ENDED) {
        return { ok: false, error: 'Only an ended giveaway can be rerolled.' };
    }

    const previousWinners = q.activeWinners.all(giveaway.id).map(w => w.user_id);
    const winnerCount = count || previousWinners.length || giveaway.winner_count;

    const { guild } = await fetchGiveawayChannelMessage(client, giveaway);
    if (!guild) return { ok: false, error: 'That giveaway\'s server is no longer available.' };

    const newWinnerIds = pickWinners(guild, giveaway, winnerCount, {
        excludeUserIds: excludePrevious ? previousWinners : []
    });

    if (excludePrevious) {
        // History is preserved (revoked, not deleted) - see schema note.
        q.revokeWinners.run(giveaway.id);
    }

    const rerollResult = q.addReroll.run(giveaway.id, performedBy, Date.now(), reason || null, newWinnerIds.length);

    for (const userId of newWinnerIds) {
        q.addWinner.run(giveaway.id, userId, Date.now(), rerollResult.lastInsertRowid);
    }

    logEvent(giveaway.id, 'rerolled', performedBy, `New winners: ${newWinnerIds.join(', ') || 'none'}`);

    const { channel, guild: freshGuild } = await fetchGiveawayChannelMessage(client, giveaway);
    if (channel) {
        const resultPayload = gm.buildResultMessage(
            configFromRow(giveaway, { guildName: freshGuild?.name }),
            newWinnerIds,
            { title: 'Giveaway Reroll' }
        );
        await channel.send(resultPayload).catch(() => {});
    }

    if (newWinnerIds.length) {
        await sendWinnerDMs(client, giveaway, newWinnerIds);
    }

    return { ok: true, winnerIds: newWinnerIds };
}

// RECOVERY / SCHEDULER
//
// Restart-safety in one sentence: nothing here is timer-driven per
// giveaway. A single periodic sweep asks the database "what's due?"
// and the atomic UPDATE...WHERE status IN (...) inside endGiveaway()
// is what prevents two overlapping sweeps (or a sweep racing a
// manual /giveaway end) from picking winners twice.

const SWEEP_INTERVAL_MS = 15_000;
let sweepTimer = null;
let sweeping = false;
let schedulerClient = null;

/**
 * Posts the announcement for a giveaway that was created with a
 * future `scheduledPostAt` and flips it from 'scheduled' to 'active'.
 * `duration_ms` (captured at creation time) is re-applied against the
 * real post time here, so a giveaway scheduled to "run for 3 days"
 * actually runs 3 days from when it's posted - not from whenever it
 * happened to be created.
 */
async function postScheduledGiveaway(client, giveaway) {
    const guild = client.guilds.cache.get(giveaway.guild_id);
    const channel = guild?.channels.cache.get(giveaway.channel_id);

    if (!channel?.isTextBased?.()) {
        logger.warn(`Scheduled giveaway ${giveaway.id} could not be posted - channel unavailable; cancelling.`);
        await cancelGiveaway(client, giveaway, { id: giveaway.host_id }, 'Target channel was unavailable at scheduled post time');
        return null;
    }

    const endsAt = Date.now() + (giveaway.duration_ms || (giveaway.ends_at - giveaway.created_at));
    const payload = gm.buildGiveawayMessage(configFromRow({ ...giveaway, ends_at: endsAt, status: STATUS.ACTIVE }, { guildName: guild.name }));

    const message = await channel.send(payload).catch(() => null);

    if (!message) {
        logger.warn(`Scheduled giveaway ${giveaway.id} failed to post; cancelling.`);
        await cancelGiveaway(client, giveaway, { id: giveaway.host_id }, 'Failed to post scheduled announcement message');
        return null;
    }

    q.activateScheduled.run(message.id, endsAt, giveaway.id);
    logEvent(giveaway.id, 'posted', null, 'Scheduled giveaway posted');
    return q.getById.get(giveaway.id);
}

async function sweepDueGiveaways(client) {
    if (sweeping) return;
    sweeping = true;

    try {
        for (const giveaway of q.duePosts.all(Date.now())) {
            try {
                await postScheduledGiveaway(client, giveaway);
            } catch (error) {
                logger.error(`Failed to post scheduled giveaway ${giveaway.id}`, error);
            }
        }

        for (const giveaway of q.dueActive.all(Date.now())) {
            try {
                await endGiveaway(client, giveaway);
            } catch (error) {
                logger.error(`Failed to end giveaway ${giveaway.id}`, error);
            }
        }
    } catch (error) {
        logger.error('Giveaway sweep failed', error);
    } finally {
        sweeping = false;
    }
}

/**
 * Called once on startup. Ends anything that should already have
 * ended while the bot was offline, posts anything that should
 * already have gone out while scheduled, and repaints the
 * message/button state for everything still genuinely active so a
 * stale "Enter" button never lingers after a restart.
 */
async function recover(client) {
    const active = q.allActive.all();
    const scheduled = q.allScheduled.all();

    for (const giveaway of active) {
        try {
            if (giveaway.status === STATUS.ACTIVE && giveaway.ends_at <= Date.now()) {
                await endGiveaway(client, giveaway);
            } else {
                await refreshGiveawayMessage(client, giveaway);
            }
        } catch (error) {
            logger.error(`Giveaway recovery failed for ${giveaway.id}`, error);
        }
    }

    for (const giveaway of scheduled) {
        try {
            if (giveaway.scheduled_post_at <= Date.now()) {
                await postScheduledGiveaway(client, giveaway);
            }
            // Not yet due: nothing to do until the sweep loop picks it up.
        } catch (error) {
            logger.error(`Scheduled giveaway recovery failed for ${giveaway.id}`, error);
        }
    }

    logger.info(`Giveaway recovery complete: ${active.length} active/paused, ${scheduled.length} scheduled giveaway(s) reconciled.`);
}

function start(client) {
    if (sweepTimer) return; // don't double-start
    schedulerClient = client;
    sweepTimer = setInterval(() => {
        sweepDueGiveaways(schedulerClient).catch(err => logger.error('Unhandled giveaway sweep error', err));
    }, SWEEP_INTERVAL_MS);
    sweepTimer.unref();
}

function stop() {
    if (sweepTimer) {
        clearInterval(sweepTimer);
        sweepTimer = null;
    }
}

module.exports = {
    STATUS,
    createGiveaway,
    setMessageId,
    getGiveaway,
    listGiveaways,
    configFromRow,
    checkEligibility,
    computeWeight,
    enterGiveaway,
    getEntryStats,
    getEntries,
    pickWinners,
    entryButtonRow,
    buildGiveawayEmbed,
    buildGiveawayPayload,
    buildResultsEmbed,
    buildRequirementLines,
    refreshGiveawayMessage,
    fetchGiveawayChannelMessage,
    sendWinnerDMs,
    endGiveaway,
    cancelGiveaway,
    setPaused,
    rerollGiveaway,
    postScheduledGiveaway,
    listRerolls: id => q.listRerolls.all(id),
    listWinners: id => q.allWinnersEver.all(id),
    listEvents: id => q.listEvents.all(id),
    recover,
    start,
    stop
};
