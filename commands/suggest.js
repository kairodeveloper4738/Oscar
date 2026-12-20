const {
    SlashCommandBuilder,
    PermissionFlagsBits,
    ChannelType,
    MessageFlags,
    InteractionContextType
} = require('discord.js');

const suggestions = require('../services/suggestions');
const db = require('../services/database');
const { canManage } = require('../utils/permissions');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('suggest')
        .setDescription('Suggestions for the server.')
        .setContexts(InteractionContextType.Guild)
        .addSubcommand(sub =>
            sub.setName('post').setDescription('Post a suggestion.')
                .addStringOption(o => o.setName('idea').setDescription('Your suggestion.').setRequired(true).setMaxLength(suggestions.MAX_LENGTH)))
        .addSubcommand(sub =>
            sub.setName('channel').setDescription('Staff: set where suggestions are posted.')
                .addChannelOption(o => o.setName('channel').setDescription('Suggestion channel.').setRequired(true).addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)))
        .addSubcommand(sub =>
            sub.setName('approve').setDescription('Staff: approve a suggestion.')
                .addIntegerOption(o => o.setName('id').setDescription('Suggestion number.').setRequired(true).setMinValue(1))
                .addStringOption(o => o.setName('reason').setDescription('Why.').setMaxLength(500)))
        .addSubcommand(sub =>
            sub.setName('deny').setDescription('Staff: deny a suggestion.')
                .addIntegerOption(o => o.setName('id').setDescription('Suggestion number.').setRequired(true).setMinValue(1))
                .addStringOption(o => o.setName('reason').setDescription('Why.').setMaxLength(500))),

    meta: {
        category: 'Community',
        usage: '/suggest post <idea>',
        examples: ['/suggest post idea:Add a movie night channel'],
        relatedCommands: ['poll', 'event']
    },

    async execute(interaction) {
        const reply = (content, extra = {}) => interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] }, ...extra });
        const guildId = interaction.guildId;
        const sub = interaction.options.getSubcommand();

        if (sub === 'post') {
            const channelId = suggestions.getChannelId(guildId);
            const channel = channelId ? interaction.guild.channels.cache.get(channelId) : null;

            if (!channel) return reply('No suggestion channel is set. Ask staff to run `/suggest channel`.');

            const wait = suggestions.cooldownLeft(guildId, interaction.user.id);
            if (wait) return reply(`Wait ${Math.ceil(wait / 1000)} seconds before posting another suggestion.`);

            const mine = channel.permissionsFor(interaction.guild.members.me);
            if (!mine?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks])) {
                return reply('I cannot post in the suggestion channel. Ask staff to check my permissions there.');
            }

            const id = suggestions.create({ guildId, channelId: channel.id, userId: interaction.user.id, content: interaction.options.getString('idea') });
            const sent = await channel.send(suggestions.buildMessage(suggestions.get(id)));

            db.db.prepare('UPDATE suggestions SET message_id=? WHERE id=?').run(sent.id, id);
            suggestions.markPosted(guildId, interaction.user.id);

            return reply(`Your suggestion was posted in ${channel}.`);
        }

        if (!canManage(interaction.member, PermissionFlagsBits.ManageGuild)) {
            return reply('You need the Manage Server permission for this.');
        }

        if (sub === 'channel') {
            const channel = interaction.options.getChannel('channel');
            suggestions.setChannel(guildId, channel.id);
            return reply(`Suggestions will be posted in ${channel}.`);
        }

        const suggestion = suggestions.getForGuild(guildId, interaction.options.getInteger('id'));
        if (!suggestion) return reply('There is no suggestion with that number.');

        const status = sub === 'approve' ? 'approved' : 'denied';
        if (!suggestions.decide(suggestion.id, status, interaction.options.getString('reason'))) {
            return reply('That suggestion has already been decided.');
        }

        await suggestions.refreshMessage(interaction.client, suggestions.get(suggestion.id));
        return reply(`Suggestion #${suggestion.id} ${status}.`);
    }
};
