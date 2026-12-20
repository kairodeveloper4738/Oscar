const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags, InteractionContextType } = require('discord.js');

const theme = require('../services/theme');
const embeds = require('../utils/embeds');
const { canManage } = require('../utils/permissions');
const { e } = require('../safety/src/utils/emojis');

const presetChoices = Object.keys(theme.PRESETS).map(name => ({
    name: name[0].toUpperCase() + name.slice(1),
    value: name
}));

function swatch(color) {
    return embeds.card({
        title: `${e('palette')} Embed theme`,
        description: `Accent colour: **${theme.toHex(color)}**`,
        color
    });
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('theme')
        .setDescription("Choose the accent colour of Oscar's embeds in this server.")
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
        .setContexts(InteractionContextType.Guild)
        .addSubcommand(sub =>
            sub.setName('view').setDescription('Show the current theme.'))
        .addSubcommand(sub =>
            sub
                .setName('preset')
                .setDescription('Pick one of the built-in themes.')
                .addStringOption(option =>
                    option
                        .setName('name')
                        .setDescription('Theme name.')
                        .setRequired(true)
                        .addChoices(...presetChoices)))
        .addSubcommand(sub =>
            sub
                .setName('custom')
                .setDescription('Use your own hex colour.')
                .addStringOption(option =>
                    option
                        .setName('hex')
                        .setDescription('For example #1ABC9C.')
                        .setRequired(true)))
        .addSubcommand(sub =>
            sub.setName('reset').setDescription('Go back to the default theme.')),

    meta: {
        category: 'Server Management',
        usage: '/theme preset <name>',
        examples: ['/theme preset ocean', '/theme custom #1ABC9C']
    },

    async execute(interaction) {
        if (!canManage(interaction.member, PermissionFlagsBits.ManageGuild)) {
            return interaction.reply({
                content: 'You need the Manage Server permission to use this command.',
                flags: MessageFlags.Ephemeral
            });
        }

        const guildId = interaction.guildId;
        const sub = interaction.options.getSubcommand();

        if (sub === 'view') {
            return interaction.reply({
                embeds: [swatch(theme.get(guildId))],
                flags: MessageFlags.Ephemeral
            });
        }

        if (sub === 'preset') {
            const color = theme.PRESETS[interaction.options.getString('name')];
            theme.set(guildId, color);
            return interaction.reply({ embeds: [swatch(color)] });
        }

        if (sub === 'custom') {
            const color = theme.parseHex(interaction.options.getString('hex'));
            if (color === null) {
                return interaction.reply({
                    content: 'That is not a valid hex colour. Use a value like #1ABC9C.',
                    flags: MessageFlags.Ephemeral
                });
            }
            theme.set(guildId, color);
            return interaction.reply({ embeds: [swatch(color)] });
        }

        theme.reset(guildId);
        return interaction.reply({ embeds: [swatch(theme.DEFAULT_COLOR)] });
    }
};
