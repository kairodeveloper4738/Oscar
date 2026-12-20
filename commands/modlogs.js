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
        .setName('modlogs')
        .setDescription('View recent moderation cases for a member.')
        .setDefaultMemberPermissions(
            PermissionFlagsBits.ModerateMembers
        )
        .addUserOption(option =>
            option
                .setName('user')
                .setDescription('Member whose moderation history you want to view.')
                .setRequired(true)
        ),

    async execute(interaction) {

        // OSCAR moderation check

        if (!(await requireModeration(interaction))) {
            return;
        }

        const user =
            interaction.options.getUser('user');

        // Lookup

        let rows;

        try {
            rows = db.cases(
                interaction.guild.id,
                user.id
            );
        } catch (error) {
            console.error(
                'Modlogs database error:',
                error
            );

            return interaction.reply({
                content:
                    'Unable to retrieve this member\'s moderation history.',
                flags: MessageFlags.Ephemeral
            });
        }

        // Format

        const description = rows.length
            ? rows
                .map(row => {
                    const timestamp =
                        Number(row.created_at) ||
                        Math.floor(Date.now() / 1000);

                    const label =
                        ACTION_LABELS[row.action] ||
                        row.action;

                    return (
                        `**#${row.id}** • ${label} • ` +
                        `<@${row.moderator_id}>\n` +
                        `> ${row.reason || 'No reason provided.'}\n` +
                        `> <t:${timestamp}:R>`
                    );
                })
                .join('\n\n')
            : 'This member has no moderation history.';

        const embed = embeds.card({
            title: `Moderation history - ${user.globalName || user.username}`,
            description: description.slice(0, 4000),
            color: embeds.COLORS.info,
            thumbnail: user.displayAvatarURL({ dynamic: true, size: 256 }),
            fields: [
                { name: 'Total cases', value: String(rows.length), inline: true }
            ]
        });

        return interaction.reply({
            embeds: [embed],
            flags: MessageFlags.Ephemeral
        });
    }
};
