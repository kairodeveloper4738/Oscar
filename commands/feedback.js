'use strict';

const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');
const feedbackUI = require('../services/feedbackUI');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('feedback')
        .setDescription('Set up member feedback, or read what members have said.')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
        .addSubcommand(s => s.setName('setup').setDescription('Choose where feedback goes and what Oscar asks members.'))
        .addSubcommand(s => s
            .setName('summary')
            .setDescription('Average rating, top topics and why people left.')
            .addIntegerOption(o => o.setName('days').setDescription('How far back to look (default 30)').setMinValue(7).setMaxValue(90))),

    async execute(interaction) {
        return interaction.options.getSubcommand() === 'summary'
            ? feedbackUI.openSummary(interaction, interaction.options.getInteger('days') ?? 30)
            : feedbackUI.openSettings(interaction);
    }
};
