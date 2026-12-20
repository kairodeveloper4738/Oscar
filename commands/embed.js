const {
    SlashCommandBuilder,
    PermissionFlagsBits,
    ChannelType,
    MessageFlags,
    InteractionContextType
} = require('discord.js');

const builder = require('../services/embedBuilder');
const { canManage } = require('../utils/permissions');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('embed')
        .setDescription('Create or edit an embed message.')
        .setContexts(InteractionContextType.Guild)
        .addSubcommand(sub =>
            sub.setName('create').setDescription('Write a new embed in a form.')
                .addChannelOption(o => o.setName('channel').setDescription('Where to send it. Default: this channel.')
                    .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)))
        .addSubcommand(sub =>
            sub.setName('edit').setDescription('Change an embed that Oscar sent.')
                .addStringOption(o => o.setName('message').setDescription('Message link or ID.').setRequired(true).setMaxLength(120))
                .addChannelOption(o => o.setName('channel').setDescription('Channel of the message, if you used an ID.')
                    .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)))
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages),

    meta: {
        category: 'Server Management',
        staffOnly: true,
        usage: '/embed create [channel]',
        examples: ['/embed create channel:#rules', '/embed edit message:https://discord.com/channels/...'],
        relatedCommands: ['say', 'message']
    },

    async execute(interaction) {
        if (!canManage(interaction.member, PermissionFlagsBits.ManageMessages)) {
            return interaction.reply({ content: 'You need the Manage Messages permission to use `/embed`.', flags: MessageFlags.Ephemeral });
        }

        if (interaction.options.getSubcommand() === 'create') {
            const channel = interaction.options.getChannel('channel') ?? interaction.channel;
            return interaction.showModal(builder.newForm(channel.id));
        }

        const fallback = (interaction.options.getChannel('channel') ?? interaction.channel).id;
        const ref = builder.parseMessageRef(interaction.options.getString('message'), fallback);

        if (!ref) {
            return interaction.reply({ content: 'Give a message link, or a message ID.', flags: MessageFlags.Ephemeral });
        }

        const channel = interaction.guild.channels.cache.get(ref.channelId);
        const message = await channel?.messages?.fetch(ref.messageId).catch(() => null);

        if (!message || message.author.id !== interaction.client.user.id || !message.embeds.length) {
            return interaction.reply({ content: 'I can only edit embeds that I sent. Check the link.', flags: MessageFlags.Ephemeral });
        }

        return interaction.showModal(builder.editForm(channel.id, message));
    }
};
