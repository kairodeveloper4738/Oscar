const {
    SlashCommandBuilder,
    PermissionFlagsBits,
    MessageFlags
} = require('discord.js');

const db = require('../services/database');
const {
    requireModeration
} = require('../utils/commandGuard');
const { ACTION_LABELS } = require('../services/moderation');
const embeds = require('../utils/embeds');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('case')
        .setDescription('Look up a single moderation case by its ID.')
        .setDefaultMemberPermissions(
            PermissionFlagsBits.ModerateMembers
        )
        .addIntegerOption(option =>
            option
                .setName('id')
                .setDescription('Case ID.')
                .setMinValue(1)
                .setRequired(true)
        ),

    async execute(interaction) {

        // OSCAR moderation check

        if (!(await requireModeration(interaction))) {
            return;
        }

        const caseId =
            interaction.options.getInteger('id');

        // Lookup

        let moderationCase;

        try {
            moderationCase = db.getCase(
                interaction.guild.id,
                caseId
            );
        } catch (error) {
            console.error(
                'Case lookup error:',
                error
            );

            return interaction.reply({
                content:
                    'Unable to look up that case.',
                flags: MessageFlags.Ephemeral
            });
        }

        if (!moderationCase) {
            return interaction.reply({
                content:
                    `Case #${caseId} does not exist in this server.`,
                flags: MessageFlags.Ephemeral
            });
        }

        // Format

        const timestamp =
            Number(moderationCase.created_at) ||
            Math.floor(Date.now() / 1000);

        const label =
            ACTION_LABELS[moderationCase.action] ||
            moderationCase.action;

        const embed = embeds.card({
            title: `Case #${moderationCase.id} • ${label}`,
            color: embeds.COLORS.info,
            fields: [
                {
                    name: 'Member',
                    value: `<@${moderationCase.user_id}>`,
                    inline: true
                },
                {
                    name: 'Moderator',
                    value: `<@${moderationCase.moderator_id}>`,
                    inline: true
                },
                {
                    name: 'Created',
                    value: `<t:${timestamp}:R>`,
                    inline: true
                },
                {
                    name: 'Reason',
                    value: moderationCase.reason || 'No reason provided.'
                }
            ]
        });

        if (moderationCase.duration) {
            embed.addFields({
                name: 'Duration',
                value: `${Math.round(moderationCase.duration / 60000)} minute(s)`,
                inline: true
            });
        }

        return interaction.reply({
            embeds: [embed],
            flags: MessageFlags.Ephemeral
        });
    }
};
