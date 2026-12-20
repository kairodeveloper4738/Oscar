const {
    SlashCommandBuilder,
    PermissionFlagsBits,
    MessageFlags
} = require('discord.js');

const { requireModeration } = require('../utils/commandGuard');
const { canManageMember, denyMessage } = require('../utils/permissions');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('voicekick')
        .setDescription('Disconnect a member from voice chat.')
        .setDefaultMemberPermissions(
            PermissionFlagsBits.MoveMembers
        )
        .addUserOption(option =>
            option
                .setName('user')
                .setDescription('Member to disconnect.')
                .setRequired(true)
        ),

    async execute(interaction) {

        // OSCAR moderation check

        if (!(await requireModeration(interaction))) {
            return;
        }

        const member =
            interaction.options.getMember('user');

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
                    'You cannot disconnect yourself using this command.',
                flags: MessageFlags.Ephemeral
            });
        }

        // Centralized actor hierarchy check
        //
        // requireModeration() above only checked the actor's "may
        // use this command" tier. The bot-hierarchy check further
        // below already existed, but there was no check preventing a
        // lower-ranked staff member from voice-disconnecting a
        // higher/equal-ranked one. Administrator does not bypass
        // this.

        const actorCheck = canManageMember(interaction.member, member);

        if (!actorCheck.ok) {
            return interaction.reply({
                content: denyMessage(actorCheck),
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

        // Bot permission check

        const botMember = interaction.guild.members.me;

        if (
            !botMember ||
            !botMember.permissions.has(
                PermissionFlagsBits.MoveMembers
            )
        ) {
            return interaction.reply({
                content:
                    'I need the Move Members permission to disconnect members from voice.',
                flags: MessageFlags.Ephemeral
            });
        }

        // Hierarchy check

        if (
            member.roles.highest.position >=
            botMember.roles.highest.position
        ) {
            return interaction.reply({
                content:
                    "I can't disconnect this member because their highest role is equal to or higher than mine.",
                flags: MessageFlags.Ephemeral
            });
        }

        // Disconnect

        try {
            await member.voice.disconnect(
                `Voice disconnect by ${interaction.user.tag}`
            );

            return interaction.reply({
                content:
                    `${member.user.tag} was disconnected from voice.\n` +
                    `Moderator: ${interaction.user}`
            });

        } catch (error) {
            console.error(
                'Voicekick command error:',
                error
            );

            return interaction.reply({
                content:
                    'Unable to disconnect the member. Make sure I have the Move Members permission.',
                flags: MessageFlags.Ephemeral
            });
        }
    }
};