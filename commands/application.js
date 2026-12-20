const {
    SlashCommandBuilder,
    PermissionFlagsBits,
    ChannelType,
    MessageFlags,
    InteractionContextType
} = require('discord.js');

const apps = require('../services/applications');
const embeds = require('../utils/embeds');
const { canManage, canManageRole, canBotManageRole, denyMessage } = require('../utils/permissions');

const quiet = { parse: [] };
const nameOption = o => o.setName('name').setDescription('Application name.').setRequired(true).setMaxLength(50);

module.exports = {
    data: new SlashCommandBuilder()
        .setName('application')
        .setDescription('Application forms with a review channel.')
        .setContexts(InteractionContextType.Guild)
        .addSubcommand(sub =>
            sub.setName('create').setDescription('Create an application form.')
                .addStringOption(nameOption)
                .addStringOption(o => o.setName('questions').setDescription(`Up to ${apps.MAX_QUESTIONS} questions separated by |`).setRequired(true).setMaxLength(400))
                .addChannelOption(o => o.setName('review_channel').setDescription('Where submissions are sent.').setRequired(true).addChannelTypes(ChannelType.GuildText))
                .addRoleOption(o => o.setName('accept_role').setDescription('Role given when an application is approved.')))
        .addSubcommand(sub => sub.setName('delete').setDescription('Delete an application form.').addStringOption(nameOption))
        .addSubcommand(sub => sub.setName('list').setDescription('Show the application forms.'))
        .addSubcommand(sub =>
            sub.setName('panel').setDescription('Post a button members press to apply.')
                .addStringOption(nameOption)
                .addChannelOption(o => o.setName('channel').setDescription('Default: this channel.').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)))
        .addSubcommand(sub =>
            sub.setName('status').setDescription('Open or close an application form.')
                .addStringOption(nameOption)
                .addBooleanOption(o => o.setName('open').setDescription('Accept new applications.').setRequired(true)))
        .addSubcommand(sub =>
            sub.setName('history').setDescription("A member's past applications.")
                .addUserOption(o => o.setName('user').setDescription('Member.').setRequired(true)))
        .addSubcommand(sub =>
            sub.setName('reviewer-add').setDescription('Let a role review applications.')
                .addRoleOption(o => o.setName('role').setDescription('Role.').setRequired(true)))
        .addSubcommand(sub =>
            sub.setName('reviewer-remove').setDescription('Stop a role from reviewing applications.')
                .addRoleOption(o => o.setName('role').setDescription('Role.').setRequired(true)))
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),

    meta: {
        category: 'Server Management',
        staffOnly: true,
        usage: '/application create <name> <questions> <review_channel>',
        examples: ['/application create name:Staff questions:Age?|Why do you want to join? review_channel:#applications']
    },

    async execute(interaction) {
        const reply = (content, extra = {}) => interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: quiet, ...extra });
        const guild = interaction.guild;

        if (!canManage(interaction.member, PermissionFlagsBits.ManageGuild)) {
            return reply('You need the Manage Server permission to manage applications.');
        }

        const sub = interaction.options.getSubcommand();

        if (sub === 'list') {
            const types = apps.listTypes(guild.id);
            if (!types.length) return reply('No application forms have been created.');

            return interaction.reply({
                embeds: [embeds.card({
                    title: 'Applications',
                    description: types.map(t => `${t.name} - ${apps.questionsOf(t).length} questions, ${t.open ? 'open' : 'closed'}, reviews in <#${t.review_channel_id}>`).join('\n')
                })],
                flags: MessageFlags.Ephemeral
            });
        }

        if (sub === 'history') {
            const user = interaction.options.getUser('user');
            const rows = apps.history(guild.id, user.id);
            if (!rows.length) return reply(`${user.username} has not applied.`);

            return reply(rows.map(r => `#${r.id} ${r.type_name ?? 'deleted form'} - ${r.status} - <t:${Math.floor(r.created_at / 1000)}:R>`).join('\n'));
        }

        if (sub === 'reviewer-add' || sub === 'reviewer-remove') {
            const role = interaction.options.getRole('role');
            if (sub === 'reviewer-add') {
                return reply(apps.addReviewer(guild.id, role.id) ? `${role} can now review applications.` : `${role} can already review applications.`);
            }
            return reply(apps.removeReviewer(guild.id, role.id) ? `${role} can no longer review applications.` : `${role} was not a reviewer.`);
        }

        const name = interaction.options.getString('name').trim();

        if (sub === 'create') {
            const questions = apps.parseQuestions(interaction.options.getString('questions'));
            const problem = apps.validateQuestions(questions);
            if (problem) return reply(problem);

            const channel = interaction.options.getChannel('review_channel');
            const mine = channel.permissionsFor(guild.members.me);
            if (!mine?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks])) {
                return reply(`I need View Channel, Send Messages and Embed Links in ${channel}.`);
            }

            const role = interaction.options.getRole('accept_role');
            if (role) {
                const actorCheck = canManageRole(interaction.member, role);
                if (!actorCheck.ok) return reply(denyMessage(actorCheck));
                const botCheck = await canBotManageRole(guild, role);
                if (!botCheck.ok) return reply(denyMessage(botCheck));
            }

            const result = apps.createType({ guildId: guild.id, name, questions, reviewChannelId: channel.id, acceptRoleId: role?.id ?? null });
            if (result === 'exists') return reply('An application with that name already exists.');
            if (result === 'full') return reply(`A server can have up to ${apps.MAX_TYPES} application forms.`);

            return reply(`Created ${name}. Post it with \`/application panel name:${name}\`.`);
        }

        if (sub === 'delete') {
            return reply(apps.deleteType(guild.id, name) ? `Deleted ${name}. Past submissions are kept.` : 'There is no application with that name.');
        }

        const type = apps.getType(guild.id, name);
        if (!type) return reply('There is no application with that name.');

        if (sub === 'status') {
            const open = interaction.options.getBoolean('open');
            apps.setOpen(type.id, open);
            return reply(`${type.name} is now ${open ? 'open' : 'closed'}.`);
        }

        // panel
        const channel = interaction.options.getChannel('channel') ?? interaction.channel;
        const mine = channel.permissionsFor(guild.members.me);
        if (!mine?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks])) {
            return reply(`I need View Channel, Send Messages and Embed Links in ${channel}.`);
        }

        await channel.send(apps.buildPanel(type));
        return reply(`Posted the ${type.name} panel in ${channel}.`);
    }
};
