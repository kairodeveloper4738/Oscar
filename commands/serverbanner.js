const {
    SlashCommandBuilder
} = require('discord.js');

const embeds = require('../utils/embeds');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('serverbanner')
        .setDescription('Show the server banner.'),

    async execute(interaction) {
        const guild = await interaction.guild.fetch();

        const bannerURL = guild.bannerURL({
            size: 4096,
            extension: 'png'
        });

        if (!bannerURL) {
            return interaction.reply({
                content: 'This server does not have a banner.'
            });
        }

        const embed = embeds.base()
            .setTitle(`${guild.name} Banner`)
            .setImage(bannerURL);

        return interaction.reply({
            embeds: [embed]
        });
    }
};
