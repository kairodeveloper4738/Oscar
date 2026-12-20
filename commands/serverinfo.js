const {
    SlashCommandBuilder,
    ChannelType,
    GuildVerificationLevel
} = require('discord.js');

const embeds = require('../utils/embeds');

const VERIFICATION_LABELS = {
    [GuildVerificationLevel.None]: 'None',
    [GuildVerificationLevel.Low]: 'Low',
    [GuildVerificationLevel.Medium]: 'Medium',
    [GuildVerificationLevel.High]: 'High',
    [GuildVerificationLevel.VeryHigh]: 'Highest'
};

function buildEmbed(guild) {
    const iconURL = guild.iconURL({
        dynamic: true,
        size: 256
    });
    const textChannels = guild.channels.cache.filter(
        channel => channel.type === ChannelType.GuildText
    ).size;

    const voiceChannels = guild.channels.cache.filter(
        channel => channel.type === ChannelType.GuildVoice
    ).size;

    const categories = guild.channels.cache.filter(
        channel => channel.type === ChannelType.GuildCategory
    ).size;

    return embeds.card({
        title: guild.name,
        thumbnail: iconURL,
        fields: [
            { name: 'Owner', value: `<@${guild.ownerId}>`, inline: true },
            { name: 'Server ID', value: `\`${guild.id}\``, inline: true },
            { name: 'Members', value: String(guild.memberCount), inline: true },
            {
                name: 'Channels',
                value: `${guild.channels.cache.size} total (${textChannels} text, ${voiceChannels} voice)`,
                inline: true
            },
            { name: 'Categories', value: String(categories), inline: true },
            { name: 'Roles', value: String(guild.roles.cache.size), inline: true },
            { name: 'Boosts', value: String(guild.premiumSubscriptionCount ?? 0), inline: true },
            { name: 'Boost Level', value: `Level ${guild.premiumTier}`, inline: true },
            {
                name: 'Verification',
                value: VERIFICATION_LABELS[guild.verificationLevel] ?? String(guild.verificationLevel),
                inline: true
            },
            {
                name: 'Created',
                value: `<t:${Math.floor(guild.createdTimestamp / 1000)}:F> (<t:${Math.floor(guild.createdTimestamp / 1000)}:R>)`,
                inline: false
            }
        ]
    });
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('serverinfo')
        .setDescription('View information about the server.'),

    async execute(interaction) {
        await interaction.reply({
            embeds: [buildEmbed(interaction.guild)]
        });
    },

    _internals: { buildEmbed }
};
