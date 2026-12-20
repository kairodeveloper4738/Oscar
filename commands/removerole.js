const { SlashCommandBuilder,
    PermissionFlagsBits,
    MessageFlags
} = require('discord.js');

const {
    assertCanManageRole,
    denyMessage
} = require('../utils/permissions');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('removerole')
        .setDescription('Remove a role from a member.')
        .setDefaultMemberPermissions(
            PermissionFlagsBits.ManageRoles
        )
        .addUserOption(option =>
            option
                .setName('user')
                .setDescription('Member')
                .setRequired(true)
        )
        .addRoleOption(option =>
            option
                .setName('role')
                .setDescription('Role to remove')
                .setRequired(true)
        ),

    async execute(interaction) {
        const member = interaction.options.getMember('user');
        const role = interaction.options.getRole('role');

        if (!member || !role) {
            return interaction.reply({
                content: 'Member or role not found.',
                flags: MessageFlags.Ephemeral
            });
        }

        // Centralized security check
        //
        // Same model as /addrole: actor tier, managed/@everyone
        // rejection, actor role hierarchy, actor->target member
        // hierarchy, bot role hierarchy, bot->target member
        // hierarchy. Administrator does not bypass any of this.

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

        if (!member.roles.cache.has(role.id)) {
            return interaction.reply({
                content: `${member.user.tag} does not have ${role}.`,
                flags: MessageFlags.Ephemeral
            });
        }

        try {
            await member.roles.remove(
                role,
                `Role removed by ${interaction.user.tag}`
            );

            await interaction.reply({
                content: `Removed ${role} from ${member.user.tag}.`
            });

        } catch (error) {
            console.error('Removerole error:', error);

            await interaction.reply({
                content:
                    'Unable to remove the role. Please check my permissions and role hierarchy.',
                flags: MessageFlags.Ephemeral
            });
        }
    }
};
