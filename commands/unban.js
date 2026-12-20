const {
    SlashCommandBuilder,
    PermissionFlagsBits,
    MessageFlags
} = require('discord.js');

const { requireModeration } = require('../utils/commandGuard');
const { createCase } = require('../services/moderation');
const embeds = require('../utils/embeds');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('unban')
        .setDescription('Unban a user from the server.')
        .setDefaultMemberPermissions(
            PermissionFlagsBits.BanMembers
        )
        .addStringOption(option =>
            option
                .setName('user')
                .setDescription('User ID of the banned user')
                .setMinLength(17)
                .setMaxLength(20)
                .setRequired(true)
        )
        .addStringOption(option =>
            option
                .setName('reason')
                .setDescription('Reason for the unban')
                .setMaxLength(512)
                .setRequired(false)
        ),

    async execute(interaction) {

        // OSCAR moderation check

        if (!(await requireModeration(interaction))) {
            return;
        }

        const userId =
            interaction.options.getString('user').trim();

        const reason =
            interaction.options.getString('reason') ||
            'No reason provided.';

        // User ID validation

        if (!/^\d{17,20}$/.test(userId)) {
            return interaction.reply({
                content:
                    'Please provide a valid Discord user ID.',
                flags: MessageFlags.Ephemeral
            });
        }

        try {
            // Check ban

            const ban =
                await interaction.guild.bans
                    .fetch(userId)
                    .catch(() => null);

            if (!ban) {
                return interaction.reply({
                    content:
                        'That user is not currently banned.',
                    flags: MessageFlags.Ephemeral
                });
            }

            // Unban

            require('../services/tempBans').remove(interaction.guild.id, userId);

            await interaction.guild.members.unban(
                userId,
                `Unban by ${interaction.user.tag}: ${reason}`
            );

            let moderationCase = null;

            try {
                moderationCase = await createCase(
                    interaction.guild,
                    userId,
                    interaction.user.id,
                    'UNBAN',
                    reason
                );
            } catch (caseError) {
                console.error('Unban case logging error:', caseError);
            }

            const fields = [
                { name: 'User', value: `\`${userId}\``, inline: true },
                { name: 'Moderator', value: `${interaction.user}`, inline: true }
            ];

            if (moderationCase) {
                fields.push({ name: 'Case', value: `#${moderationCase.id}`, inline: true });
            }

            fields.push({ name: 'Reason', value: reason, inline: false });

            return interaction.reply({
                embeds: [embeds.card({
                    title: 'Member unbanned',
                    description: `User \`${userId}\` has been unbanned.`,
                    color: embeds.COLORS.success,
                    fields
                })]
            });

        } catch (error) {
            console.error(
                'Unban command error:',
                error
            );

            return interaction.reply({
                content:
                    'Unable to unban the user. Make sure I have the Ban Members permission.',
                flags: MessageFlags.Ephemeral
            });
        }
    }
};