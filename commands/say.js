const {
    SlashCommandBuilder,
    PermissionFlagsBits,
    MessageFlags
} = require('discord.js');

const { canManage } = require('../utils/permissions');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('say')
        .setDescription('Make Oscar send a message.')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
        .addStringOption(option =>
            option
                .setName('message')
                .setDescription('Message to send')
                .setMaxLength(1900)
                .setRequired(true)
        ),

    async execute(interaction) {
        // Permission check
        if (!canManage(interaction.member, PermissionFlagsBits.ManageMessages)) {
            return interaction.reply({
                content: 'You need the Manage Messages permission to use this command.',
                flags: MessageFlags.Ephemeral
            });
        }

        const message = interaction.options.getString('message');

        try {
            await interaction.channel.send({
                content: message
            });

            await interaction.reply({
                content: 'Message sent.',
                flags: MessageFlags.Ephemeral
            });
        } catch (error) {
            console.error('Say command error:', error);

            if (!interaction.replied) {
                await interaction.reply({
                    content: 'I could not send the message in this channel.',
                    flags: MessageFlags.Ephemeral
                });
            }
        }
    }
};