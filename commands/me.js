'use strict';

const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const meUI = require('../services/meUI');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('me')
        .setDescription('Your own space: quiet hours, time capsules, notifications and your data.'),

    async execute(interaction) {
        if (!interaction.inGuild()) {
            return interaction.reply({ content: 'This only works in a server.', flags: MessageFlags.Ephemeral });
        }

        return interaction.reply({ ...meUI.home(interaction.guild, interaction.user), flags: MessageFlags.Ephemeral });
    }
};
