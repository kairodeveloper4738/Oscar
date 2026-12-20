const {
    SlashCommandBuilder,
    PermissionFlagsBits,
    InteractionContextType,
    MessageFlags
} = require('discord.js');

const expressions = require('../services/expressions');
const { markup, listEmbeds } = require('../services/steal');
const embeds = require('../utils/embeds');
const { canManage } = require('../utils/permissions');

const NEEDED = PermissionFlagsBits.ManageGuildExpressions;
const ephemeral = content => ({ content, flags: MessageFlags.Ephemeral });

module.exports = {
    data: new SlashCommandBuilder()
        .setName('emoji')
        .setDescription('Add, rename, remove and look at emojis.')
        .setContexts(InteractionContextType.Guild)
        .addSubcommand(sub =>
            sub.setName('add')
                .setDescription('Add an emoji from an image you upload.')
                .addStringOption(o => o.setName('name').setDescription('Name for the emoji.').setRequired(true).setMinLength(2).setMaxLength(32))
                .addAttachmentOption(o => o.setName('image').setDescription('PNG, JPG, GIF or WebP, up to 256 KB.').setRequired(true)))
        .addSubcommand(sub =>
            sub.setName('rename')
                .setDescription('Rename a server emoji.')
                .addStringOption(o => o.setName('emoji').setDescription('The emoji, or its name or ID.').setRequired(true))
                .addStringOption(o => o.setName('name').setDescription('The new name.').setRequired(true).setMinLength(2).setMaxLength(32)))
        .addSubcommand(sub =>
            sub.setName('remove')
                .setDescription('Delete a server emoji.')
                .addStringOption(o => o.setName('emoji').setDescription('The emoji, or its name or ID.').setRequired(true)))
        .addSubcommand(sub =>
            sub.setName('list')
                .setDescription('Show this server\'s emojis and how many slots are left.'))
        .addSubcommand(sub =>
            sub.setName('enlarge')
                .setDescription('Show an emoji as a full size image.')
                .addStringOption(o => o.setName('emoji').setDescription('Paste any custom emoji.').setRequired(true))),

    meta: {
        category: 'Utility',
        usage: '/emoji <add|rename|remove|list|enlarge>',
        examples: ['/emoji add name:party image:<upload>', '/emoji rename emoji:party name:celebrate', '/emoji list'],
        relatedCommands: ['steal']
    },

    async execute(interaction) {
        const sub = interaction.options.getSubcommand();
        const guild = interaction.guild;

        if (sub === 'list') {
            const all = [...guild.emojis.cache.values()];
            if (!all.length) return interaction.reply(ephemeral('This server does not have any emojis yet.'));

            return interaction.reply({ embeds: listEmbeds(guild) });
        }

        if (sub === 'enlarge') {
            const input = interaction.options.getString('emoji');
            const emoji = expressions.parseEmojis(input)[0] ?? expressions.parseEmojiLink(input);

            if (!emoji) return interaction.reply(ephemeral('Paste a custom emoji from any server.'));

            const url = expressions.emojiUrl(emoji.id, emoji.animated, 512);

            return interaction.reply({
                embeds: [embeds.base()
                    .setTitle(emoji.name ? `:${emoji.name}:` : 'Emoji')
                    .setDescription(`[Open original](${url})`)
                    .setImage(url)]
            });
        }

        // Everything below changes the server.
        if (!canManage(interaction.member, NEEDED)) {
            return interaction.reply(ephemeral('You need the Manage Expressions permission for that.'));
        }

        const problem = expressions.botPermissionProblem(guild);
        if (problem) return interaction.reply(ephemeral(problem));

        if (sub === 'add') {
            await interaction.deferReply({ flags: MessageFlags.Ephemeral });

            const result = await expressions.addUploadedEmoji(
                guild,
                interaction.options.getAttachment('image'),
                interaction.options.getString('name'),
                { reason: `Emoji added by ${interaction.user.tag}` }
            );

            if (!result.ok) return interaction.editReply(result.reason);

            return interaction.editReply({
                embeds: [embeds.success('Emoji added', `${markup(result.emoji)}  \`:${result.emoji.name}:\`\n\n${expressions.slotSummary(guild)}`)]
            });
        }

        const emoji = expressions.findGuildEmoji(guild, interaction.options.getString('emoji'));
        if (!emoji) return interaction.reply(ephemeral('That emoji is not in this server.'));

        try {
            if (sub === 'rename') {
                const name = expressions.cleanName(interaction.options.getString('name'));
                const before = emoji.name;

                await emoji.edit({ name, reason: `Renamed by ${interaction.user.tag}` });
                return interaction.reply(ephemeral(`Renamed \`:${before}:\` to \`:${name}:\`.`));
            }

            await emoji.delete(`Removed by ${interaction.user.tag}`);
            return interaction.reply(ephemeral(`Removed \`:${emoji.name}:\`.`));
        } catch (error) {
            return interaction.reply(ephemeral(expressions.explain(error)));
        }
    }
};
