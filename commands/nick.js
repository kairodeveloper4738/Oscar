const {
    SlashCommandBuilder,
    PermissionFlagsBits,
    MessageFlags
} = require("discord.js");

const { assertCanModerateMember, denyMessage } = require("../utils/permissions");

module.exports = {
    data: new SlashCommandBuilder()
        .setName("nick")
        .setDescription("Change a member's nickname.")
        .setDefaultMemberPermissions(
            PermissionFlagsBits.ManageNicknames
        )
        .addUserOption(option =>
            option
                .setName("user")
                .setDescription("Member")
                .setRequired(true)
        )
        .addStringOption(option =>
            option
                .setName("nickname")
                .setDescription("New nickname")
                .setRequired(true)
        ),

    async execute(interaction) {
        const member = interaction.options.getMember("user");
        const nickname = interaction.options.getString("nickname");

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
        // all. This enforces: actor authorization tier, Oscar's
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

        if (!member.manageable) {
            return interaction.reply({
                content: "I cannot change this member's nickname.",
                flags: MessageFlags.Ephemeral
            });
        }

        try {
            await member.setNickname(
                nickname,
                `Nickname changed by ${interaction.user.tag}`
            );

            return interaction.reply({
                content: `${member.user.username}'s nickname has been changed to **${nickname}**.`
            });

        } catch (error) {
            console.error(
                `[Oscar] Failed to change nickname:`,
                error
            );

            return interaction.reply({
                content: "Unable to change the nickname.",
                flags: MessageFlags.Ephemeral
            });
        }
    }
};
