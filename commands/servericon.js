const {
    SlashCommandBuilder,
    MessageFlags
} = require('discord.js');

const embeds = require('../utils/embeds');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('servericon')
        .setDescription('Show the server icon.'),

    async execute(interaction) {
        const iconURL = interaction.guild.iconURL({
            size: 4096,
            extension: 'png'
        });

        if (!iconURL) {
            return interaction.reply({
                content: 'This server does not have an icon.',
                flags: MessageFlags.Ephemeral
            });
        }

        const embed = embeds.base()
            .setTitle(`${interaction.guild.name} Icon`)
            .setImage(iconURL);

        await interaction.reply({
            embeds: [embed]
        });
    }
};
