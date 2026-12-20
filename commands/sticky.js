const {
    SlashCommandBuilder,
    PermissionFlagsBits,
    ChannelType,
    MessageFlags,
    InteractionContextType
} = require('discord.js');

const sticky = require('../services/sticky');
const { canManage } = require('../utils/permissions');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('sticky')
        .setDescription('A message that stays at the bottom of a channel.')
        .setContexts(InteractionContextType.Guild)
        .addSubcommand(sub =>
            sub.setName('set').setDescription('Set the sticky message for a channel.')
                .addStringOption(o => o.setName('message').setDescription('What the sticky message says.').setRequired(true).setMaxLength(sticky.MAX_LENGTH))
                .addChannelOption(o => o.setName('channel').setDescription('Default: this channel.').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)))
        .addSubcommand(sub =>
            sub.setName('remove').setDescription('Remove the sticky message from a channel.')
                .addChannelOption(o => o.setName('channel').setDescription('Default: this channel.').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)))
        .addSubcommand(sub => sub.setName('list').setDescription('Channels that have a sticky message.'))
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages),

    meta: {
        category: 'Server Management',
        staffOnly: true,
        usage: '/sticky set <message> [channel]',
        examples: ['/sticky set message:Read the rules before posting.'],
        relatedCommands: ['say']
    },

    async execute(interaction) {
        const reply = content => interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });

        if (!canManage(interaction.member, PermissionFlagsBits.ManageMessages)) {
            return reply('You need the Manage Messages permission to use `/sticky`.');
        }

        const sub = interaction.options.getSubcommand();

        if (sub === 'list') {
            const rows = sticky.list(interaction.guildId);
            return reply(rows.length ? rows.map(r => `<#${r.channel_id}>`).join('\n') : 'No channels have a sticky message.');
        }

        const channel = interaction.options.getChannel('channel') ?? interaction.channel;

        if (sub === 'remove') {
            return reply(sticky.remove(channel.id) ? `Removed the sticky message from ${channel}.` : `${channel} has no sticky message.`);
        }

        const me = interaction.guild.members.me;
        const mine = channel.permissionsFor(me);
        if (!mine?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks, PermissionFlagsBits.ManageMessages])) {
            return reply(`I need View Channel, Send Messages, Embed Links and Manage Messages in ${channel}.`);
        }

        const result = sticky.set(interaction.guildId, channel.id, interaction.options.getString('message'), interaction.user.id);
        if (result === 'full') return reply(`A server can have up to ${sticky.MAX_PER_GUILD} sticky messages. Remove one first.`);

        await sticky.repost(channel);
        return reply(`Sticky message set in ${channel}.`);
    }
};
