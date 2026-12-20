const {
    SlashCommandBuilder
} = require('discord.js');

const { formatDuration } = require('../utils/time');
const embeds = require('../utils/embeds');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('uptime')
        .setDescription('Show Oscar uptime and status.'),

    async execute(interaction) {
        const uptime = interaction.client.uptime || 0;
        const guilds = interaction.client.guilds.cache.size;
        const ping = interaction.client.ws.ping;

        const embed = embeds.card({
            title: 'Oscar Status',
            fields: [
                { name: 'Uptime', value: formatDuration(uptime), inline: true },
                { name: 'Guilds', value: guilds.toLocaleString(), inline: true },
                { name: 'WebSocket Ping', value: `${ping}ms`, inline: true }
            ]
        });

        await interaction.reply({
            embeds: [embed]
        });
    }
};
