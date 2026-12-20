const { SlashCommandBuilder, PermissionFlagsBits, InteractionContextType } = require('discord.js');

const embeds = require('../utils/embeds');
const { e } = require('../safety/src/utils/emojis');

const KEY_PERMISSIONS = [
    ['Administrator', PermissionFlagsBits.Administrator],
    ['Manage Server', PermissionFlagsBits.ManageGuild],
    ['Manage Roles', PermissionFlagsBits.ManageRoles],
    ['Manage Channels', PermissionFlagsBits.ManageChannels],
    ['Ban Members', PermissionFlagsBits.BanMembers],
    ['Kick Members', PermissionFlagsBits.KickMembers],
    ['Moderate Members', PermissionFlagsBits.ModerateMembers],
    ['Manage Messages', PermissionFlagsBits.ManageMessages],
    ['Mention Everyone', PermissionFlagsBits.MentionEveryone]
];

const yesNo = value => (value ? 'Yes' : 'No');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('roleinfo')
        .setDescription('View details about a role.')
        .setContexts(InteractionContextType.Guild)
        .addRoleOption(option =>
            option.setName('role').setDescription('The role to inspect.').setRequired(true)),

    meta: {
        category: 'Utility',
        usage: '/roleinfo <role>',
        examples: ['/roleinfo @Moderator'],
        relatedCommands: ['role', 'userinfo']
    },

    async execute(interaction) {
        const role = interaction.options.getRole('role');
        const key = KEY_PERMISSIONS
            .filter(([, flag]) => role.permissions.has(flag))
            .map(([name]) => name);

        const embed = embeds.card({
            title: `${e('role')} ${role.name}`,
            color: role.color || undefined,
            fields: [
                { name: 'ID', value: role.id, inline: true },
                { name: 'Colour', value: role.hexColor.toUpperCase(), inline: true },
                { name: 'Position', value: String(role.position), inline: true },
                { name: 'Created', value: `<t:${Math.floor(role.createdTimestamp / 1000)}:D>`, inline: true },
                { name: 'Mentionable', value: yesNo(role.mentionable), inline: true },
                { name: 'Shown separately', value: yesNo(role.hoist), inline: true },
                { name: 'Managed by an integration', value: yesNo(role.managed), inline: true },
                { name: 'Key permissions', value: key.length ? key.join(', ') : 'None' }
            ]
        });

        return interaction.reply({ embeds: [embed], allowedMentions: { parse: [] } });
    }
};
