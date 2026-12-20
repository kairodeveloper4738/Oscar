const {
    SlashCommandBuilder,
    PermissionFlagsBits,
    MessageFlags
} = require('discord.js');

const embeds = require('../utils/embeds');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('role')
        .setDescription('Inspect a Discord role.')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
        .addRoleOption(option =>
            option
                .setName('role')
                .setDescription('Role to inspect')
                .setRequired(true)
        ),

    async execute(interaction) {
        const role = interaction.options.getRole('role');

        const color =
            role.hexColor === '#000000'
                ? embeds.COLORS.primary
                : role.hexColor;

        const roleEmbed = embeds.card({
            title: role.name,
            color,
            fields: [
                { name: 'ID', value: `\`${role.id}\``, inline: true },
                { name: 'Color', value: `\`${role.hexColor}\``, inline: true },
                { name: 'Position', value: String(role.position), inline: true },
                { name: 'Members', value: String(role.members.size), inline: true },
                { name: 'Mentionable', value: role.mentionable ? 'Yes' : 'No', inline: true },
                { name: 'Hoisted', value: role.hoist ? 'Yes' : 'No', inline: true },
                { name: 'Managed', value: role.managed ? 'Yes' : 'No', inline: true },
                { name: 'Created', value: `<t:${Math.floor(role.createdTimestamp / 1000)}:R>`, inline: true }
            ]
        });

        await interaction.reply({
            embeds: [roleEmbed],
            flags: MessageFlags.Ephemeral
        });
    }
};