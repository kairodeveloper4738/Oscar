const {
    SlashCommandBuilder,
    PermissionFlagsBits,
    MessageFlags
} = require('discord.js');

const db = require('../services/database');
const {
    requireModeration
} = require('../utils/commandGuard');
const embeds = require('../utils/embeds');

// Discord embeds cap at 4096 description characters / 6000 total. A
// member with a very long warning history would blow past that, so
// rather than building a full paginator (new stateful components,
// new interactionCreate wiring, new failure surface) this shows the
// most recent warnings and tells the moderator how many were left
// out - /history is the tool for the full record anyway.
const MAX_SHOWN = 10;

module.exports = {
    data: new SlashCommandBuilder()
        .setName('warnings')
        .setDescription('View active warnings for a member.')
        .setDefaultMemberPermissions(
            PermissionFlagsBits.ModerateMembers
        )
        .addUserOption(option =>
            option
                .setName('user')
                .setDescription('Member whose warnings you want to view.')
                .setRequired(true)
        ),

    async execute(interaction) {

        // OSCAR moderation check

        if (!(await requireModeration(interaction))) {
            return;
        }

        const user =
            interaction.options.getUser('user');

        // Get warnings

        let rows;

        try {
            rows = db.warnings(
                interaction.guild.id,
                user.id
            );
        } catch (error) {
            console.error(
                'Warnings database error:',
                error
            );

            return interaction.reply({
                content:
                    'Unable to retrieve this member\'s warnings.',
                flags: MessageFlags.Ephemeral
            });
        }

        // Format warnings

        const shown = rows.slice(0, MAX_SHOWN);

        const description = shown.length
            ? shown
                .map(row => {
                    const timestamp =
                        Number(row.created_at) ||
                        Math.floor(Date.now() / 1000);

                    return (
                        `**Warning #${row.id}**\n` +
                        `Reason: ${row.reason || 'No reason provided'}\n` +
                        `Moderator: <@${row.moderator_id}>\n` +
                        `Issued: <t:${timestamp}:R>`
                    );
                })
                .join('\n\n')
            : 'This member has no active warnings.';

        // Embed

        const embed = embeds.card({
            title: `Warnings - ${user.globalName || user.username}`,
            description: description.slice(0, 4000),
            color: rows.length ? embeds.COLORS.warning : embeds.COLORS.success,
            fields: [
                { name: 'Active warnings', value: String(rows.length), inline: true }
            ]
        });

        if (rows.length > shown.length) {
            embed.addFields({
                name: 'Note',
                value: `Showing the ${MAX_SHOWN} most recent of ${rows.length} warnings. Use \`/modlogs\` for the full moderation record.`
            });
        }

        return interaction.reply({
            embeds: [embed],
            flags: MessageFlags.Ephemeral
        });
    }
};
