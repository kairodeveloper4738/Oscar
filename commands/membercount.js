const {
    SlashCommandBuilder,
    MessageFlags
} = require('discord.js');

const embeds = require('../utils/embeds');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('membercount')
        .setDescription('Show the server member count.'),

    async execute(interaction) {
        const guild = interaction.guild;

        try {
            await guild.members.fetch();

            const humans = guild.members.cache.filter(
                member => !member.user.bot
            ).size;

            const bots = guild.members.cache.filter(
                member => member.user.bot
            ).size;

            const embed = embeds.card({
                title: `${guild.name} Members`,
                fields: [
                    { name: 'Total Members', value: guild.memberCount.toLocaleString(), inline: true },
                    { name: 'Humans', value: humans.toLocaleString(), inline: true },
                    { name: 'Bots', value: bots.toLocaleString(), inline: true }
                ]
            });

            await interaction.reply({
                embeds: [embed]
            });

        } catch (error) {
            console.error('Membercount error:', error);

            if (!interaction.replied) {
                await interaction.reply({
                    content: 'Unable to retrieve the server member count.',
                    flags: MessageFlags.Ephemeral
                });
            }
        }
    }
};
