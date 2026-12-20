'use strict';

const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const embeds = require('../utils/embeds');

// CANONICAL GIVEAWAY MESSAGE BUILDER
//
// This module knows nothing about SQLite, sessions, or interactions.
// It takes a plain "giveaway config" object and turns it into the
// exact Discord payload that would be sent. The interactive builder's
// live preview and the real send/refresh/results code path both call
// buildGiveawayMessage()/buildResultMessage() from here and nowhere
// else, so the preview can never drift from what actually gets
// posted (see the giveaway builder brief, "PREVIEW SHOULD BE REAL").
//
// services/giveaways.js is the only thing that turns a database row
// into the config shape this module expects (see configFromRow there)
// - that keeps "how a giveaway is stored" and "how a giveaway is
// rendered" as two separate, independently testable concerns.

const DISCORD_LIMITS = {
    MESSAGE_CONTENT: 2000,
    EMBED_TITLE: 256,
    EMBED_DESCRIPTION: 4096,
    EMBED_FIELDS: 25,
    EMBED_FIELD_NAME: 256,
    EMBED_FIELD_VALUE: 1024,
    EMBED_FOOTER: 2048,
    EMBED_AUTHOR_NAME: 256,
    EMBED_TOTAL: 6000,
    BUTTON_LABEL: 80,
    SELECT_OPTIONS: 25,
    ACTION_ROW_BUTTONS: 5
};

const COLOR_PRESETS = {
    blurple: 0x5865F2,
    green: 0x57F287,
    red: 0xED4245,
    yellow: 0xFEE75C,
    pink: 0xEB459E,
    gold: embeds.COLORS.primary,
    default: embeds.COLORS.primary
};

const BUTTON_STYLES = {
    Primary: ButtonStyle.Primary,
    Secondary: ButtonStyle.Secondary,
    Success: ButtonStyle.Success
};

const TEMPLATES = {
    default: { showDefaultFields: true, emoji: '🎉' },
    minimal: { showDefaultFields: false, emoji: null },
    professional: { showDefaultFields: true, emoji: null }
};

// Validation helpers

/**
 * Accepts http(s) URLs that either end in a known image extension or
 * come from a Discord CDN/attachment host (which routinely serve
 * images without a file extension in the path, e.g. signed
 * `media.discordapp.net` URLs). This can never be a perfect check,
 * only Discord's own renderer can guarantee a URL actually resolves
 * to a displayable image - but it catches the overwhelming majority
 * of copy-paste mistakes (non-image pages, plain text, malformed
 * URLs) before they reach Discord.
 */
function isValidImageUrl(url) {
    if (!url || typeof url !== 'string') return false;

    let parsed;
    try {
        parsed = new URL(url);
    } catch {
        return false;
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;

    const trustedHosts = ['cdn.discordapp.com', 'media.discordapp.net', 'images-ext-1.discordapp.net'];
    if (trustedHosts.some(host => parsed.hostname === host || parsed.hostname.endsWith(`.${host}`))) {
        return true;
    }

    return /\.(png|jpe?g|gif|webp)(\?.*)?$/i.test(parsed.pathname);
}

function normalizeHexColor(input) {
    if (typeof input === 'number' && Number.isInteger(input) && input >= 0 && input <= 0xFFFFFF) {
        return input;
    }

    const raw = String(input || '').trim().replace(/^#/, '');
    if (!/^[0-9A-Fa-f]{6}$/.test(raw)) return null;
    return parseInt(raw, 16);
}

function isValidHttpUrl(url) {
    if (!url) return true; // optional field
    try {
        const parsed = new URL(url);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
        return false;
    }
}

/**
 * Validates a giveaway config against actual Discord API limits
 * *before* anything is sent, per the "do not let Discord be the
 * validator" requirement. Returns every problem found, not just the
 * first, so the builder can show a complete error list.
 */
function validateConfig(config) {
    const errors = [];

    if (!config.prize || !String(config.prize).trim()) {
        errors.push('A prize is required.');
    }

    if (!config.winnerCount || config.winnerCount < 1) {
        errors.push('Winner count must be at least 1.');
    } else if (config.winnerCount > 50) {
        errors.push('Winner count cannot exceed 50.');
    }

    if (config.mode !== 'embed' && (!config.content || !config.content.trim())) {
        errors.push('Raw message content is empty, but the message mode requires it.');
    }

    if (config.content && config.content.length > DISCORD_LIMITS.MESSAGE_CONTENT) {
        errors.push(`Your message content is ${config.content.length} characters. Discord allows ${DISCORD_LIMITS.MESSAGE_CONTENT}.`);
    }

    if (config.mode !== 'raw') {
        const e = config.embed || {};
        let total = 0;

        if (e.title) {
            total += e.title.length;
            if (e.title.length > DISCORD_LIMITS.EMBED_TITLE) {
                errors.push(`Your embed title is ${e.title.length} characters. Discord allows ${DISCORD_LIMITS.EMBED_TITLE}.`);
            }
        }

        if (e.description) {
            total += e.description.length;
            if (e.description.length > DISCORD_LIMITS.EMBED_DESCRIPTION) {
                errors.push(`Your embed description is ${e.description.length} characters. Discord allows ${DISCORD_LIMITS.EMBED_DESCRIPTION}.`);
            }
        }

        if (e.author?.name && e.author.name.length > DISCORD_LIMITS.EMBED_AUTHOR_NAME) {
            errors.push(`Your author name is ${e.author.name.length} characters. Discord allows ${DISCORD_LIMITS.EMBED_AUTHOR_NAME}.`);
        }

        const fields = e.fields || [];
        if (fields.length > DISCORD_LIMITS.EMBED_FIELDS) {
            errors.push(`You have ${fields.length} fields configured. Discord allows at most ${DISCORD_LIMITS.EMBED_FIELDS}.`);
        }

        for (const [i, field] of fields.entries()) {
            if (!field.name || !field.value) {
                errors.push(`Field #${i + 1} needs both a name and a value.`);
                continue;
            }
            total += field.name.length + field.value.length;
            if (field.name.length > DISCORD_LIMITS.EMBED_FIELD_NAME) {
                errors.push(`Field #${i + 1}'s name is ${field.name.length} characters. Discord allows ${DISCORD_LIMITS.EMBED_FIELD_NAME}.`);
            }
            if (field.value.length > DISCORD_LIMITS.EMBED_FIELD_VALUE) {
                errors.push(`Field #${i + 1}'s value is ${field.value.length} characters. Discord allows ${DISCORD_LIMITS.EMBED_FIELD_VALUE}.`);
            }
        }

        if (total > DISCORD_LIMITS.EMBED_TOTAL) {
            errors.push(`Your embed's total character count is ${total}. Discord allows ${DISCORD_LIMITS.EMBED_TOTAL} across all embed text combined.`);
        }

        if (e.thumbnail && !isValidImageUrl(e.thumbnail)) errors.push('Thumbnail URL does not look like a valid, directly-linked image.');
        if (e.image && !isValidImageUrl(e.image)) errors.push('Main image URL does not look like a valid, directly-linked image.');
        if (e.author?.iconURL && !isValidImageUrl(e.author.iconURL)) errors.push('Author icon URL does not look like a valid, directly-linked image.');
        if (e.url && !isValidHttpUrl(e.url)) errors.push('Embed URL is not a valid http(s) URL.');
        if (e.author?.url && !isValidHttpUrl(e.author.url)) errors.push('Author URL is not a valid http(s) URL.');
    }

    const button = config.button || {};
    if (button.label && button.label.length > DISCORD_LIMITS.BUTTON_LABEL) {
        errors.push(`Your button label is ${button.label.length} characters. Discord allows ${DISCORD_LIMITS.BUTTON_LABEL}.`);
    }

    if (button.style && !BUTTON_STYLES[button.style]) {
        errors.push(`"${button.style}" is not a valid button style.`);
    }

    for (const rule of config.bonusRules || []) {
        if (!rule.weight || rule.weight < 1 || rule.weight > 20) {
            errors.push('Every bonus entry rule needs a weight between 1 and 20.');
        }
        if (rule.type === 'role' && !rule.roleId) {
            errors.push('A role bonus rule is missing its role.');
        }
    }

    return { valid: errors.length === 0, errors };
}

// Placeholders

const PLACEHOLDER_HELP = [
    '{{prize}}', '{{winner_count}}', '{{giveaway_id}}', '{{host}}', '{{host_mention}}',
    '{{sponsor}}', '{{channel}}', '{{guild}}', '{{guild_name}}', '{{ends_at}}',
    '{{ends_relative}}', '{{entry_count}}', '{{required_roles}}', '{{blocked_roles}}', '{{winners}}'
];

/**
 * Replaces {{placeholder}} tokens with real values. Unknown
 * placeholders are left untouched (rather than throwing or turning
 * into "undefined") so a typo never breaks a whole message, and
 * every substituted value is plain text/Discord markdown that cannot
 * itself introduce a new mention - {{host_mention}} inserts a real
 * <@id> ping deliberately (that's its documented purpose), everything
 * else is inert text, so placeholders can never be used to sneak in
 * an @everyone the allowed-mentions config didn't approve.
 */
function resolvePlaceholders(text, ctx) {
    if (!text) return text;

    const endsAtSec = ctx.endsAt ? Math.floor(ctx.endsAt / 1000) : null;

    const values = {
        prize: ctx.prize || '',
        winner_count: String(ctx.winnerCount ?? ''),
        giveaway_id: ctx.id != null ? String(ctx.id) : 'pending',
        host: ctx.hostId ? `<@${ctx.hostId}>` : '',
        host_mention: ctx.hostId ? `<@${ctx.hostId}>` : '',
        sponsor: ctx.sponsor || '',
        channel: ctx.channelId ? `<#${ctx.channelId}>` : '',
        guild: ctx.guildName || '',
        guild_name: ctx.guildName || '',
        ends_at: endsAtSec ? `<t:${endsAtSec}:f>` : '',
        ends_relative: endsAtSec ? `<t:${endsAtSec}:R>` : '',
        entry_count: String(ctx.entryCount ?? 0),
        required_roles: (ctx.requiredRoleIds || []).map(id => `<@&${id}>`).join(', '),
        blocked_roles: (ctx.blockedRoleIds || []).map(id => `<@&${id}>`).join(', '),
        winners: (ctx.winnerIds || []).map(id => `<@${id}>`).join(', ')
    };

    return String(text).replace(/\{\{\s*(\w+)\s*\}\}/g, (match, key) =>
        Object.prototype.hasOwnProperty.call(values, key) ? values[key] : match
    );
}

// Requirement / bonus summary lines

function buildRequirementLines(config) {
    const r = config.requirements || {};
    const lines = [];

    if (r.requiredRoleIds?.length) {
        const joiner = r.requiredMode === 'ANY' ? ' or ' : ' and ';
        lines.push(`• Must have ${r.requiredRoleIds.map(id => `<@&${id}>`).join(joiner)}`);
    }
    if (r.blockedRoleIds?.length) {
        lines.push(`• Not open to ${r.blockedRoleIds.map(id => `<@&${id}>`).join(', ')}`);
    }
    if (r.minAccountAgeDays > 0) lines.push(`• Account must be ${r.minAccountAgeDays}+ day(s) old`);
    if (r.minJoinAgeDays > 0) lines.push(`• Member for ${r.minJoinAgeDays}+ day(s)`);
    if (r.minLevel > 0) lines.push(`• Must be level ${r.minLevel}+`);
    if (r.boosterRequired) lines.push('• Server Boosters only');

    return lines;
}

function buildBonusLines(config) {
    const rules = config.bonusRules || [];
    return rules.map(rule => {
        if (rule.type === 'booster') return `• Server Boosters receive +${rule.weight} bonus ${rule.weight === 1 ? 'entry' : 'entries'}`;
        if (rule.type === 'role') return `• <@&${rule.roleId}> receives +${rule.weight} bonus ${rule.weight === 1 ? 'entry' : 'entries'}`;
        return null;
    }).filter(Boolean);
}

// Allowed mentions

function buildAllowedMentions(config) {
    const m = config.allowedMentions || {};
    const parse = [];
    if (m.everyone) parse.push('everyone');
    if (m.roles) parse.push('roles');
    if (m.users) parse.push('users');
    return { parse };
}

// Entry button

function buildEntryButtonRow(config, { disabled = false, giveawayId = 'preview' } = {}) {
    const button = config.button || {};
    const style = BUTTON_STYLES[button.style] || ButtonStyle.Primary;

    const builder = new ButtonBuilder()
        .setCustomId(`oscar_giveaway_enter:${giveawayId}`)
        .setLabel(disabled ? 'Giveaway Closed' : (button.label || 'Enter Giveaway'))
        .setStyle(disabled ? ButtonStyle.Secondary : style)
        .setDisabled(disabled);

    if (button.emoji && !disabled) {
        try { builder.setEmoji(button.emoji); } catch { /* invalid emoji, silently omitted */ }
    }

    return new ActionRowBuilder().addComponents(builder);
}

// Canonical builder

/**
 * The one function that turns a giveaway config into a Discord
 * message payload. Called by BOTH the interactive builder's live
 * preview and the real posting/refresh code in services/giveaways.js
 * - never duplicate this logic anywhere else.
 *
 * @param {object} config  see services/giveaways.js `configFromRow`/
 *                         the builder session shape for the full schema.
 * @param {object} [opts]
 * @param {boolean} [opts.disabled] render the entry button disabled/closed
 * @param {boolean} [opts.preview]  true while showing a live preview,
 *                                  suppresses real @mentions so staff
 *                                  previewing a draft can't accidentally
 *                                  ping a role/everyone from the builder
 */
function buildGiveawayMessage(config, { disabled = false, preview = false } = {}) {
    const ctx = {
        prize: config.prize,
        winnerCount: config.winnerCount,
        id: config.id,
        hostId: config.hostId,
        sponsor: config.sponsor,
        channelId: config.channelId,
        guildName: config.guildName,
        endsAt: config.endsAt,
        entryCount: config.entryCount,
        requiredRoleIds: config.requirements?.requiredRoleIds,
        blockedRoleIds: config.requirements?.blockedRoleIds
    };

    const payload = { content: null, embeds: [], components: [] };

    if (config.mode !== 'embed' && config.content) {
        payload.content = resolvePlaceholders(config.content, ctx);
    }

    if (config.mode !== 'raw') {
        const e = config.embed || {};
        const endsAtSec = config.endsAt ? Math.floor(config.endsAt / 1000) : null;
        const requirementLines = buildRequirementLines(config);
        const bonusLines = buildBonusLines(config);

        const embed = new EmbedBuilder()
            .setColor(normalizeHexColor(e.color) ?? embeds.COLORS.primary)
            .setTitle(resolvePlaceholders(e.title || config.prize, ctx)?.slice(0, DISCORD_LIMITS.EMBED_TITLE) || null);

        const description = resolvePlaceholders(e.description, ctx);
        if (description) embed.setDescription(description.slice(0, DISCORD_LIMITS.EMBED_DESCRIPTION));

        if (e.url && isValidHttpUrl(e.url)) embed.setURL(e.url);
        if (e.author?.name) {
            embed.setAuthor({
                name: resolvePlaceholders(e.author.name, ctx).slice(0, DISCORD_LIMITS.EMBED_AUTHOR_NAME),
                iconURL: e.author.iconURL && isValidImageUrl(e.author.iconURL) ? e.author.iconURL : undefined,
                url: e.author.url && isValidHttpUrl(e.author.url) ? e.author.url : undefined
            });
        }
        if (e.thumbnail && isValidImageUrl(e.thumbnail)) embed.setThumbnail(e.thumbnail);
        if (e.image && isValidImageUrl(e.image)) embed.setImage(e.image);

        const fields = [...(e.fields || [])];

        if (e.showDefaultFields !== false) {
            fields.push(
                { name: 'Hosted by', value: config.hostId ? `<@${config.hostId}>` : 'Unknown', inline: true },
                { name: 'Winners', value: String(config.winnerCount ?? 1), inline: true }
            );
            if (config.advanced?.showEntryCount !== false) {
                fields.push({ name: 'Entries', value: String(config.entryCount ?? 0), inline: true });
            }
            if (endsAtSec) {
                fields.push({ name: 'Ends', value: `<t:${endsAtSec}:R> (<t:${endsAtSec}:f>)`, inline: false });
            }
            if (requirementLines.length) fields.push({ name: 'Requirements', value: requirementLines.join('\n') });
            if (bonusLines.length) fields.push({ name: 'Bonus Entries', value: bonusLines.join('\n') });
            if (config.sponsor) fields.push({ name: 'Sponsored by', value: config.sponsor, inline: true });
        }

        if (fields.length) embed.addFields(fields.slice(0, DISCORD_LIMITS.EMBED_FIELDS));

        if (config.status === 'paused') {
            const base = description || '';
            embed.setDescription(`${base ? base + '\n\n' : ''}⏸ Entries are currently paused.`.slice(0, DISCORD_LIMITS.EMBED_DESCRIPTION));
        }
        if (config.status === 'cancelled') {
            embed.setColor(embeds.COLORS.danger).setTitle(`${embed.data.title || config.prize} (Cancelled)`.slice(0, DISCORD_LIMITS.EMBED_TITLE));
        }
        if (config.status === 'ended') {
            embed.setColor(embeds.COLORS.neutral).setTitle(`${embed.data.title || config.prize} (Ended)`.slice(0, DISCORD_LIMITS.EMBED_TITLE));
        }
        if (config.status === 'scheduled') {
            embed.setColor(embeds.COLORS.info);
        }

        payload.embeds.push(embed);
    }

    if (config.status !== 'draft') {
        const closed = disabled || (config.status && config.status !== 'active');
        payload.components.push(buildEntryButtonRow(config, { disabled: closed, giveawayId: config.id ?? 'preview' }));
    }

    if (preview) {
        payload.allowedMentions = { parse: [] };
    } else {
        payload.allowedMentions = buildAllowedMentions(config);
    }

    return payload;
}

/**
 * Builds the giveaway-end results message. Same "one canonical
 * builder" principle as buildGiveawayMessage - used for both the
 * ended-giveaway announcement and (with a fresh winner set) rerolls.
 */
function buildResultMessage(config, winnerIds, { title = 'Giveaway Results' } = {}) {
    const ctx = {
        prize: config.prize,
        winnerCount: config.winnerCount,
        id: config.id,
        hostId: config.hostId,
        sponsor: config.sponsor,
        channelId: config.channelId,
        guildName: config.guildName,
        endsAt: config.endsAt,
        winnerIds
    };

    const mentions = winnerIds.length ? winnerIds.map(id => `<@${id}>`).join(', ') : null;
    const result = config.result || {};

    let description;
    if (result.content) {
        description = resolvePlaceholders(result.content, ctx);
    } else {
        description = mentions
            ? `Congratulations ${mentions}! You won **${config.prize}**. Follow any staff instructions to claim your prize.`
            : `No eligible entrants - **${config.prize}** ended with no winner.`;
    }

    const embed = new EmbedBuilder()
        .setColor(normalizeHexColor(result.color) ?? (mentions ? embeds.COLORS.success : embeds.COLORS.warning))
        .setTitle(title)
        .setDescription(description.slice(0, DISCORD_LIMITS.EMBED_DESCRIPTION))
        .addFields({ name: 'Giveaway ID', value: String(config.id), inline: true });

    if (result.claimDeadlineMs) {
        embed.addFields({ name: 'Claim by', value: `<t:${Math.floor(result.claimDeadlineMs / 1000)}:f>`, inline: true });
    }

    return { content: null, embeds: [embed], allowedMentions: buildAllowedMentions({ allowedMentions: { users: true } }) };
}

/**
 * Builds a winner DM payload, or null when DMs are disabled/not
 * configured. Never throws - a malformed DM config should degrade to
 * "no DM sent", not break the end-of-giveaway flow (see
 * services/giveaways.js, which never lets a DM failure affect
 * giveaway completion either).
 */
function buildDMMessage(config, winnerId) {
    const dm = config.dm || {};
    if (!dm.enabled) return null;

    const ctx = {
        prize: config.prize,
        id: config.id,
        hostId: config.hostId,
        sponsor: config.sponsor,
        guildName: config.guildName
    };

    const content = dm.message
        ? resolvePlaceholders(dm.message, ctx)
        : `🎉 Congratulations! You won **${config.prize}** in ${config.guildName || 'the server'}. Giveaway ID: ${config.id}.`;

    return { content: content.slice(0, DISCORD_LIMITS.MESSAGE_CONTENT) };
}

module.exports = {
    DISCORD_LIMITS,
    COLOR_PRESETS,
    BUTTON_STYLES,
    TEMPLATES,
    PLACEHOLDER_HELP,
    isValidImageUrl,
    isValidHttpUrl,
    normalizeHexColor,
    validateConfig,
    resolvePlaceholders,
    buildRequirementLines,
    buildBonusLines,
    buildAllowedMentions,
    buildEntryButtonRow,
    buildGiveawayMessage,
    buildResultMessage,
    buildDMMessage
};
