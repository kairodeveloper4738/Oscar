const {
    SlashCommandBuilder,
    PermissionFlagsBits,
    InteractionContextType,
    MessageFlags
} = require('discord.js');

const steal = require('../services/steal');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('steal')
        .setDescription('Copy an emoji or sticker from another server into this one.')
        .setContexts(InteractionContextType.Guild)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuildExpressions)
        .addSubcommand(sub =>
            sub.setName('emoji')
                .setDescription('Copy one or more emojis.')
                .addStringOption(o => o
                    .setName('source')
                    .setDescription('Paste the emoji (several are fine), a Discord emoji link, or a message link to copy from.')
                    .setRequired(true)
                    .setMaxLength(1500))
                .addStringOption(o => o
                    .setName('name')
                    .setDescription('A new name. Only used when copying a single emoji.')
                    .setMinLength(2)
                    .setMaxLength(32)))
        .addSubcommand(sub =>
            sub.setName('sticker')
                .setDescription('Copy a sticker from a message.')
                .addStringOption(o => o
                    .setName('message')
                    .setDescription('Link or ID of a message that has the sticker.')
                    .setRequired(true)
                    .setMaxLength(200))
                .addStringOption(o => o
                    .setName('name')
                    .setDescription('A new name for the sticker.')
                    .setMinLength(2)
                    .setMaxLength(30))),

    meta: {
        category: 'Server Management',
        usage: '/steal emoji <source> [name]',
        examples: [
            '/steal emoji source:<paste an emoji here>',
            '/steal emoji source:https://discord.com/channels/123/456/789',
            '/steal sticker message:https://discord.com/channels/123/456/789'
        ],
        relatedCommands: ['emoji']
    },

    async execute(interaction) {
        // Downloading and uploading can take a few seconds.
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        const context = {
            guild: interaction.guild,
            client: interaction.client,
            member: interaction.member,
            channel: interaction.channel,
            name: interaction.options.getString('name')
        };

        const reply = interaction.options.getSubcommand() === 'sticker'
            ? await steal.stealSticker({ ...context, source: interaction.options.getString('message') })
            : await steal.stealEmoji({ ...context, source: interaction.options.getString('source') });

        return interaction.editReply({ allowedMentions: { parse: [] }, ...reply });
    }
};
