const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags, InteractionContextType } = require('discord.js');

const database = require('../services/database');
const embeds = require('../utils/embeds');
const { canManage } = require('../utils/permissions');
const { e } = require('../safety/src/utils/emojis');

const PAGE = 10;

module.exports = {
    data: new SlashCommandBuilder()
        .setName('note')
        .setDescription('Private staff notes about a member.')
        .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
        .setContexts(InteractionContextType.Guild)
        .addSubcommand(sub =>
            sub
                .setName('add')
                .setDescription('Add a note.')
                .addUserOption(option => option.setName('user').setDescription('The member.').setRequired(true))
                .addStringOption(option =>
                    option.setName('text').setDescription('What to write down.').setRequired(true).setMaxLength(500)))
        .addSubcommand(sub =>
            sub
                .setName('list')
                .setDescription('Show the notes for a member.')
                .addUserOption(option => option.setName('user').setDescription('The member.').setRequired(true)))
        .addSubcommand(sub =>
            sub
                .setName('remove')
                .setDescription('Delete a note.')
                .addIntegerOption(option =>
                    option.setName('id').setDescription('The note number from /note list.').setRequired(true).setMinValue(1))),

    meta: {
        category: 'Moderation',
        staffOnly: true,
        usage: '/note add <user> <text>',
        examples: ['/note add @user Asked to be unmuted after the weekend'],
        relatedCommands: ['warn', 'modlogs', 'case']
    },

    async execute(interaction) {
        if (!canManage(interaction.member, PermissionFlagsBits.ModerateMembers)) {
            return interaction.reply({
                content: 'You need the Moderate Members permission to use this command.',
                flags: MessageFlags.Ephemeral
            });
        }

        const guildId = interaction.guildId;
        const sub = interaction.options.getSubcommand();

        if (sub === 'add') {
            const user = interaction.options.getUser('user');
            const id = database.addNote(guildId, user.id, interaction.user.id, interaction.options.getString('text').trim());
            return interaction.reply({
                content: `Note #${id} added for ${user}.`,
                flags: MessageFlags.Ephemeral,
                allowedMentions: { parse: [] }
            });
        }

        if (sub === 'list') {
            const user = interaction.options.getUser('user');
            const notes = database.getNotes(guildId, user.id);

            if (!notes.length) {
                return interaction.reply({
                    content: `There are no notes for ${user}.`,
                    flags: MessageFlags.Ephemeral,
                    allowedMentions: { parse: [] }
                });
            }

            const lines = notes.slice(0, PAGE).map(note =>
                `**#${note.id}** <t:${note.created_at}:d> by <@${note.author_id}>\n${note.note}`);
            const more = notes.length > PAGE ? `\n\n${notes.length - PAGE} older notes not shown.` : '';

            return interaction.reply({
                embeds: [embeds.card({
                    title: `${e('note')} Notes for ${user.username}`,
                    description: lines.join('\n\n') + more
                })],
                flags: MessageFlags.Ephemeral,
                allowedMentions: { parse: [] }
            });
        }

        const id = interaction.options.getInteger('id');
        const note = database.db
            .prepare('SELECT * FROM notes WHERE id = ? AND guild_id = ?')
            .get(id, guildId);

        if (!note) {
            return interaction.reply({ content: 'No note with that number in this server.', flags: MessageFlags.Ephemeral });
        }

        if (note.author_id !== interaction.user.id && !canManage(interaction.member, PermissionFlagsBits.ManageGuild)) {
            return interaction.reply({
                content: 'Only the author or someone with Manage Server can delete this note.',
                flags: MessageFlags.Ephemeral
            });
        }

        database.db.prepare('DELETE FROM notes WHERE id = ?').run(id);
        return interaction.reply({ content: `Note #${id} deleted.`, flags: MessageFlags.Ephemeral });
    }
};
