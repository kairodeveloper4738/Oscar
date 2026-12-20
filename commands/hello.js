'use strict';

const {
    SlashCommandBuilder,
    PermissionFlagsBits,
    MessageFlags
} = require('discord.js');

const voiceSetupUI = require('../services/voiceSetupUI');

module.exports = {
    meta: {
        category: 'Server Management',
        usage: '/hello',
        examples: ['/hello'],
        relatedCommands: ['voice-setup', 'tempchannel']
    },

    data: new SlashCommandBuilder()
        .setName('hello')
        .setDescription('Set up Dynamic Voice and Temporary Channels.')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),

    async execute(interaction) {
        const payload = voiceSetupUI.getStartedPayload();

        return interaction.reply({
            ...payload,
            flags: MessageFlags.Ephemeral
        });
    }
};
