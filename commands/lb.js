'use strict';

const {
    SlashCommandBuilder,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    MessageFlags
} = require('discord.js');

const messageActivity = require('../services/messageActivity');
const embeds = require('../utils/embeds');

function fmt(value) {
    return Number(value || 0).toLocaleString();
}

function buildLines(rows, page, pageSize) {
    return rows.map((row, index) => {
        const position = (page - 1) * pageSize + index + 1;
        const marker = `**#${position}**`;

        return `${marker} <@${row.user_id}> - **${fmt(row.count)}** messages`;
    });
}

async function buildEmbed(kind, interaction, page) {
    const guildId = interaction.guild.id;

    const result =
        kind === 'daily'
            ? messageActivity.getDailyLeaderboardPage(guildId, messageActivity.dateKey(), page)
            : messageActivity.getAllTimeLeaderboardPage(guildId, page);

    const rank =
        kind === 'daily'
            ? messageActivity.getDailyRank(guildId, interaction.user.id, result.day)
            : messageActivity.getAllTimeRank(guildId, interaction.user.id);

    const stats = messageActivity.getUserStats(guildId, interaction.user.id);
    const requesterCount = kind === 'daily' ? stats.today : stats.allTime;

    const title =
        kind === 'daily'
            ? 'Daily Message Leaderboard'
            : 'Message Leaderboard';

    const description = result.rows.length
        ? buildLines(result.rows, result.page, messageActivity.PAGE_SIZE).join('\n')
        : 'No message activity has been recorded yet.';

    const embed = embeds.card({
        title,
        description,
        fields: [
            {
                name: 'Your Rank',
                value: rank ? `#${rank}` : 'Unranked',
                inline: true
            },
            {
                name: kind === 'daily' ? 'Your Messages Today' : 'Your Messages',
                value: fmt(requesterCount),
                inline: true
            }
        ]
    })

    return { embed, page: result.page, totalPages: result.totalPages };
}

function buildRow(page, totalPages, disabled = false) {
    const previous = new ButtonBuilder()
        .setCustomId('prev')
        .setLabel('Previous')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(disabled || page <= 1);

    const next = new ButtonBuilder()
        .setCustomId('next')
        .setLabel('Next')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(disabled || page >= totalPages);

    return new ActionRowBuilder().addComponents(previous, next);
}

async function runLeaderboard(interaction, kind) {
    let page = 1;

    const first = await buildEmbed(kind, interaction, page);

    // No pagination controls needed for a single page.
    const components =
        first.totalPages > 1 ? [buildRow(first.page, first.totalPages)] : [];

    // NOTE: `fetchReply: true` is a deprecated reply option in
    // discord.js v14.27 (see InteractionResponses.js - it emits a
    // process warning on first use). The supported replacement is to
    // reply normally and then fetch the sent message separately.
    await interaction.reply({
        embeds: [first.embed],
        components
    });

    const message = await interaction.fetchReply();

    if (first.totalPages <= 1) {
        return;
    }

    // Self-contained collector scoped to this one message - pagination
    // state lives entirely here rather than in the shared
    // events/interactionCreate.js button router, keeping this feature
    // isolated from the bot's other component-driven systems (tickets,
    // voice hubs).
    const collector = message.createMessageComponentCollector({
        filter: i => i.user.id === interaction.user.id,
        time: 120_000
    });

    collector.on('collect', async buttonInteraction => {
        page += buttonInteraction.customId === 'next' ? 1 : -1;

        const built = await buildEmbed(kind, interaction, page);
        page = built.page;

        await buttonInteraction.update({
            embeds: [built.embed],
            components: [buildRow(built.page, built.totalPages)]
        });
    });

    collector.on('end', async () => {
        try {
            await interaction.editReply({
                components: [buildRow(page, first.totalPages, true)]
            });
        } catch {
            // Message may have been deleted - nothing to clean up.
        }
    });
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('lb')
        .setDescription('View server leaderboards.')
        .addSubcommand(sub =>
            sub
                .setName('message')
                .setDescription('View the all-time message leaderboard.')
        )
        .addSubcommand(sub =>
            sub
                .setName('dailymessage')
                .setDescription("View today's message leaderboard.")
        ),

    async execute(interaction) {

        if (!interaction.guild) {
            return interaction.reply({
                content: 'This command can only be used in a server.',
                flags: MessageFlags.Ephemeral
            });
        }

        const sub = interaction.options.getSubcommand();

        if (sub === 'message') {
            return runLeaderboard(interaction, 'all-time');
        }

        if (sub === 'dailymessage') {
            return runLeaderboard(interaction, 'daily');
        }
    }
};
