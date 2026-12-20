'use strict';

const {
    SlashCommandBuilder,
    EmbedBuilder,
    MessageFlags
} = require('discord.js');

const db = require('../services/database');
const messageActivity = require('../services/messageActivity');
const embeds = require('../utils/embeds');

function fmt(value) {
    return Number(value || 0).toLocaleString();
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('message')
        .setDescription('View message activity statistics.')
        .addUserOption(option =>
            option
                .setName('user')
                .setDescription('The member to view (defaults to you).')
                .setRequired(false)
        ),

    async execute(interaction) {

        if (!interaction.guild) {
            return interaction.reply({
                content: 'This command can only be used in a server.',
                flags: MessageFlags.Ephemeral
            });
        }

        const target =
            interaction.options.getUser('user') ||
            interaction.user;

        const guildId = interaction.guild.id;

        // ROOT CAUSE OF DiscordAPIError[10062]: Unknown interaction
        //
        // This command used to stay unacknowledged all the way
        // until the single interaction.reply() at the bottom.
        // Everything before that reply - most importantly the
        // guild.members.fetch() network round-trip further down,
        // ran BEFORE Discord's ~3s ack window closed. Under any
        // API latency/lock contention, that push the first response
        // past the deadline and Discord rejected it as an unknown
        // interaction.
        //
        // Acknowledging immediately with deferReply() guarantees the
        // interaction is accepted within the window; the rest of the
        // command's work (including the member fetch) then safely
        // finishes on its own schedule and reports back via
        // editReply().

        await interaction.deferReply();

        const stats = messageActivity.getUserStats(guildId, target.id);

        const embed = new EmbedBuilder()
            .setColor(embeds.COLORS.primary)
            .setTitle(
                target.id === interaction.user.id
                    ? 'Your Message Statistics'
                    : 'Message Statistics'
            )
            .setThumbnail(target.displayAvatarURL({ size: 256 }))
            .addFields(
                {
                    name: 'User',
                    value: target.toString(),
                    inline: false
                },
                {
                    name: 'Today',
                    value: `\`${fmt(stats.today)}\``,
                    inline: true
                },
                {
                    name: 'This Week',
                    value: `\`${fmt(stats.week)}\``,
                    inline: true
                },
                {
                    name: 'This Month',
                    value: `\`${fmt(stats.month)}\``,
                    inline: true
                },
                {
                    name: 'All Time',
                    value: `\`${fmt(stats.allTime)}\``,
                    inline: true
                },
                {
                    name: 'Rank',
                    value: stats.rank ? `\`#${stats.rank}\`` : 'Unranked',
                    inline: true
                },
                {
                    name: 'Daily Streak',
                    value: stats.allTime
                        ? `\`${fmt(stats.currentStreak)} day${stats.currentStreak === 1 ? '' : 's'}\``
                        : '`0 days`',
                    inline: true
                }
            );

        // Daily goal progress is a staff-activity concept - only show
        // it when the target is one of this guild's configured staff
        // and staff activity tracking is enabled, so regular members
        // never see a meaningless "goal" field (see requirement to
        // only display statistics that are actually available).
        try {
            const guildConfig = db.guild(guildId);

            if (messageActivity.isStaffActivityEnabled(guildConfig)) {
                const staffRoleIds = messageActivity.getStaffRoleIds(guildConfig);
                const member =
                    interaction.guild.members.cache.get(target.id) ||
                    await interaction.guild.members.fetch(target.id).catch(() => null);

                const isStaff =
                    !!member &&
                    member.roles.cache.some(role => staffRoleIds.includes(role.id));

                if (isStaff) {
                    const goal = messageActivity.getDailyGoal(guildConfig);
                    const status = messageActivity.getGoalStatus(stats.today, goal);

                    embed.addFields({
                        name: 'Daily Goal',
                        value:
                            `\`${fmt(stats.today)} / ${fmt(goal)}\`\n` +
                            `${status.percent.toFixed(1)}% ${status.emoji} ${status.label}`,
                        inline: false
                    });
                }
            }
        } catch {
            // Daily goal is a bonus field - never let it break /message.
        }

        return interaction.editReply({ embeds: [embed] });
    }
};
