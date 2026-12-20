const { SlashCommandBuilder,
    PermissionFlagsBits,
    MessageFlags
} = require('discord.js');

const {
    canUseStaff,
    canManageRole,
    canBotManageRole,
    canAssignRoleToMember,
    canBotManageMember,
    denyMessage
} = require('../utils/permissions');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('roleall')
        .setDescription('Give a role to every server member.')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
        .addRoleOption(option =>
            option.setName('role')
                .setDescription('Role to give')
                .setRequired(true)
        ),

    async execute(interaction) {
        const role = interaction.options.getRole('role');
        const actor = interaction.member;

        // Up-front checks (before touching any member)
        //
        // /roleall is a bulk version of /addrole, and must be gated
        // by exactly the same security model - it must NOT simply
        // loop and call roles.add() on everyone. First verify the
        // actor is authorized at all, then that the actor and the
        // bot can both manage the ROLE itself (an actor who can't
        // manage the role can't be trusted with a bulk version of
        // the same action). Per-member hierarchy is still checked
        // individually below, since being allowed to manage a role
        // in general never means every member is a valid target.

        if (!canUseStaff(actor)) {
            return interaction.reply({
                content: denyMessage({ reason: 'not-authorized' }),
                flags: MessageFlags.Ephemeral
            });
        }

        const roleCheck = canManageRole(actor, role);

        if (!roleCheck.ok) {
            return interaction.reply({
                content: denyMessage(roleCheck),
                flags: MessageFlags.Ephemeral
            });
        }

        const botRoleCheck = await canBotManageRole(interaction.guild, role);

        if (!botRoleCheck.ok) {
            return interaction.reply({
                content: denyMessage(botRoleCheck),
                flags: MessageFlags.Ephemeral
            });
        }

        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        await interaction.guild.members.fetch();

        let added = 0;
        let skipped = 0; // hierarchy-denied - never attempted against the API
        let failed = 0;  // attempted, Discord API rejected it

        for (const member of interaction.guild.members.cache.values()) {
            if (member.user.bot || member.roles.cache.has(role.id)) {
                continue;
            }

            // Per-member hierarchy: does the actor have authority
            // over THIS member for THIS role (owner-protected,
            // self-escalation-safe, strict hierarchy for everyone
            // else)? Then can the bot actually manage this member?
            // Both are re-checked per member - a role being
            // manageable in general never implies every member is a
            // valid target.

            const memberCheck = canAssignRoleToMember(actor, member, role);

            if (!memberCheck.ok) {
                skipped++;
                continue;
            }

            const botMemberCheck = await canBotManageMember(interaction.guild, member);

            if (!botMemberCheck.ok) {
                skipped++;
                continue;
            }

            try {
                await member.roles.add(
                    role,
                    `Bulk role add by ${interaction.user.tag} (/roleall)`
                );
                added++;
            } catch {
                failed++;
            }
        }

        await interaction.editReply(
            `Added ${role} to **${added}** member${added === 1 ? '' : 's'}.\n` +
            `Skipped (hierarchy/authorization): **${skipped}**\n` +
            `Failed (Discord API): **${failed}**`
        );
    }
};
