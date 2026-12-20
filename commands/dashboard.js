const {
    SlashCommandBuilder,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    PermissionFlagsBits,
    MessageFlags,
    InteractionContextType
} = require('discord.js');

const { canManage } = require('../utils/permissions');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('dashboard')
        .setDescription('Open the Oscar dashboard to set up this server.')
        .setContexts(InteractionContextType.Guild)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),

    meta: {
        category: 'Server Management',
        staffOnly: true,
        usage: '/dashboard',
        examples: ['/dashboard'],
        relatedCommands: ['setup', 'guide']
    },

    async execute(interaction) {
        if (!canManage(interaction.member, PermissionFlagsBits.ManageGuild)) {
            return interaction.reply({ content: 'You need the Manage Server permission to open the dashboard.', flags: MessageFlags.Ephemeral });
        }

        const base = String(process.env.DASHBOARD_URL || '').replace(/\/+$/, '');
        if (!base || String(process.env.DASHBOARD_ENABLED || '').toLowerCase() !== 'true') {
            return interaction.reply({ content: 'The dashboard is not switched on for this bot yet.', flags: MessageFlags.Ephemeral });
        }

        const url = `${base}/dashboard/server/${interaction.guildId}`;
        return interaction.reply({
            content: 'Everything for this server is set on the dashboard: moderation, tickets, welcome, auto messages, autoresponder and more.',
            components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setLabel('Open the dashboard').setStyle(ButtonStyle.Link).setURL(url))],
            flags: MessageFlags.Ephemeral
        });
    }
};
