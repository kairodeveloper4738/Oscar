'use strict';

// SUGGESTIONS
//
// Members post an idea, others vote with buttons, and staff mark it
// approved or denied. One vote per member, changeable.

const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');

const db = require('./database');
const embeds = require('../utils/embeds');

const PREFIX = 'oscar_sugg:';
const MAX_LENGTH = 1500;
const COOLDOWN_MS = 60 * 1000;

const lastPost = new Map();

const getChannelId = guildId => db.db.prepare('SELECT channel_id FROM suggestion_config WHERE guild_id=?').get(guildId)?.channel_id ?? null;

function setChannel(guildId, channelId) {
    db.db.prepare(
        'INSERT INTO suggestion_config(guild_id, channel_id) VALUES(?,?) ON CONFLICT(guild_id) DO UPDATE SET channel_id=excluded.channel_id'
    ).run(guildId, channelId);
}

const get = id => db.db.prepare('SELECT * FROM suggestions WHERE id=?').get(id) || null;
const getForGuild = (guildId, id) => db.db.prepare('SELECT * FROM suggestions WHERE id=? AND guild_id=?').get(id, guildId) || null;

function create({ guildId, channelId, userId, content }, now = Date.now()) {
    return db.db.prepare(
        'INSERT INTO suggestions(guild_id, channel_id, user_id, content, created_at) VALUES(?,?,?,?,?)'
    ).run(guildId, channelId, userId, content.slice(0, MAX_LENGTH), now).lastInsertRowid;
}

/** Returns ms left on the member's cooldown (0 when free to post). */
function cooldownLeft(guildId, userId, now = Date.now()) {
    const last = lastPost.get(`${guildId}:${userId}`);
    if (last === undefined) return 0;
    return Math.max(0, COOLDOWN_MS - (now - last));
}

function markPosted(guildId, userId, now = Date.now()) {
    lastPost.set(`${guildId}:${userId}`, now);
}

function vote(suggestionId, userId, value) {
    const current = db.db.prepare('SELECT vote FROM suggestion_votes WHERE suggestion_id=? AND user_id=?').get(suggestionId, userId);

    if (current?.vote === value) {
        db.db.prepare('DELETE FROM suggestion_votes WHERE suggestion_id=? AND user_id=?').run(suggestionId, userId);
        return 0;
    }

    db.db.prepare(
        'INSERT INTO suggestion_votes(suggestion_id, user_id, vote) VALUES(?,?,?) ON CONFLICT(suggestion_id, user_id) DO UPDATE SET vote=excluded.vote'
    ).run(suggestionId, userId, value);

    return value;
}

function tally(suggestionId) {
    const rows = db.db.prepare('SELECT vote, COUNT(*) AS n FROM suggestion_votes WHERE suggestion_id=? GROUP BY vote').all(suggestionId);
    return { up: rows.find(r => r.vote === 1)?.n ?? 0, down: rows.find(r => r.vote === -1)?.n ?? 0 };
}

function decide(id, status, reason = null) {
    return db.db.prepare("UPDATE suggestions SET status=?, reason=? WHERE id=? AND status='open'").run(status, reason, id).changes > 0;
}

const STATUS_COLOR = { open: undefined, approved: embeds.COLORS.success, denied: embeds.COLORS.danger };

function buildMessage(suggestion) {
    const t = tally(suggestion.id);
    const closed = suggestion.status !== 'open';

    const embed = embeds.card({
        title: `Suggestion #${suggestion.id}`,
        description: suggestion.content,
        color: STATUS_COLOR[suggestion.status],
        fields: [
            { name: 'Submitted by', value: `<@${suggestion.user_id}>`, inline: true },
            { name: 'Votes', value: `${t.up} for, ${t.down} against`, inline: true },
            ...(closed ? [{
                name: suggestion.status === 'approved' ? 'Approved' : 'Denied',
                value: suggestion.reason || 'No reason given.',
                inline: false
            }] : [])
        ]
    });

    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`${PREFIX}${suggestion.id}:up`).setLabel('For').setStyle(ButtonStyle.Success).setDisabled(closed),
        new ButtonBuilder().setCustomId(`${PREFIX}${suggestion.id}:down`).setLabel('Against').setStyle(ButtonStyle.Danger).setDisabled(closed)
    );

    return { embeds: [embed], components: [row], allowedMentions: { parse: [] } };
}

async function refreshMessage(client, suggestion) {
    if (!suggestion.message_id) return;

    const channel = client.channels.cache.get(suggestion.channel_id) ?? await client.channels.fetch(suggestion.channel_id).catch(() => null);
    const message = await channel?.messages?.fetch(suggestion.message_id).catch(() => null);
    await message?.edit(buildMessage(suggestion)).catch(() => {});
}

async function handleButton(interaction) {
    const [, rawId, direction] = interaction.customId.split(':');
    const suggestion = getForGuild(interaction.guildId, Number(rawId));

    if (!suggestion) return interaction.reply({ content: 'This suggestion no longer exists.', flags: MessageFlags.Ephemeral });
    if (suggestion.status !== 'open') return interaction.reply({ content: 'Voting on this suggestion is closed.', flags: MessageFlags.Ephemeral });

    vote(suggestion.id, interaction.user.id, direction === 'up' ? 1 : -1);
    await interaction.update(buildMessage(suggestion));
}

module.exports = {
    PREFIX, MAX_LENGTH, COOLDOWN_MS,
    getChannelId, setChannel, get, getForGuild, create, cooldownLeft, markPosted, vote, tally, decide, buildMessage, refreshMessage, handleButton
};
