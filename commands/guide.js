'use strict';

const { SlashCommandBuilder } = require('discord.js');
const guideUI = require('../services/guideUI');
const { FEATURES } = require('../services/features');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('guide')
        .setDescription('Read how a feature works, in a few lines.')
        .addStringOption(o => o
            .setName('feature')
            .setDescription('Leave empty to see everything')
            .addChoices(...FEATURES.map(f => ({ name: f.name, value: f.id })))),

    async execute(interaction) {
        return guideUI.open(interaction, interaction.options.getString('feature'));
    }
};
