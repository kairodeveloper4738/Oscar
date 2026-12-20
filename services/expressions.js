'use strict';

// Server emojis and stickers: parsing what people paste, copying it into
// a server, and keeping track of the slot limits.
//
// Used by /steal, /emoji and the !steal text command, so the three of
// them behave the same way.
//
// Only Discord's own CDN is ever downloaded from. Arbitrary links are
// refused on purpose: the bot would otherwise fetch whatever address a
// member types in. To add a picture from somewhere else, upload it with
// /emoji add instead.

const { PermissionFlagsBits, StickerFormatType } = require('discord.js');

const EMOJI_LIMIT_BY_TIER = { 0: 50, 1: 100, 2: 150, 3: 250 };
const STICKER_LIMIT_BY_TIER = { 0: 5, 1: 15, 2: 30, 3: 60 };

const MAX_EMOJI_BYTES = 256 * 1024;
const MAX_STICKER_BYTES = 512 * 1024;
const MAX_PER_COMMAND = 15;
const DOWNLOAD_TIMEOUT_MS = 10000;

const CDN_HOSTS = new Set(['cdn.discordapp.com', 'media.discordapp.net']);

const EMOJI_MARKUP = /<(a?):(\w{2,32}):(\d{17,20})>/g;
const MESSAGE_LINK = /^https?:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/channels\/(\d{17,20}|@me)\/(\d{17,20})\/(\d{17,20})\/?$/i;

// Reading what was pasted

function emojiUrl(id, animated, size = 128) {
    return `https://cdn.discordapp.com/emojis/${id}.${animated ? 'gif' : 'png'}?size=${size}&quality=lossless`;
}

/** Every custom emoji in a piece of text, once each, in the order they appear. */
function parseEmojis(text) {
    const found = new Map();

    for (const [, animated, name, id] of String(text ?? '').matchAll(EMOJI_MARKUP)) {
        if (!found.has(id)) found.set(id, { id, name, animated: animated === 'a' });
    }

    return [...found.values()];
}

/** A discord.com/channels/... link, or a bare message ID. */
function parseMessageRef(text) {
    const value = String(text ?? '').trim();
    const link = MESSAGE_LINK.exec(value);

    if (link) return { guildId: link[1], channelId: link[2], messageId: link[3] };
    if (/^\d{17,20}$/.test(value)) return { guildId: null, channelId: null, messageId: value };

    return null;
}

/** An image link on Discord's CDN that looks like an emoji. */
function parseEmojiLink(text) {
    let url;

    try {
        url = new URL(String(text ?? '').trim());
    } catch {
        return null;
    }

    if (url.protocol !== 'https:' || !CDN_HOSTS.has(url.hostname)) return null;

    const match = /^\/emojis\/(\d{17,20})\.(png|webp|gif|jpg|jpeg)$/i.exec(url.pathname);
    if (!match) return null;

    return { id: match[1], name: null, animated: match[2].toLowerCase() === 'gif' || url.searchParams.get('animated') === 'true' };
}

/** Turn anything a member might type into a name Discord accepts (2 to 32 letters, digits, underscores). */
function cleanName(input, fallback = 'emoji') {
    let name = String(input ?? '')
        .trim()
        .replace(/^:+|:+$/g, '')
        .replace(/[^\w]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 32);

    if (name.length < 2) name = fallback;
    return name;
}

// Limits

function emojiLimit(guild) {
    const base = EMOJI_LIMIT_BY_TIER[guild.premiumTier] ?? 50;
    return guild.features?.includes('MORE_EMOJI') ? Math.max(base, 200) : base;
}

function stickerLimit(guild) {
    const base = STICKER_LIMIT_BY_TIER[guild.premiumTier] ?? 5;
    return guild.features?.includes('MORE_STICKERS') ? Math.max(base, 60) : base;
}

/** How many static and animated emoji slots are used and free. */
function emojiSlots(guild) {
    const all = [...guild.emojis.cache.values()];
    const animatedUsed = all.filter(e => e.animated).length;
    const staticUsed = all.length - animatedUsed;
    const limit = emojiLimit(guild);

    return {
        limit,
        staticUsed,
        animatedUsed,
        staticFree: Math.max(0, limit - staticUsed),
        animatedFree: Math.max(0, limit - animatedUsed)
    };
}

function slotSummary(guild) {
    const s = emojiSlots(guild);
    return `Static ${s.staticUsed}/${s.limit}, animated ${s.animatedUsed}/${s.limit}`;
}

/** What the bot is missing to manage emojis and stickers here, or null. */
function botPermissionProblem(guild) {
    const perms = guild.members.me?.permissions;

    if (perms?.has(PermissionFlagsBits.CreateGuildExpressions) || perms?.has(PermissionFlagsBits.ManageGuildExpressions)) {
        return null;
    }

    return 'I need the **Create Expressions** permission to add emojis and stickers here.';
}

// Downloading

async function download(url, maxBytes) {
    const parsed = new URL(url);

    if (parsed.protocol !== 'https:' || !CDN_HOSTS.has(parsed.hostname)) {
        throw new Error('Only images hosted on Discord can be copied.');
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);

    try {
        const response = await fetch(url, { signal: controller.signal, redirect: 'error' });

        if (!response.ok) throw new Error(`Discord returned ${response.status} for that image.`);

        const declared = Number(response.headers.get('content-length'));
        if (declared && declared > maxBytes) throw new Error('too-large');

        const buffer = Buffer.from(await response.arrayBuffer());
        if (buffer.length > maxBytes) throw new Error('too-large');

        return buffer;
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Fetch an emoji image. Animated emojis can go over Discord's 256 KB
 * limit at full size, so smaller renditions are tried before giving up.
 */
async function downloadEmoji(emoji) {
    let lastError = null;

    for (const size of [128, 64, 32]) {
        try {
            return await download(emojiUrl(emoji.id, emoji.animated, size), MAX_EMOJI_BYTES);
        } catch (error) {
            lastError = error;
            if (error.message !== 'too-large') break;
        }
    }

    throw lastError?.message === 'too-large'
        ? new Error('The image is over Discord\'s 256 KB limit even when shrunk.')
        : lastError;
}

// Turning Discord's errors into something readable

function explain(error) {
    switch (error?.code) {
        case 30008: return 'This server has no free emoji slots left.';
        case 30039: return 'This server has no free sticker slots left.';
        case 50013: return 'I do not have permission to do that here.';
        case 50035: return 'Discord rejected the image or the name.';
        case 10014: return 'That emoji no longer exists.';
        default: return error?.message || 'Something went wrong.';
    }
}

// Copying emojis in

/** A name that is not already used by another emoji in the server. */
function freeName(guild, wanted) {
    const taken = new Set(guild.emojis.cache.map(e => e.name));
    if (!taken.has(wanted)) return wanted;

    for (let n = 2; n < 100; n++) {
        const suffix = `_${n}`;
        const candidate = `${wanted.slice(0, 32 - suffix.length)}${suffix}`;
        if (!taken.has(candidate)) return candidate;
    }

    return wanted;
}

/**
 * Add emojis to a server, one at a time (Discord rate limits this).
 * `renameTo` only applies when a single emoji is being copied.
 */
async function addEmojis(guild, emojis, { renameTo = null, reason = 'Emoji copied with Oscar' } = {}) {
    const added = [];
    const failed = [];
    const list = emojis.slice(0, MAX_PER_COMMAND);
    const skipped = emojis.length - list.length;

    for (const emoji of list) {
        const slots = emojiSlots(guild);
        const free = emoji.animated ? slots.animatedFree : slots.staticFree;

        if (!free) {
            failed.push({ emoji, reason: `No free ${emoji.animated ? 'animated' : 'static'} emoji slots left.` });
            continue;
        }

        try {
            const attachment = await downloadEmoji(emoji);
            const name = freeName(guild, cleanName(list.length === 1 && renameTo ? renameTo : emoji.name, `emoji_${emoji.id.slice(-4)}`));
            const created = await guild.emojis.create({ attachment, name, reason });

            added.push(created);
        } catch (error) {
            failed.push({ emoji, reason: explain(error) });
        }
    }

    return { added, failed, skipped };
}

/** Add an emoji from an image the member uploaded to Discord. */
async function addUploadedEmoji(guild, attachment, wantedName, { reason = 'Emoji added with Oscar' } = {}) {
    const type = String(attachment.contentType || '').split(';')[0];

    if (!['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(type)) {
        return { ok: false, reason: 'The file has to be a PNG, JPG, GIF or WebP image.' };
    }

    if (attachment.size > MAX_EMOJI_BYTES) {
        return { ok: false, reason: `The image is ${Math.ceil(attachment.size / 1024)} KB. Emojis can be at most 256 KB.` };
    }

    const animated = type === 'image/gif';
    const slots = emojiSlots(guild);

    if (!(animated ? slots.animatedFree : slots.staticFree)) {
        return { ok: false, reason: `This server has no free ${animated ? 'animated' : 'static'} emoji slots left.` };
    }

    try {
        const buffer = await download(attachment.url, MAX_EMOJI_BYTES);
        const name = freeName(guild, cleanName(wantedName));
        const emoji = await guild.emojis.create({ attachment: buffer, name, reason });

        return { ok: true, emoji };
    } catch (error) {
        return { ok: false, reason: explain(error) };
    }
}

/** A server emoji from something pasted, an ID or a name. */
function findGuildEmoji(guild, text) {
    const value = String(text ?? '').trim();
    const pasted = parseEmojis(value)[0];

    if (pasted) return guild.emojis.cache.get(pasted.id) ?? null;
    if (/^\d{17,20}$/.test(value)) return guild.emojis.cache.get(value) ?? null;

    const wanted = value.replace(/^:+|:+$/g, '').toLowerCase();
    return guild.emojis.cache.find(e => e.name?.toLowerCase() === wanted) ?? null;
}

// Copying stickers in

function stickerCopyProblem(sticker) {
    if (sticker.guildId == null && sticker.type === 1) {
        return 'That is one of Discord\'s built-in stickers, which cannot be copied.';
    }

    if (sticker.format === StickerFormatType.Lottie) {
        return 'Animated Lottie stickers cannot be uploaded by bots.';
    }

    if (sticker.format === StickerFormatType.GIF) {
        return 'GIF stickers cannot be uploaded to a server.';
    }

    return null;
}

async function addSticker(guild, sticker, { renameTo = null, reason = 'Sticker copied with Oscar' } = {}) {
    const problem = stickerCopyProblem(sticker);
    if (problem) return { ok: false, reason: problem };

    if (guild.stickers.cache.size >= stickerLimit(guild)) {
        return { ok: false, reason: 'This server has no free sticker slots left.' };
    }

    try {
        const file = await download(sticker.url, MAX_STICKER_BYTES);
        const name = String(renameTo || sticker.name).trim().slice(0, 30);
        const tags = String(sticker.tags || sticker.name || 'sticker').slice(0, 200);

        const created = await guild.stickers.create({
            file,
            name: name.length >= 2 ? name : 'sticker',
            tags,
            description: sticker.description || null,
            reason
        });

        return { ok: true, sticker: created };
    } catch (error) {
        return {
            ok: false,
            reason: error.message === 'too-large' ? 'The sticker is over Discord\'s 512 KB limit.' : explain(error)
        };
    }
}

// Finding things in a message

/** Custom emojis (text and reactions) and stickers on a message. */
function collectFromMessage(message) {
    const emojis = new Map();

    for (const emoji of parseEmojis(message.content)) emojis.set(emoji.id, emoji);

    for (const reaction of message.reactions?.cache?.values?.() ?? []) {
        const { id, name, animated } = reaction.emoji ?? {};
        if (id && !emojis.has(id)) emojis.set(id, { id, name, animated: !!animated });
    }

    return {
        emojis: [...emojis.values()],
        stickers: [...(message.stickers?.values?.() ?? [])]
    };
}

/**
 * Load the message a member pointed at, but only if both the bot and the
 * member can see it. A link must never be a way to read a channel the
 * member has no access to.
 */
async function fetchSourceMessage(client, ref, { userId, fallbackChannel = null }) {
    let channel = fallbackChannel;
    let guild = fallbackChannel?.guild ?? null;

    if (ref.channelId) {
        guild = client.guilds.cache.get(ref.guildId) ?? null;
        if (!guild) return { error: 'I am not in the server that message is from, so I cannot read it. Paste the emoji itself instead.' };

        channel = await guild.channels.fetch(ref.channelId).catch(() => null);
    }

    if (!channel?.messages) return { error: 'I could not find that channel.' };

    const need = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory];
    const me = guild.members.me;

    if (!channel.permissionsFor(me)?.has(need)) return { error: 'I cannot read messages in that channel.' };

    const member = await guild.members.fetch(userId).catch(() => null);
    if (!member || !channel.permissionsFor(member)?.has(need)) return { error: 'You cannot read messages in that channel.' };

    const message = await channel.messages.fetch(ref.messageId).catch(() => null);
    if (!message) return { error: 'I could not find that message.' };

    return { message };
}

module.exports = {
    MAX_PER_COMMAND,
    parseEmojis,
    parseMessageRef,
    parseEmojiLink,
    emojiUrl,
    cleanName,
    emojiLimit,
    stickerLimit,
    emojiSlots,
    slotSummary,
    botPermissionProblem,
    addEmojis,
    addUploadedEmoji,
    findGuildEmoji,
    addSticker,
    stickerCopyProblem,
    collectFromMessage,
    fetchSourceMessage,
    explain
};
