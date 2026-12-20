const {
    SlashCommandBuilder,
    PermissionFlagsBits,
    MessageFlags
} = require('discord.js');

const db = require('../services/database');
const { requireModeration } = require('../utils/commandGuard');
const { canManageMember, denyMessage } = require('../utils/permissions');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('clearwarns')
        .setDescription('Clear all active warnings for a member.')
        .setDefaultMemberPermissions(
            PermissionFlagsBits.ModerateMembers
        )
        .addUserOption(option =>
            option
                .setName('user')
                .setDescription('Member whose warnings should be cleared')
                .setRequired(true)
        ),

    async execute(interaction) {
        // Oscar moderation permission check
        if (!(await requireModeration(interaction))) {
            return;
        }

        const member = interaction.options.getMember('user');

        // Centralized role hierarchy
        //
        // Clearing another staff member's warnings is still a
        // moderation action against them - it must respect the same
        // custom hierarchy as /warn (no Discord moderation API call
        // here, so no bot-hierarchy dimension). If the target has
        // already left the server we still allow it (their history
        // isn't tied to current membership) since there's no
        // hierarchy relationship left to violate.

        if (member) {
            const hierarchyCheck = canManageMember(interaction.member, member);

            if (!hierarchyCheck.ok) {
                return interaction.reply({
                    content: denyMessage(hierarchyCheck),
                    flags: MessageFlags.Ephemeral
                });
            }
        }

        const user = interaction.options.getUser('user');

        const result = db.clearWarnings(
            interaction.guild.id,
            user.id
        );

        const cleared = result.changes ?? 0;

        await interaction.reply({
            content: cleared > 0
                ? `Cleared ${cleared} active warning${cleared === 1 ? '' : 's'} for <@${user.id}>.`
                : `<@${user.id}> has no active warnings to clear.`,
            flags: MessageFlags.Ephemeral
        });
    }
};
