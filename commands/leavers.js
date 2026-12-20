'use strict';

const {
    SlashCommandBuilder,
    PermissionFlagsBits,
    InteractionContextType,
    MessageFlags,
    escapeMarkdown
} = require('discord.js');

const departures = require('../services/departures');
const { span } = require('../services/welcome');
const embeds = require('../utils/embeds');
const { canManage } = require('../utils/permissions');

// /leavers: who left, and how.
//
// Everything here comes from the departures Oscar writes down when
// someone leaves (see services/departures.js), so it only covers
// people who left after this feature went live.

const PAGE_SIZE = 10;
const DAY = 24 * 60 * 60 * 1000;

const unix = ms => Math.floor(ms / 1000);
const ago = ms => `<t:${unix(ms)}:R>`;

function entryLine(entry) {
    const name = entry.username ? escapeMarkdown(entry.username) : 'Unknown';
    const stayed = entry.joined_at && entry.joined_at < entry.left_at
        ? ` · stayed ${span(entry.left_at - entry.joined_at)}`
        : '';
    const by = entry.moderator_id && entry.kind !== 'left' ? ` · by <@${entry.moderator_id}>` : '';

    return `**${name}** \`${entry.user_id}\` · ${departures.labelFor(entry)} ${ago(entry.left_at)}${stayed}${by}`;
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('leavers')
        .setDescription('See who left the server, and whether they left, were kicked or were banned.')
        .setContexts(InteractionContextType.Guild)
        .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
        .addSubcommand(sub => sub
            .setName('recent')
            .setDescription('The latest people to leave.')
            .addStringOption(option => option
                .setName('type')
                .setDescription('Only show one kind of departure.')
                .addChoices(
                    { name: 'Left on their own', value: 'left' },
                    { name: 'Kicked', value: 'kick' },
                    { name: 'Banned', value: 'ban' }
                ))
            .addIntegerOption(option => option
                .setName('page')
                .setDescription('Page number (10 per page).')
                .setMinValue(1)
                .setMaxValue(500)))
        .addSubcommand(sub => sub
            .setName('user')
            .setDescription('Every time one person has left.')
            .addUserOption(option => option
                .setName('user')
                .setDescription('The person to look up.')
                .setRequired(true)))
        .addSubcommand(sub => sub
            .setName('stats')
            .setDescription('Departures over the last few days.')
            .addIntegerOption(option => option
                .setName('days')
                .setDescription('How many days back (default 30).')
                .setMinValue(1)
                .setMaxValue(365))),

    meta: {
        category: 'Moderation',
        staffOnly: true,
        usage: '/leavers recent [type] [page]',
        examples: ['/leavers recent', '/leavers recent type:Banned', '/leavers user user:@someone', '/leavers stats days:7'],
        relatedCommands: ['goodbye', 'invites']
    },

    async execute(interaction) {
        if (!interaction.guild) {
            return interaction.reply({ content: 'This command can only be used in a server.', flags: MessageFlags.Ephemeral });
        }

        if (!canManage(interaction.member, PermissionFlagsBits.ModerateMembers)) {
            return interaction.reply({
                content: 'You need the Moderate Members permission to use `/leavers`.',
                flags: MessageFlags.Ephemeral
            });
        }

        const guildId = interaction.guild.id;
        const sub = interaction.options.getSubcommand();
        const quiet = { parse: [] };

        if (sub === 'recent') {
            const kind = interaction.options.getString('type') || undefined;
            const page = interaction.options.getInteger('page') || 1;
            const total = departures.count(guildId, kind);
            const rows = departures.recent(guildId, { kind, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE });
            const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

            return interaction.reply({
                embeds: [embeds.card({
                    title: 'Recent departures',
                    description: rows.length
                        ? rows.map(entryLine).join('\n')
                        : 'Nobody has left since Oscar started keeping track.',
                    color: embeds.COLORS.neutral,
                    fields: [{
                        name: 'Showing',
                        value: `Page ${Math.min(page, pages)} of ${pages} · ${total} in total`
                    }]
                })],
                flags: MessageFlags.Ephemeral,
                allowedMentions: quiet
            });
        }

        if (sub === 'user') {
            const user = interaction.options.getUser('user');
            const rows = departures.previousDepartures(guildId, user.id, 15);
            const inServer = interaction.guild.members.cache.has(user.id);

            return interaction.reply({
                embeds: [embeds.card({
                    title: 'Departures',
                    description: [
                        `${user} · \`${user.id}\``,
                        inServer ? 'Currently in the server.' : 'Not currently in the server.',
                        '',
                        rows.length ? rows.map(entryLine).join('\n') : 'Oscar has no departure recorded for this person.'
                    ].join('\n'),
                    color: embeds.COLORS.neutral
                })],
                flags: MessageFlags.Ephemeral,
                allowedMentions: quiet
            });
        }

        // stats
        const days = interaction.options.getInteger('days') || 30;
        const stats = departures.stats(guildId, Date.now() - days * DAY);

        const fields = [
            { name: 'Total', value: String(stats.total), inline: true },
            { name: 'Left on their own', value: String(stats.left), inline: true },
            { name: 'Kicked', value: String(stats.kick), inline: true },
            { name: 'Banned', value: String(stats.ban), inline: true }
        ];

        if (stats.unknown) {
            fields.push({ name: 'Could not tell', value: String(stats.unknown), inline: true });
        }

        if (stats.avgStayMs) {
            fields.push({ name: 'Average time in server', value: span(stats.avgStayMs), inline: true });
        }

        if (stats.topInviters.length) {
            fields.push({
                name: 'Invites that lost the most members',
                value: stats.topInviters.map(entry => `<@${entry.inviter_id}> · ${entry.n}`).join('\n')
            });
        }

        return interaction.reply({
            embeds: [embeds.card({
                title: `Departures in the last ${days} day${days === 1 ? '' : 's'}`,
                color: embeds.COLORS.neutral,
                fields
            })],
            flags: MessageFlags.Ephemeral,
            allowedMentions: quiet
        });
    }
};
