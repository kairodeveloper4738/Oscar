const {
    SlashCommandBuilder,
    PermissionFlagsBits,
    MessageFlags
} = require('discord.js');

const { requireModeration } = require('../utils/commandGuard');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('unlock')
        .setDescription('Unlock the current channel.')
        .setDefaultMemberPermissions(
            PermissionFlagsBits.ManageChannels
        ),

    async execute(interaction) {

        // OSCAR moderation check

        if (!(await requireModeration(interaction))) {
            return;
        }

        // Channel check

        if (!interaction.channel || !interaction.channel.permissionOverwrites) {
            return interaction.reply({
                content:
                    'This channel cannot be unlocked using this command.',
                flags: MessageFlags.Ephemeral
            });
        }

        // Unlock channel

        try {
            await interaction.channel.permissionOverwrites.edit(
                interaction.guild.roles.everyone,
                {
                    SendMessages: null
                }
            );

            return interaction.reply({
                content: 'Channel unlocked.'
            });

        } catch (error) {
            console.error(
                'Unlock command error:',
                error
            );

            return interaction.reply({
                content:
                    'Unable to unlock this channel. Make sure I have the Manage Channels permission.',
                flags: MessageFlags.Ephemeral
            });
        }
    }
};