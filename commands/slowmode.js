const {
    SlashCommandBuilder,
    PermissionFlagsBits,
    MessageFlags
} = require('discord.js');

const { canManage } = require('../utils/permissions');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('slowmode')
        .setDescription('Set the slowmode for the current channel.')
        .setDefaultMemberPermissions(
            PermissionFlagsBits.ManageChannels
        )
        .addIntegerOption(option =>
            option
                .setName('seconds')
                .setDescription('Slowmode duration in seconds.')
                .setRequired(true)
                .setMinValue(0)
                .setMaxValue(21600)
        ),

    async execute(interaction) {
        // Permission check
        //
        // Uses the same canManage() staff-tier check as the rest of
        // the codebase (Oscar staff role OR the raw Discord
        // permission OR owner/Administrator) instead of a raw
        // permission check that only covers Discord's own bit and
        // ignores Oscar's staff role configuration.

        if (!canManage(interaction.member, PermissionFlagsBits.ManageChannels)) {
            return interaction.reply({
                content:
                    'You need the Manage Channels permission to use this command.',
                flags: MessageFlags.Ephemeral
            });
        }

        // Channel check

        if (!interaction.channel.isTextBased()) {
            return interaction.reply({
                content:
                    'This command can only be used in a text-based channel.',
                flags: MessageFlags.Ephemeral
            });
        }

        const seconds =
            interaction.options.getInteger('seconds');

        // Change slowmode

        try {
            await interaction.channel.setRateLimitPerUser(seconds);

            if (seconds === 0) {
                return interaction.reply({
                    content: 'Slowmode disabled.'
                });
            }

            return interaction.reply({
                content:
                    `Slowmode enabled: ${seconds} second${seconds === 1 ? '' : 's'}.`
            });

        } catch (error) {
            console.error(
                'Slowmode command error:',
                error
            );

            return interaction.reply({
                content:
                    'Unable to change slowmode. Make sure I have the Manage Channels permission in this channel.',
                flags: MessageFlags.Ephemeral
            });
        }
    }
};