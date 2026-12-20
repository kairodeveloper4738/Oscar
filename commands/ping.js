const {
    SlashCommandBuilder
} = require('discord.js');

const embeds = require('../utils/embeds');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('ping')
        .setDescription('Check the online status and latency of Oscar Bot.'),

    async execute(interaction) {
        const sent = await interaction.reply({
            content: 'Checking Oscar status...',
            withResponse: true
        });

        const responseLatency =
            sent.resource?.message?.createdTimestamp
                ? sent.resource.message.createdTimestamp -
                  interaction.createdTimestamp
                : Date.now() - interaction.createdTimestamp;

        const wsPing = interaction.client.ws.ping;

        const embed = embeds.card({
            title: 'Oscar Status',
            description: 'Oscar Bot is currently online.',
            fields: [
                { name: 'WebSocket Ping', value: `${wsPing}ms`, inline: true },
                { name: 'Response Time', value: `${responseLatency}ms`, inline: true },
                { name: 'Status', value: 'Online', inline: true }
            ]
        });

        await interaction.editReply({
            content: '',
            embeds: [embed]
        });
    }
};
