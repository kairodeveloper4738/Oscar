const {
    SlashCommandBuilder,
    PermissionFlagsBits,
    MessageFlags
} = require('discord.js');

const { requireModeration } = require('../utils/commandGuard');
const { createCase } = require('../services/moderation');
const { assertCanModerateMember, denyMessage } = require('../utils/permissions');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('unmute')
        .setDescription('Remove a server mute from a member.')
        .setDefaultMemberPermissions(
            PermissionFlagsBits.MuteMembers
        )
        .addUserOption(option =>
            option
                .setName('user')
                .setDescription('Member to unmute')
                .setRequired(true)
        ),

    async execute(interaction) {

        // OSCAR moderation check

        if (!(await requireModeration(interaction))) {
            return;
        }

        const member =
            interaction.options.getMember('user');

        if (!member) {
            return interaction.reply({
                content: 'Member not found in this server.',
                flags: MessageFlags.Ephemeral
            });
        }

        // Voice check

        if (!member.voice.channel) {
            return interaction.reply({
                content:
                    'That member is not currently in a voice channel.',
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

        const hierarchyCheck = await assertCanModerateMember(interaction.member, member);

        if (!hierarchyCheck.ok) {
            return interaction.reply({
                content: denyMessage(hierarchyCheck),
                flags: MessageFlags.Ephemeral
            });
        }

        // Mute check

        if (!member.voice.serverMute) {
            return interaction.reply({
                content:
                    `${member.user.tag} is not server-muted.`,
                flags: MessageFlags.Ephemeral
            });
        }

        // Bot permission / hierarchy check

        if (
            !interaction.guild.members.me.permissions.has(
                PermissionFlagsBits.MuteMembers
            )
        ) {
            return interaction.reply({
                content:
                    'I need the Mute Members permission to unmute members.',
                flags: MessageFlags.Ephemeral
            });
        }

        // Unmute

        try {
            await member.voice.setMute(
                false,
                `Unmuted by ${interaction.user.tag}`
            );

            let caseSuffix = '';

            try {
                const moderationCase = await createCase(
                    interaction.guild,
                    member.id,
                    interaction.user.id,
                    'UNMUTE'
                );

                caseSuffix = ` (case #${moderationCase.id})`;
            } catch (caseError) {
                console.error('Unmute case logging error:', caseError);
            }

            return interaction.reply({
                content:
                    `${member.user.tag} has been unmuted.${caseSuffix}`
            });

        } catch (error) {
            console.error(
                'Unmute command error:',
                error
            );

            return interaction.reply({
                content:
                    'Unable to unmute this member. Make sure I have the Mute Members permission.',
                flags: MessageFlags.Ephemeral
            });
        }
    }
};