'use strict';

const db = require('./database');
const audit = require('./audit');
const embeds = require('../utils/embeds');

// Unified moderation case creation.
//
// Previously only /warn wrote to `mod_cases` - ban/kick/timeout/mute
// (and their reversals) performed the Discord action but never
// created a case, so there was no single place to see everything
// that had happened to a member, and no `/case` or `/modlogs` command
// could exist. This module is now the one place that writes a case
// row and posts the audit-log entry for it, so every moderation
// command produces consistent, queryable history instead of each
// command inventing its own record-keeping (or none at all).

const ACTION_LABELS = {
    WARN: 'Warned',
    BAN: 'Banned',
    TEMPBAN: 'Temporarily banned',
    UNBAN: 'Unbanned',
    KICK: 'Kicked',
    SOFTBAN: 'Softbanned',
    TIMEOUT: 'Timed out',
    UNTIMEOUT: 'Timeout removed',
    MUTE: 'Server muted',
    UNMUTE: 'Server unmuted'
};

const CASE_COLORS = {
    WARN: embeds.COLORS.warning,
    BAN: embeds.COLORS.danger,
    TEMPBAN: embeds.COLORS.danger,
    UNBAN: embeds.COLORS.success,
    KICK: embeds.COLORS.danger,
    SOFTBAN: embeds.COLORS.danger,
    TIMEOUT: embeds.COLORS.warning,
    UNTIMEOUT: embeds.COLORS.success,
    MUTE: embeds.COLORS.warning,
    UNMUTE: embeds.COLORS.success
};

/**
 * Create a moderation case and post it to the guild's audit log
 * channel (if configured). A failure to write the audit-log message
 * never throws - it's a best-effort notification, not the record of
 * truth. The `mod_cases` row is the record of truth, and a failure to
 * write *that* is intentionally allowed to throw, so the calling
 * command's own try/catch can decide how to tell the moderator that
 * the underlying Discord action succeeded but the case failed to
 * save.
 *
 * @param {import('discord.js').Guild} guild
 * @param {string} targetId
 * @param {string} moderatorId
 * @param {keyof typeof ACTION_LABELS} action
 * @param {string} [reason]
 * @param {number} [durationMs] 0 for actions with no duration.
 */
async function createCase(guild, targetId, moderatorId, action, reason = 'No reason provided.', durationMs = 0) {
    const moderationCase = db.addCase(guild.id, targetId, moderatorId, action, reason, durationMs);

    await audit.log(guild, {
        title: ACTION_LABELS[action] || action,
        color: CASE_COLORS[action],
        description: `<@${targetId}> - <@${moderatorId}>`,
        fields: [
            { name: 'Case', value: `#${moderationCase.id}`, inline: true },
            { name: 'Reason', value: reason }
        ]
    });

    return moderationCase;
}

module.exports = { createCase, ACTION_LABELS };
