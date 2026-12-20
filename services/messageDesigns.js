'use strict';

// MESSAGE DESIGNS
//
// How the welcome, goodbye and level-up messages look. Each server picks:
//   card   - Oscar's detailed card (welcome and goodbye only)
//   embed  - a custom embed: title, text, colour, picture
//   text   - plain text
// Everything is edited on the dashboard, with a preview.

const database = require('./database');
const cardRows = require('./cardRows');

const { db } = database;

const KINDS = Object.freeze(['welcome', 'goodbye', 'levelup']);
const STYLES = Object.freeze(['card', 'embed', 'text']);
const THUMBNAILS = Object.freeze(['avatar', 'server', 'none']);
const HEX = /^#?[0-9a-fA-F]{6}$/;
const IMAGE_TOKENS = ['{avatar}', '{servericon}'];

const LIMITS = Object.freeze({ content: 1000, title: 256, description: 2000, image: 500, deleteAfter: 3600 });

const DEFAULTS = Object.freeze({
    welcome: { style: 'card', content: '', title: 'Welcome to {server}!', description: 'Welcome {user}! You are member #{membercount}.', color: '#D4AF37', thumbnail: 'avatar', imageUrl: '', ping: false, deleteAfter: 0, dm: false, cardTitle: 'Welcome to {server}', cardColor: '', showAvatar: true, rows: {} },
    goodbye: { style: 'card', content: '', title: 'Goodbye, {username}', description: '**{username}** has left **{server}** after {duration}.', color: '#EF4444', thumbnail: 'avatar', imageUrl: '', ping: false, deleteAfter: 0, dm: false, cardTitle: 'Goodbye from {server}', cardColor: '', showAvatar: true, rows: {} },
    levelup: { style: 'text', content: '', title: 'Level up!', description: '{user} reached **level {level}**.', color: '#D4AF37', thumbnail: 'avatar', imageUrl: '', ping: false, deleteAfter: 0, dm: false, progress: true }
});

db.exec(`
CREATE TABLE IF NOT EXISTS message_designs(
    guild_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    design TEXT NOT NULL,
    PRIMARY KEY(guild_id, kind)
);
`);

const cache = new Map();
const key = (guildId, kind) => `${guildId}:${kind}`;

/** True once the server has saved its own design. Until then Oscar keeps the look it always had. */
function exists(guildId, kind) {
    return !!db.prepare('SELECT 1 FROM message_designs WHERE guild_id=? AND kind=?').get(guildId, kind);
}

function get(guildId, kind) {
    if (!KINDS.includes(kind)) return null;
    const cached = cache.get(key(guildId, kind));
    if (cached) return cached;

    let stored = {};
    try {
        const row = db.prepare('SELECT design FROM message_designs WHERE guild_id=? AND kind=?').get(guildId, kind);
        stored = row ? JSON.parse(row.design) : {};
    } catch { stored = {}; }

    const design = { ...DEFAULTS[kind], ...stored };
    cache.set(key(guildId, kind), design);
    return design;
}

const validImage = value => !value || IMAGE_TOKENS.includes(value) || (/^https:\/\/[^\s]+$/i.test(value) && value.length <= LIMITS.image);

/** Checks what the dashboard sent. Returns { design } or { errors }. */
function validate(kind, input = {}) {
    if (!KINDS.includes(kind)) return { errors: ['Unknown message.'] };

    const errors = [];
    const base = DEFAULTS[kind];
    const out = {};

    out.style = STYLES.includes(input.style) ? input.style : base.style;
    if (out.style === 'card' && kind === 'levelup') errors.push('Level-up messages can be an embed or plain text.');

    const text = (name, max, label) => {
        const value = String(input[name] ?? '').trim();
        if (value.length > max) errors.push(`${label} can be at most ${max} characters.`);
        out[name] = value.slice(0, max);
    };
    text('content', LIMITS.content, 'The text above the embed');
    text('title', LIMITS.title, 'The title');
    text('description', LIMITS.description, 'The message');

    if (out.style === 'text' && !out.description) errors.push('Write the message.');
    if (out.style === 'embed' && !out.description && !out.title) errors.push('An embed needs a title or a message.');

    const color = String(input.color ?? base.color).trim();
    if (!HEX.test(color)) errors.push('Pick a colour like #D4AF37.');
    out.color = HEX.test(color) ? `#${color.replace('#', '').toUpperCase()}` : base.color;

    out.thumbnail = THUMBNAILS.includes(input.thumbnail) ? input.thumbnail : base.thumbnail;

    const image = String(input.imageUrl ?? '').trim();
    if (!validImage(image)) errors.push('The picture must be an https link, {avatar} or {servericon}.');
    out.imageUrl = validImage(image) ? image : '';

    // Oscar's card: its heading, picture, edge colour and which lines it shows.
    if (kind !== 'levelup') {
        const cardTitle = String(input.cardTitle ?? base.cardTitle).trim();
        if (cardTitle.length > 100) errors.push('The card title can be at most 100 characters.');
        out.cardTitle = cardTitle.slice(0, 100) || base.cardTitle;
        const cardColor = String(input.cardColor ?? '').trim();
        if (cardColor && !HEX.test(cardColor)) errors.push('Pick a card colour like #D4AF37, or leave it empty.');
        out.cardColor = cardColor && HEX.test(cardColor) ? `#${cardColor.replace('#', '').toUpperCase()}` : '';
        out.showAvatar = input.showAvatar === undefined ? true : !!input.showAvatar;
        out.rows = cardRows.sanitize(kind, input.rows);
    }

    out.ping = !!input.ping;
    out.dm = kind === 'welcome' ? !!input.dm : false;
    if (kind === 'levelup') out.progress = input.progress === undefined ? true : !!input.progress;

    const deleteAfter = Number(input.deleteAfter ?? 0);
    if (!Number.isInteger(deleteAfter) || deleteAfter < 0 || deleteAfter > LIMITS.deleteAfter) errors.push('Delete after must be from 0 to 3600 seconds.');
    out.deleteAfter = Number.isInteger(deleteAfter) ? Math.min(Math.max(deleteAfter, 0), LIMITS.deleteAfter) : 0;

    return errors.length ? { errors } : { design: out };
}

function save(guildId, kind, input) {
    const checked = validate(kind, input);
    if (checked.errors) return checked;
    db.prepare('INSERT INTO message_designs(guild_id, kind, design) VALUES(?,?,?) ON CONFLICT(guild_id, kind) DO UPDATE SET design=excluded.design')
        .run(guildId, kind, JSON.stringify(checked.design));
    cache.delete(key(guildId, kind));
    return { design: get(guildId, kind) };
}

function reset(guildId, kind) {
    db.prepare('DELETE FROM message_designs WHERE guild_id=? AND kind=?').run(guildId, kind);
    cache.delete(key(guildId, kind));
    return get(guildId, kind);
}

const bar = (share, size = 14) => {
    const filled = Math.max(0, Math.min(size, Math.round(share * size)));
    return '\u2588'.repeat(filled) + '\u2591'.repeat(size - filled);
};

function fill(template, ctx) {
    const map = {
        '{user}': ctx.mention,
        '{username}': ctx.username,
        '{userid}': ctx.userId,
        '{server}': ctx.server,
        '{membercount}': ctx.memberCount,
        '{level}': ctx.level,
        '{duration}': ctx.duration,
        '{reason}': ctx.reason,
        '{moderator}': ctx.moderator
    };

    let text = String(template);
    for (const [token, value] of Object.entries(map)) {
        if (value !== undefined && value !== null) text = text.replaceAll(token, String(value));
    }
    return text;
}

/** Everything a template can use, from a member and the server. `extra` adds duration, reason, moderator, level. */
function contextFor(member, guild, extra = {}) {
    const user = member.user ?? member;
    const clean = String(user.username ?? member.username ?? 'member').replace(/([*_`~|\\>])/g, '\\$1');

    return {
        mention: `<@${member.id ?? user.id}>`,
        username: clean,
        userId: String(member.id ?? user.id),
        server: guild?.name ?? 'this server',
        memberCount: guild?.memberCount ?? '',
        avatar: typeof user.displayAvatarURL === 'function' ? user.displayAvatarURL({ size: 256 }) : null,
        serverIcon: typeof guild?.iconURL === 'function' ? guild.iconURL({ size: 256 }) : null,
        ...extra
    };
}

/**
 * Turns a design into something channel.send() accepts, or null for the card
 * style, where the caller builds its own card.
 */
function render(design, ctx, { force = false } = {}) {
    if (design.style === 'card' && !force) return null;

    const content = [];
    const allowed = design.ping ? { users: [ctx.userId] } : { parse: [] };
    if (design.ping && !String(design.content + design.description).includes('{user}')) content.push(ctx.mention);

    if (design.style === 'text' || design.style === 'card') {
        content.push(fill(design.description || design.content, ctx));
        return { content: content.join(' ').slice(0, 2000), allowedMentions: allowed };
    }

    if (design.content) content.push(fill(design.content, ctx));

    const embed = { color: parseInt(design.color.replace('#', ''), 16) };
    if (design.title) embed.title = fill(design.title, ctx).slice(0, 256);

    let description = design.description ? fill(design.description, ctx) : '';
    if (design.progress && ctx.progress) description += `${description ? '\n\n' : ''}${bar(ctx.progress.xp / ctx.progress.need)}  ${ctx.progress.xp} / ${ctx.progress.need} XP`;
    if (description) embed.description = description.slice(0, 4000);

    const icon = token => (token === '{avatar}' ? ctx.avatar : token === '{servericon}' ? ctx.serverIcon : null);
    const thumb = design.thumbnail === 'avatar' ? ctx.avatar : design.thumbnail === 'server' ? ctx.serverIcon : null;
    if (thumb) embed.thumbnail = { url: thumb };

    const image = IMAGE_TOKENS.includes(design.imageUrl) ? icon(design.imageUrl) : design.imageUrl;
    if (image) embed.image = { url: image };

    return { content: content.join(' ').slice(0, 2000) || undefined, embeds: [embed], allowedMentions: allowed };
}

/** Removes a message later, if the server asked for that. Timers do not survive a restart. */
function scheduleDelete(message, design) {
    if (!design.deleteAfter || !message?.delete) return;
    const timer = setTimeout(() => message.delete().catch(() => {}), design.deleteAfter * 1000);
    timer.unref?.();
}

module.exports = { KINDS, STYLES, THUMBNAILS, LIMITS, DEFAULTS, exists, get, save, reset, validate, contextFor, fill, render, scheduleDelete, bar };
