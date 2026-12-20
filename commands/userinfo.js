const {
    SlashCommandBuilder
} = require('discord.js');

const messageActivity = require('../services/messageActivity');
const log = require('../utils/logger');
const embeds = require('../utils/embeds');

function fmt(value) {
    return Number(value || 0).toLocaleString();
}

// Shared with the text version of this command (!userinfo).
function buildEmbed({ guild, user, member }) {
    const avatarURL = user.displayAvatarURL({
        dynamic: true,
        size: 512
    });

    const fields = [
        { name: 'Display Name', value: user.displayName || user.username, inline: true },
        { name: 'User ID', value: `\`${user.id}\``, inline: true },
        { name: 'Bot', value: user.bot ? 'Yes' : 'No', inline: true },
        {
            name: 'Account Created',
            value: `<t:${Math.floor(user.createdTimestamp / 1000)}:F> (<t:${Math.floor(user.createdTimestamp / 1000)}:R>)`,
            inline: false
        }
    ];

    if (member) {
        const roleCount =
            member.roles.cache.filter(
                role => role.id !== guild.id
            ).size;

        const highestRole =
            member.roles.highest.id === guild.id
                ? 'None'
                : member.roles.highest.toString();

        fields.push(
            {
                name: 'Joined Server',
                value: member.joinedTimestamp
                    ? `<t:${Math.floor(member.joinedTimestamp / 1000)}:F> (<t:${Math.floor(member.joinedTimestamp / 1000)}:R>)`
                    : 'Unknown',
                inline: false
            },
            { name: 'Roles', value: String(roleCount), inline: true },
            { name: 'Highest Role', value: highestRole, inline: true },
            {
                name: 'Timed Out',
                value: member.communicationDisabledUntilTimestamp
                    ? `<t:${Math.floor(member.communicationDisabledUntilTimestamp / 1000)}:R>`
                    : 'No',
                inline: true
            }
        );
    } else {
        fields.push({
            name: 'Server Status',
            value: 'This user is not a member of this server.',
            inline: false
        });
    }

    // Message activity is additive - a failure here (e.g. the
    // service throwing on an unexpected guild state) must never
    // break the rest of /userinfo, which existed before this.
    try {
        const stats = messageActivity.getUserStats(guild.id, user.id);

        fields.push({
            name: 'Activity',
            value:
                `Today: \`${fmt(stats.today)}\`\n` +
                `This week: \`${fmt(stats.week)}\`\n` +
                `This month: \`${fmt(stats.month)}\`\n` +
                `All time: \`${fmt(stats.allTime)}\`\n` +
                `Message rank: ${stats.rank ? `\`#${stats.rank}\`` : 'Unranked'}`,
            inline: false
        });
    } catch (error) {
        log.error('Failed to attach message activity to /userinfo', error);
    }

    return embeds.card({
        title: user.username,
        thumbnail: avatarURL,
        fields
    });
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('userinfo')
        .setDescription('View information about a member.')
        .addUserOption(option =>
            option
                .setName('user')
                .setDescription('The user you want to inspect.')
                .setRequired(false)
        ),

    async execute(interaction) {
        const user =
            interaction.options.getUser('user') ||
            interaction.user;

        // Prefer the member cache (no network round trip). Unlike the
        // moderation commands, /userinfo only ever sends one reply and
        // it's always public - there's no ephemeral/public branch to
        // preserve - so on a genuine cache miss it's safe to just defer
        // plainly (not ephemerally) and editReply() at the end, the
        // same fix applied to /message for the identical failure mode
        // (DiscordAPIError[10062] from an unacknowledged network await).
        let member = interaction.guild.members.cache.get(user.id);
        let deferred = false;

        if (!member) {
            await interaction.deferReply();
            deferred = true;
            member = await interaction.guild.members.fetch(user.id).catch(() => null);
        }

        const embed = buildEmbed({ guild: interaction.guild, user, member });

        return deferred
            ? interaction.editReply({ embeds: [embed] })
            : interaction.reply({ embeds: [embed] });
    },

    _internals: { buildEmbed }
};
