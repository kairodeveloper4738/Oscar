const {
    SlashCommandBuilder,
    PermissionFlagsBits,
    MessageFlags
} = require("discord.js");

const { assertCanModerateMember, denyMessage } = require("../utils/permissions");

module.exports = {
    data: new SlashCommandBuilder()
        .setName("clearnick")
        .setDescription("Clear a member's nickname.")
        .setDefaultMemberPermissions(
            PermissionFlagsBits.ManageNicknames
        )
        .addUserOption(option =>
            option
                .setName("user")
                .setDescription("Member")
                .setRequired(true)
        ),

    async execute(interaction) {
        const member = interaction.options.getMember("user");

        if (!member) {
            return interaction.reply({
                content: "Member not found.",
                flags: MessageFlags.Ephemeral
            });
        }

        // Centralized security check
        //
        // setDefaultMemberPermissions() above only hides the command
        // from members without ManageNicknames - previously this
        // command had NO runtime authorization or hierarchy check at
        // all. This enforces the same model as /nick.

        const check = await assertCanModerateMember(interaction.member, member);

        if (!check.ok) {
            return interaction.reply({
                content: denyMessage(check),
                flags: MessageFlags.Ephemeral
            });
        }

        if (!member.nickname) {
            return interaction.reply({
                content: `${member.user.username} doesn't have a nickname.`,
                flags: MessageFlags.Ephemeral
            });
        }

        if (!member.manageable) {
            return interaction.reply({
                content: "I cannot change this member's nickname.",
                flags: MessageFlags.Ephemeral
            });
        }

        try {
            await member.setNickname(
                null,
                `Nickname cleared by ${interaction.user.tag}`
            );

            return interaction.reply({
                content: `${member.user.username}'s nickname has been cleared.`
            });

        } catch (error) {
            console.error(
                `[Oscar] Failed to clear nickname:`,
                error
            );

            return interaction.reply({
                content: "Unable to clear the nickname.",
                flags: MessageFlags.Ephemeral
            });
        }
    }
};
