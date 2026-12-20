'use strict';

const { EmbedBuilder } = require('discord.js');
const theme = require('../services/theme');

// OSCAR DESIGN SYSTEM
//
// Single source of truth for embed colours used across the bot. Commands should build embeds
// through this module instead of instantiating EmbedBuilder with
// their own ad-hoc colours, so moderation, tickets,
// help, and every other system share one visual language.
//
// Color usage:
//   primary  - branding, neutral information (Oscar gold unless the server picked a /theme)
//   success  - a positive action/state (ticket created, unbanned)
//   danger   - a destructive action or hard failure (ban, error)
//   warning  - a caution or a moderation warning (warn, timeout)
//   info     - a neutral notice that isn't success/failure
//   neutral  - informational reference embeds (userinfo, serverinfo)

const COLORS = {
    // follows the server's /theme inside a command or event
    get primary() {
        return theme.current();
    },
    success: 0x22C55E,
    danger: 0xEF4444,
    warning: 0xF59E0B,
    info: 0x5865F2,
    neutral: 0x64748B
};

/**
 * Base embed with the standard colour. Embeds never carry a footer or
 * a timestamp.
 */
function base({ color = COLORS.primary } = {}) {
    return new EmbedBuilder().setColor(color);
}

/**
 * General-purpose card builder. Every field is optional; only what's
 * passed gets added, so a command only pays for the fields it needs.
 */
function card({ title, description, fields, color, thumbnail } = {}) {
    const embed = base({ color });

    if (title) embed.setTitle(title);
    if (description) embed.setDescription(description);
    if (fields && fields.length) embed.addFields(fields);
    if (thumbnail) embed.setThumbnail(thumbnail);

    return embed;
}

const success = (title, description, opts = {}) =>
    card({ title, description, color: COLORS.success, ...opts });

const error = (title, description, opts = {}) =>
    card({ title, description, color: COLORS.danger, ...opts });

const info = (title, description, opts = {}) =>
    card({ title, description, color: COLORS.info, ...opts });

const warning = (title, description, opts = {}) =>
    card({ title, description, color: COLORS.warning, ...opts });

const neutral = (title, description, opts = {}) =>
    card({ title, description, color: COLORS.neutral, ...opts });

module.exports = { COLORS, base, card, success, error, info, warning, neutral };
