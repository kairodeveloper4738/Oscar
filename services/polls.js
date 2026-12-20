'use strict';

const {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    MessageFlags
} = require('discord.js');

const embeds = require('../utils/embeds');
const { e } = require('../safety/src/utils/emojis');

const SWEEP_MS = 30 * 1000;
const BAR_LENGTH = 12;

function database() {
    return require('./database').db;
}

function create({ guildId, channelId, question, options, endsAt, createdBy }) {
    const result = database()
        .prepare(
            'INSERT INTO polls (guild_id, channel_id, question, options, ends_at, created_by) VALUES (?, ?, ?, ?, ?, ?)'
        )
        .run(guildId, channelId, question, JSON.stringify(options), endsAt || null, createdBy);
    return Number(result.lastInsertRowid);
}

function setMessage(id, messageId) {
    database().prepare('UPDATE polls SET message_id = ? WHERE id = ?').run(messageId, id);
}

function get(id) {
    const row = database().prepare('SELECT * FROM polls WHERE id = ?').get(id);
    if (!row) return null;
    return { ...row, options: JSON.parse(row.options), closed: !!row.closed };
}

function counts(poll) {
    const totals = poll.options.map(() => 0);
    const rows = database()
        .prepare('SELECT option_index, COUNT(*) AS n FROM poll_votes WHERE poll_id = ? GROUP BY option_index')
        .all(poll.id);
    for (const row of rows) {
        if (totals[row.option_index] !== undefined) totals[row.option_index] = row.n;
    }
    return totals;
}

// Picking the option you already voted for takes the vote back.
function vote(pollId, userId, index) {
    const db = database();
    const existing = db
        .prepare('SELECT option_index FROM poll_votes WHERE poll_id = ? AND user_id = ?')
        .get(pollId, userId);

    if (existing && existing.option_index === index) {
        db.prepare('DELETE FROM poll_votes WHERE poll_id = ? AND user_id = ?').run(pollId, userId);
        return 'removed';
    }

    db.prepare(
        'INSERT INTO poll_votes (poll_id, user_id, option_index) VALUES (?, ?, ?) ' +
        'ON CONFLICT(poll_id, user_id) DO UPDATE SET option_index = excluded.option_index'
    ).run(pollId, userId, index);
    return existing ? 'changed' : 'added';
}

function close(id) {
    database().prepare('UPDATE polls SET closed = 1 WHERE id = ?').run(id);
}

function bar(share) {
    const filled = Math.round(share * BAR_LENGTH);
    return '\u2588'.repeat(filled) + '\u2591'.repeat(BAR_LENGTH - filled);
}

function render(poll) {
    const totals = counts(poll);
    const sum = totals.reduce((a, b) => a + b, 0);

    const lines = poll.options.map((option, index) => {
        const share = sum ? totals[index] / sum : 0;
        const percent = Math.round(share * 100);
        return `**${index + 1}. ${option}**\n${bar(share)} ${percent}% (${totals[index]})`;
    });

    const footer = [`${sum} ${sum === 1 ? 'vote' : 'votes'}`];
    if (poll.closed) {
        footer.push('Closed');
    } else if (poll.ends_at) {
        footer.push(`Ends <t:${poll.ends_at}:R>`);
    }

    const embed = embeds.card({
        title: `${e('poll')} ${poll.question}`.slice(0, 256),
        description: `${lines.join('\n\n')}\n\n${footer.join('  |  ')}\nPoll #${poll.id}`
    });

    const row = new ActionRowBuilder().addComponents(
        poll.options.map((option, index) =>
            new ButtonBuilder()
                .setCustomId(`oscar_poll:${poll.id}:${index}`)
                .setLabel(`${index + 1}. ${option}`.slice(0, 80))
                .setStyle(ButtonStyle.Secondary)
                .setDisabled(poll.closed)
        )
    );

    return { embeds: [embed], components: [row], allowedMentions: { parse: [] } };
}

async function handleButton(interaction) {
    const [, rawId, rawIndex] = interaction.customId.split(':');
    const poll = get(Number(rawId));

    if (!poll || poll.closed) {
        return interaction.reply({
            content: 'This poll is closed.',
            flags: MessageFlags.Ephemeral
        });
    }

    const index = Number(rawIndex);
    if (!Number.isInteger(index) || index < 0 || index >= poll.options.length) {
        return interaction.reply({
            content: 'That option no longer exists.',
            flags: MessageFlags.Ephemeral
        });
    }

    vote(poll.id, interaction.user.id, index);
    return interaction.update(render(poll));
}

async function finish(client, poll) {
    close(poll.id);
    poll.closed = true;

    try {
        const channel = await client.channels.fetch(poll.channel_id);
        const message = await channel.messages.fetch(poll.message_id);
        await message.edit(render(poll));
    } catch {
        // the message or channel was deleted, nothing left to update
    }
}

async function sweep(client) {
    const now = Math.floor(Date.now() / 1000);
    const due = database()
        .prepare('SELECT id FROM polls WHERE closed = 0 AND ends_at IS NOT NULL AND ends_at <= ?')
        .all(now);

    for (const { id } of due) {
        const poll = get(id);
        if (poll) await finish(client, poll);
    }
}

let timer = null;

function start(client) {
    if (timer) return;
    sweep(client).catch(() => {});
    timer = setInterval(() => sweep(client).catch(() => {}), SWEEP_MS);
    timer.unref();
}

module.exports = { create, setMessage, get, counts, vote, close, render, handleButton, finish, start };
