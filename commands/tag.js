const {
    SlashCommandBuilder,
    PermissionFlagsBits,
    MessageFlags,
    InteractionContextType
} = require('discord.js');

const database = require('../services/database');
const embeds = require('../utils/embeds');
const { canManage } = require('../utils/permissions');

const MAX_TAGS = 100;
const NAME = /^[a-z0-9_-]{1,32}$/;
const quiet = { parse: [] };

const db = () => database.db;
const find = (guildId, name) => db().prepare('SELECT * FROM tags WHERE guild_id = ? AND name = ?').get(guildId, name);

const nameOption = (o, description = 'Tag name.') =>
    o.setName('name').setDescription(description).setRequired(true).setMaxLength(32).setAutocomplete(true);

module.exports = {
    data: new SlashCommandBuilder()
        .setName('tag')
        .setDescription('Saved snippets anyone can call by name.')
        .setContexts(InteractionContextType.Guild)
        .addSubcommand(sub => sub.setName('use').setDescription('Send a tag.').addStringOption(o => nameOption(o)))
        .addSubcommand(sub =>
            sub.setName('create').setDescription('Create a tag.')
                .addStringOption(o => o.setName('name').setDescription('Lowercase letters, numbers, - and _.').setRequired(true).setMaxLength(32))
                .addStringOption(o => o.setName('content').setDescription('What the tag says.').setRequired(true).setMaxLength(1800)))
        .addSubcommand(sub =>
            sub.setName('edit').setDescription('Change a tag.')
                .addStringOption(o => nameOption(o))
                .addStringOption(o => o.setName('content').setDescription('New text.').setRequired(true).setMaxLength(1800)))
        .addSubcommand(sub => sub.setName('delete').setDescription('Delete a tag.').addStringOption(o => nameOption(o)))
        .addSubcommand(sub => sub.setName('info').setDescription('Who made a tag and how often it is used.').addStringOption(o => nameOption(o)))
        .addSubcommand(sub => sub.setName('list').setDescription('All tags in this server.')),

    meta: {
        category: 'Utility',
        usage: '/tag use <name>',
        examples: ['/tag create name:rules content:Be kind.', '/tag use name:rules'],
        relatedCommands: ['say']
    },

    async autocomplete(interaction) {
        const typed = interaction.options.getFocused().toLowerCase();
        const rows = db()
            .prepare("SELECT name FROM tags WHERE guild_id = ? AND name LIKE ? ESCAPE '\\' ORDER BY uses DESC, name LIMIT 25")
            .all(interaction.guildId, `${typed.replace(/[\\%_]/g, '\\$&')}%`);
        return interaction.respond(rows.map(r => ({ name: r.name, value: r.name })));
    },

    async execute(interaction) {
        const sub = interaction.options.getSubcommand();
        const guildId = interaction.guildId;
        const reply = content => interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: quiet });
        const staff = canManage(interaction.member, PermissionFlagsBits.ManageMessages);

        if (sub === 'list') {
            const rows = db().prepare('SELECT name FROM tags WHERE guild_id = ? ORDER BY name').all(guildId);
            if (!rows.length) return reply('There are no tags yet.');
            return interaction.reply({
                embeds: [embeds.card({ title: `Tags (${rows.length})`, description: rows.map(r => `\`${r.name}\``).join(', ').slice(0, 4000) })],
                flags: MessageFlags.Ephemeral
            });
        }

        if (sub === 'create') {
            const name = interaction.options.getString('name').toLowerCase();
            if (!NAME.test(name)) return reply('Tag names can use lowercase letters, numbers, - and _ (up to 32).');
            if (!staff) return reply('You need the Manage Messages permission to create tags.');
            if (find(guildId, name)) return reply('A tag with that name already exists.');
            const count = db().prepare('SELECT COUNT(*) AS n FROM tags WHERE guild_id = ?').get(guildId).n;
            if (count >= MAX_TAGS) return reply(`This server already has ${MAX_TAGS} tags.`);
            db().prepare('INSERT INTO tags (guild_id, name, content, author_id) VALUES (?, ?, ?, ?)')
                .run(guildId, name, interaction.options.getString('content'), interaction.user.id);
            return reply(`Tag \`${name}\` created.`);
        }

        const name = interaction.options.getString('name').toLowerCase();
        const tag = find(guildId, name);
        if (!tag) return reply('No tag with that name.');

        if (sub === 'use') {
            db().prepare('UPDATE tags SET uses = uses + 1 WHERE guild_id = ? AND name = ?').run(guildId, name);
            return interaction.reply({ content: tag.content, allowedMentions: quiet });
        }

        if (sub === 'info') {
            return interaction.reply({
                embeds: [embeds.card({
                    title: tag.name,
                    fields: [
                        { name: 'Author', value: `<@${tag.author_id}>`, inline: true },
                        { name: 'Uses', value: String(tag.uses), inline: true },
                        { name: 'Created', value: `<t:${tag.created_at}:D>`, inline: true }
                    ]
                })],
                flags: MessageFlags.Ephemeral,
                allowedMentions: quiet
            });
        }

        const mayChange = staff && (tag.author_id === interaction.user.id || canManage(interaction.member, PermissionFlagsBits.ManageGuild));
        if (!mayChange) return reply('Only the tag author or someone with Manage Server can change this tag.');

        if (sub === 'edit') {
            db().prepare('UPDATE tags SET content = ? WHERE guild_id = ? AND name = ?')
                .run(interaction.options.getString('content'), guildId, name);
            return reply(`Tag \`${name}\` updated.`);
        }

        db().prepare('DELETE FROM tags WHERE guild_id = ? AND name = ?').run(guildId, name);
        return reply(`Tag \`${name}\` deleted.`);
    }
};
