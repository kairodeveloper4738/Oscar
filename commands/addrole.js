const {
    SlashCommandBuilder,
    PermissionFlagsBits,
    MessageFlags
} = require("discord.js");

const {
    assertCanManageRole,
    denyMessage
} = require("../utils/permissions");

module.exports = {
    data: new SlashCommandBuilder()
        .setName("addrole")
        .setDescription("Add a role to a member.")
        .setDefaultMemberPermissions(
            PermissionFlagsBits.ManageRoles
        )

        .addUserOption(option =>
            option
                .setName("user")
                .setDescription("Member")
                .setRequired(true)
        )

        .addRoleOption(option =>
            option
                .setName("role")
                .setDescription("Role to add")
                .setRequired(true)
        ),

    async execute(interaction) {
        const member =
            interaction.options.getMember("user");

        const role =
            interaction.options.getRole("role");

        // Basic validation

        if (!member || !role) {
            return interaction.reply({
                content: "Member or role not found.",
                flags: MessageFlags.Ephemeral
            });
        }

        // Centralized security check
        //
        // Covers, in order: actor authorization tier, managed/
        // @everyone rejection, actor role hierarchy (strictly above
        // the role, or role-authority-only for self-targeting -
        // self-escalation is still blocked because the role check
        // itself must pass), actor->target member hierarchy for
        // non-self targets, bot role hierarchy, and bot->target
        // member hierarchy. Administrator does NOT bypass any of
        // this - see utils/permissions.js.

        const check = await assertCanManageRole(
            interaction.member,
            member,
            role
        );

        if (!check.ok) {
            return interaction.reply({
                content: denyMessage(check),
                flags: MessageFlags.Ephemeral
            });
        }

        // Already has role

        if (member.roles.cache.has(role.id)) {
            return interaction.reply({
                content:
                    `${member.user.tag} already has ${role}.`,
                flags: MessageFlags.Ephemeral
            });
        }

        // Add role

        try {
            await member.roles.add(
                role,
                `Role added by ${interaction.user.tag}`
            );

            await interaction.reply({
                content:
                    `Added ${role} to ${member.user.tag}.`
            });

        } catch (error) {
            console.error("Addrole error:", error);

            await interaction.reply({
                content:
                    "Unable to add the role. Please check my permissions and role hierarchy.",
                flags: MessageFlags.Ephemeral
            });
        }
    }
};
