const { SlashCommandBuilder,
    PermissionFlagsBits,
    MessageFlags
} = require('discord.js');

const { createCase } = require('../services/moderation');
const { assertCanModerateMember, denyMessage } = require('../utils/permissions');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('mute')
        .setDescription('Server mute a member in voice.')
        .setDefaultMemberPermissions(
            PermissionFlagsBits.MuteMembers
        )
        .addUserOption(option =>
            option.setName('user')
                .setDescription('Member to mute')
                .setRequired(true)
        ),

    async execute(interaction) {
        const member = interaction.options.getMember('user');

        if (!member) {
            return interaction.reply({
                content: 'Member not found.',
                flags: MessageFlags.Ephemeral
            });
        }

        // Centralized security check
        //
        // setDefaultMemberPermissions() above only hides the command
        // from members without MuteMembers - previously this command
        // had NO runtime authorization or hierarchy check at all.
        // This now enforces: actor authorization tier, Oscar's
        // custom staff hierarchy for this target (self/owner always
        // denied, equal position always denied, Administrator does
        // not bypass this), and the bot's real Discord-hierarchy
        // ability to act on the target.

        const check = await assertCanModerateMember(interaction.member, member);

        if (!check.ok) {
            return interaction.reply({
                content: denyMessage(check),
                flags: MessageFlags.Ephemeral
            });
        }

        if (!member.voice.channel) {
            return interaction.reply({
                content: 'That member is not in voice.',
                flags: MessageFlags.Ephemeral
            });
        }

        if (!member.manageable) {
            return interaction.reply({
                content: 'I cannot manage this member. Check my role hierarchy and permissions.',
                flags: MessageFlags.Ephemeral
            });
        }

        try {
            await member.voice.setMute(
                true,
                `Muted by ${interaction.user.tag}`
            );
        } catch (error) {
            console.error('Mute command error:', error);

            return interaction.reply({
                content: 'Unable to mute this member. Make sure I have the Mute Members permission.',
                flags: MessageFlags.Ephemeral
            });
        }

        let caseSuffix = '';

        try {
            const moderationCase = await createCase(
                interaction.guild,
                member.id,
                interaction.user.id,
                'MUTE'
            );

            caseSuffix = ` (case #${moderationCase.id})`;
        } catch (caseError) {
            console.error('Mute case logging error:', caseError);
        }

        await interaction.reply({
            content: `${member.user.tag} has been server muted.${caseSuffix}`
        });
    }
};
