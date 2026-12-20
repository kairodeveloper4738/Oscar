const {
    SlashCommandBuilder,
    PermissionFlagsBits,
    MessageFlags
} = require("discord.js");

const { requireModeration } = require("../utils/commandGuard");
const embeds = require("../utils/embeds");

module.exports = {
    data: new SlashCommandBuilder()
        .setName("lock")
        .setDescription("Lock the current channel.")
        .setDefaultMemberPermissions(
            PermissionFlagsBits.ManageChannels
        )
        .addStringOption(option =>
            option
                .setName("reason")
                .setDescription("Reason for locking")
                .setRequired(false)
                .setMaxLength(500)
        ),

    async execute(interaction) {

        // OSCAR moderation check
        //
        // setDefaultMemberPermissions() above only hides the command
        // from members without ManageChannels - previously this
        // command had NO runtime authorization check at all (its
        // sibling /unlock already had one). No member/role hierarchy
        // check is applicable here since the action targets the
        // channel's @everyone overwrite, not a specific member/role.

        if (!(await requireModeration(interaction))) {
            return;
        }

        const reason =
            interaction.options.getString("reason") ||
            "Channel locked by staff.";

        // Channel check

        if (!interaction.channel?.permissionOverwrites) {
            return interaction.reply({
                content:
                    "This channel cannot be locked.",
                flags: MessageFlags.Ephemeral
            });
        }

        // Bot member

        const botMember =
            interaction.guild.members.me;

        if (!botMember) {
            return interaction.reply({
                content:
                    "I couldn't determine my server permissions.",
                flags: MessageFlags.Ephemeral
            });
        }

        // Bot permission

        if (
            !botMember.permissions.has(
                PermissionFlagsBits.ManageChannels
            )
        ) {
            return interaction.reply({
                content:
                    "I need the Manage Channels permission to lock this channel.",
                flags: MessageFlags.Ephemeral
            });
        }

        if (
            !botMember.permissions.has(
                PermissionFlagsBits.ManageRoles
            )
        ) {
            return interaction.reply({
                content:
                    "I also need the Manage Roles permission to modify channel permissions.",
                flags: MessageFlags.Ephemeral
            });
        }

        // Lock channel

        try {
            await interaction.channel.permissionOverwrites.edit(
                interaction.guild.roles.everyone,
                {
                    SendMessages: false
                }
            );

            const embed = embeds.card({
                title: "Channel locked",
                description: `${interaction.channel} has been locked for regular members.`,
                color: embeds.COLORS.danger,
                fields: [
                    { name: "Moderator", value: `${interaction.user}`, inline: true },
                    { name: "Reason", value: reason, inline: true }
                ]
            });

            return interaction.reply({
                embeds: [embed]
            });

        } catch (error) {
            console.error(
                "[Oscar] Failed to lock channel:",
                error
            );

            return interaction.reply({
                content:
                    "Unable to lock this channel. Check my permissions and the channel's permission hierarchy.",
                flags: MessageFlags.Ephemeral
            });
        }
    }
};