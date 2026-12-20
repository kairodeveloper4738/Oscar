'use strict';

// The /steal command and its text version (!steal) share this file: it
// works out what the member pointed at, copies it into the server and
// builds the reply. The command files only deal with their own input.

const { PermissionFlagsBits } = require('discord.js');

const expressions = require('./expressions');
const embeds = require('../utils/embeds');
const { canManage } = require('../utils/permissions');

const NEEDED = PermissionFlagsBits.ManageGuildExpressions;

const fail = text => ({ content: text });

const markup = e => `<${e.animated ? 'a' : ''}:${e.name}:${e.id}>`;
const clip = (text, n) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);

/** Null when the member and the bot are both allowed, otherwise the sentence to reply with. */
function checkAccess(guild, member) {
    if (!canManage(member, NEEDED)) {
        return 'You need the Manage Expressions permission to add emojis and stickers.';
    }

    return expressions.botPermissionProblem(guild);
}

function emojiReply(guild, { added, failed, skipped }) {
    if (!added.length && failed.length === 1) return fail(failed[0].reason);

    const fields = [];

    if (failed.length) {
        fields.push({
            name: 'Not added',
            value: clip(failed.map(f => `:${f.emoji.name || f.emoji.id}: - ${f.reason}`).join('\n'), 1024)
        });
    }

    if (skipped) {
        fields.push({ name: 'Skipped', value: `Only ${expressions.MAX_PER_COMMAND} emojis are copied at a time. ${skipped} more were left out.` });
    }

    fields.push({ name: 'Emoji slots', value: expressions.slotSummary(guild) });

    return {
        embeds: [embeds.card({
            title: added.length === 1 ? 'Emoji added' : `${added.length} emojis added`,
            description: added.map(e => `${markup(e)}  \`:${e.name}:\``).join('\n') || 'Nothing could be added.',
            color: added.length ? embeds.COLORS.success : embeds.COLORS.danger,
            fields
        })]
    };
}

function stickerReply(result, sticker) {
    if (!result.ok) return fail(result.reason);

    return {
        embeds: [embeds.card({
            title: 'Sticker added',
            description: `**${result.sticker.name}**`,
            thumbnail: sticker.url,
            color: embeds.COLORS.success
        })]
    };
}

/**
 * /steal emoji: `source` can be pasted emojis, an emoji image link from
 * Discord, or a link/ID of a message to take the emojis from.
 */
async function stealEmoji({ guild, client, member, channel, source, name }) {
    const denied = checkAccess(guild, member);
    if (denied) return fail(denied);

    let emojis = expressions.parseEmojis(source);

    if (!emojis.length) {
        const link = expressions.parseEmojiLink(source);
        if (link) emojis = [link];
    }

    if (!emojis.length) {
        const ref = expressions.parseMessageRef(source);

        if (ref) {
            const found = await expressions.fetchSourceMessage(client, ref, { userId: member.id, fallbackChannel: channel });
            if (found.error) return fail(found.error);

            emojis = expressions.collectFromMessage(found.message).emojis;
            if (!emojis.length) return fail('That message does not have any custom emojis.');
        }
    }

    if (!emojis.length) {
        return fail('I could not find a custom emoji there. Paste the emoji, a Discord emoji link, or a message link.');
    }

    const result = await expressions.addEmojis(guild, emojis, {
        renameTo: name,
        reason: `Emoji copied by ${member.user?.tag ?? member.id}`
    });

    return emojiReply(guild, result);
}

/** /steal sticker: takes the sticker from the message that was linked. */
async function stealSticker({ guild, client, member, channel, source, name }) {
    const denied = checkAccess(guild, member);
    if (denied) return fail(denied);

    const ref = expressions.parseMessageRef(source);
    if (!ref) return fail('Give me the link or ID of a message that has the sticker.');

    const found = await expressions.fetchSourceMessage(client, ref, { userId: member.id, fallbackChannel: channel });
    if (found.error) return fail(found.error);

    const sticker = expressions.collectFromMessage(found.message).stickers[0];
    if (!sticker) return fail('That message does not have a sticker.');

    const result = await expressions.addSticker(guild, sticker, {
        renameTo: name,
        reason: `Sticker copied by ${member.user?.tag ?? member.id}`
    });

    return stickerReply(result, sticker);
}

/**
 * !steal: copies whatever is on one message. Stickers win over emojis
 * when a message has both, since that is what people are usually after.
 */
async function stealFromMessage({ guild, member, source, name }) {
    const denied = checkAccess(guild, member);
    if (denied) return fail(denied);

    const { emojis, stickers } = expressions.collectFromMessage(source);

    if (stickers.length) {
        const result = await expressions.addSticker(guild, stickers[0], {
            renameTo: name,
            reason: `Sticker copied by ${member.user?.tag ?? member.id}`
        });

        return stickerReply(result, stickers[0]);
    }

    if (!emojis.length) return fail('I could not find a custom emoji or sticker to copy.');

    const result = await expressions.addEmojis(guild, emojis, {
        renameTo: name,
        reason: `Emoji copied by ${member.user?.tag ?? member.id}`
    });

    return emojiReply(guild, result);
}

// Split a list of emoji markup into pieces that fit in an embed description.
function chunk(items, limit = 3800) {
    const pages = [];
    let current = '';

    for (const item of items) {
        if (current && current.length + item.length + 1 > limit) {
            pages.push(current);
            current = '';
        }
        current += (current ? ' ' : '') + item;
    }

    if (current) pages.push(current);
    return pages;
}

/** The server's emojis as embeds, static first, with slot counts in the titles. Empty when there are none. */
function listEmbeds(guild) {
    const all = [...guild.emojis.cache.values()];
    const slots = expressions.emojiSlots(guild);
    const pages = [];

    const sections = [
        ['Static emojis', all.filter(e => !e.animated), slots.staticUsed],
        ['Animated emojis', all.filter(e => e.animated), slots.animatedUsed]
    ];

    for (const [label, list, used] of sections) {
        chunk(list.map(markup)).forEach((text, i) => pages.push(embeds.card({
            title: i === 0 ? `${label} (${used}/${slots.limit})` : undefined,
            description: text
        })));
    }

    return pages.slice(0, 10);
}

module.exports = { checkAccess, stealEmoji, stealSticker, stealFromMessage, emojiReply, markup, listEmbeds };
