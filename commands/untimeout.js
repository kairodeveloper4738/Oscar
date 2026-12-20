const {
    SlashCommandBuilder,
    PermissionFlagsBits,
    MessageFlags
} = require('discord.js');

const { requireModeration } = require('../utils/commandGuard');
const { createCase } = require('../services/moderation');
const { assertCanModerateMember, denyMessage } = require('../utils/permissions');
const embeds = require('../utils/embeds');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('untimeout')
        .setDescription('Remove a timeout from a member.')
        .setDefaultMemberPermissions(
            PermissionFlagsBits.ModerateMembers
        )
        .addUserOption(option =>
            option
                .setName('user')
                .setDescription('Member to untimeout')
                .setRequired(true)
        )
        .addStringOption(option =>
            option
                .setName('reason')
                .setDescription('Reason for removing the timeout.')
                .setMaxLength(512)
                .setRequired(false)
        ),

    async execute(interaction) {

        // OSCAR moderation check

        if (!(await requireModeration(interaction))) {
            return;
        }

        const member =
            interaction.options.getMember('user');

        const reason =
            interaction.options.getString('reason') ||
            'No reason provided.';

        // Member check

        if (!member) {
            return interaction.reply({
                content:
                    'That member could not be found in this server.',
                flags: MessageFlags.Ephemeral
            });
        }

        // Self check

        if (member.id === interaction.user.id) {
            return interaction.reply({
                content:
                    'You cannot remove your own timeout using this command.',
                flags: MessageFlags.Ephemeral
            });
        }

        // Timeout check

        if (!member.communicationDisabledUntilTimestamp) {
            return interaction.reply({
                content:
                    `${member.user.tag} is not currently timed out.`,
                flags: MessageFlags.Ephemeral
            });
        }

        // Centralized hierarchy check
        //
        // requireModeration() above only checked the actor's "may
        // use this command" tier. This additionally enforces
        // Oscar's custom staff hierarchy for THIS target and the
        // bot's real Discord-hierarchy ability to act on it.
        // Administrator does not bypass this.

        const check = await assertCanModerateMember(interaction.member, member);

        if (!check.ok) {
            return interaction.reply({
                content: denyMessage(check),
                flags: MessageFlags.Ephemeral
            });
        }

        if (!member.moderatable) {
            return interaction.reply({
                content:
                    "I can't remove this member's timeout because their role is equal to or higher than mine.",
                flags: MessageFlags.Ephemeral
            });
        }

        // Remove timeout

        try {
            await member.timeout(
                null,
                `Timeout removed by ${interaction.user.tag}: ${reason}`
            );

            let moderationCase = null;

            try {
                moderationCase = await createCase(
                    interaction.guild,
                    member.id,
                    interaction.user.id,
                    'UNTIMEOUT',
                    reason
                );
            } catch (caseError) {
                console.error('Untimeout case logging error:', caseError);
            }

            const fields = [
                { name: 'Member', value: `${member}\n\`${member.user.tag}\``, inline: true },
                { name: 'Moderator', value: `${interaction.user}`, inline: true }
            ];

            if (moderationCase) {
                fields.push({ name: 'Case', value: `#${moderationCase.id}`, inline: true });
            }

            fields.push({ name: 'Reason', value: reason, inline: false });

            return interaction.reply({
                embeds: [embeds.card({
                    title: 'Timeout removed',
                    description: `**${member.user.tag}** is no longer timed out.`,
                    color: embeds.COLORS.success,
                    fields
                })]
            });

        } catch (error) {
            console.error(
                'Untimeout command error:',
                error
            );

            return interaction.reply({
                content:
                    'Unable to remove the timeout. Make sure I have the Moderate Members permission.',
                flags: MessageFlags.Ephemeral
            });
        }
    }
};