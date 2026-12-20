'use strict';

const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');
const setupUI = require('../services/setupUI');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('setup')
        .setDescription('Set up Oscar in about a minute, or check that everything is working.')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
        .addSubcommand(s => s.setName('start').setDescription('Choose your kind of server and turn on what suits it.'))
        .addSubcommand(s => s.setName('checkup').setDescription('See what is on, what is missing and which permissions Oscar needs.')),

    async execute(interaction) {
        return interaction.options.getSubcommand() === 'checkup' ? setupUI.showCheckup(interaction) : setupUI.start(interaction);
    }
};
