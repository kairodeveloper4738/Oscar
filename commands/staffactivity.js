'use strict';

const {
    SlashCommandBuilder,
    EmbedBuilder,
    MessageFlags
} = require('discord.js');

const db = require('../services/database');
const messageActivity = require('../services/messageActivity');
const { canUseStaff } = require('../utils/permissions');
const embeds = require('../utils/embeds');

function fmt(value) {
    return Number(value || 0).toLocaleString();
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('staffactivity')
        .setDescription("View today's staff message activity.")
        .addUserOption(option =>
            option
                .setName('user')
                .setDescription('View a single staff member instead of the full list.')
                .setRequired(false)
        ),

    async execute(interaction) {

        if (!interaction.guild) {
            return interaction.reply({
                content: 'This command can only be used in a server.',
                flags: MessageFlags.Ephemeral
            });
        }

        // Staff activity is private - reuse the same permission check
        // as the rest of Oscar's moderation/staff commands rather
        // than inventing a new permission scheme.
        if (!canUseStaff(interaction.member)) {
            return interaction.reply({
                content: 'You do not have permission to view staff activity.',
                flags: MessageFlags.Ephemeral
            });
        }

        const guildConfig = db.guild(interaction.guild.id);

        if (!messageActivity.isStaffActivityEnabled(guildConfig)) {
            return interaction.reply({
                content:
                    'Staff activity tracking is not enabled for this server. ' +
                    'An admin can turn it on from the Oscar dashboard.',
                flags: MessageFlags.Ephemeral
            });
        }

        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        const report = messageActivity.getStaffActivityReport(interaction.guild, guildConfig);

        const filterUser = interaction.options.getUser('user');
        const members = filterUser
            ? report.members.filter(m => m.userId === filterUser.id)
            : report.members;

        if (!report.total) {
            return interaction.editReply({
                content: 'No staff roles are configured for activity tracking yet.'
            });
        }

        if (filterUser && !members.length) {
            return interaction.editReply({
                content: `${filterUser} is not part of the configured staff roles.`
            });
        }

        const lines = members.map(m => {
            const dot = m.completed ? '🟢' : '🔴';

            return (
                `${dot} <@${m.userId}>\n` +
                `${fmt(m.count)} / ${fmt(m.goal)} - ${m.percent.toFixed(1)}% ${m.emoji}` +
                (m.completed ? ' Goal Completed' : ` ${m.label}`)
            );
        });

        const embed = new EmbedBuilder()
            .setColor(embeds.COLORS.primary)
            .setTitle('Staff Activity')
            .setDescription(
                `${report.day}\nDaily Goal: ${fmt(report.goal)} messages\n\n` +
                lines.join('\n\n')
            );

        return interaction.editReply({ embeds: [embed] });
    }
};
