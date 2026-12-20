const {
    SlashCommandBuilder,
    PermissionFlagsBits,
    ChannelType,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    MessageFlags,
    InteractionContextType
} = require('discord.js');

const roleMenus = require('../services/roleMenus');
const embeds = require('../utils/embeds');
const { canManage, canManageRole, canBotManageRole } = require('../utils/permissions');

const MAX_ROLES = 10;
const quiet = { parse: [] };

function builder() {
    const create = sub => {
        sub.setName('create').setDescription('Post a menu where members pick their own roles.')
            .addStringOption(o => o.setName('title').setDescription('Menu title.').setRequired(true).setMaxLength(100));
        for (let n = 1; n <= MAX_ROLES; n++) {
            sub.addRoleOption(o => o.setName(`role${n}`).setDescription(`Role ${n}.`).setRequired(n === 1));
        }
        return sub
            .addStringOption(o =>
                o.setName('mode').setDescription('Toggle lets members hold several roles, single only one.')
                    .addChoices({ name: 'Toggle (several roles)', value: 'toggle' }, { name: 'Single (one role)', value: 'single' }))
            .addStringOption(o => o.setName('description').setDescription('Text under the title.').setMaxLength(500))
            .addChannelOption(o =>
                o.setName('channel').setDescription('Where to post (default: here).')
                    .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement));
    };

    return new SlashCommandBuilder()
        .setName('rolemenu')
        .setDescription('Self-assign role menus.')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
        .setContexts(InteractionContextType.Guild)
        .addSubcommand(create)
        .addSubcommand(sub =>
            sub.setName('delete').setDescription('Remove a menu and its message.')
                .addStringOption(o => o.setName('message_id').setDescription('ID of the menu message.').setRequired(true)))
        .addSubcommand(sub => sub.setName('list').setDescription('Menus in this server.'));
}

module.exports = {
    data: builder(),

    meta: {
        category: 'Server Management',
        usage: '/rolemenu create <title> <role1>',
        examples: ['/rolemenu create title:Pick your colour role1:@Red role2:@Blue mode:single'],
        relatedCommands: ['role']
    },

    async execute(interaction) {
        const guild = interaction.guild;
        const reply = content => interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: quiet });

        if (!canManage(interaction.member, PermissionFlagsBits.ManageRoles)) {
            return reply('You need the Manage Roles permission to use this.');
        }

        const sub = interaction.options.getSubcommand();

        if (sub === 'list') {
            const menus = roleMenus.listForGuild(guild.id);
            if (!menus.length) return reply('No role menus yet.');
            return reply(menus.map(m => `<#${m.channel_id}>: ${m.message_id} (${m.mode})`).join('\n'));
        }

        if (sub === 'delete') {
            const id = interaction.options.getString('message_id').trim();
            const menu = roleMenus.get(id);
            if (!menu || menu.guild_id !== guild.id) return reply('No menu with that message ID in this server.');
            roleMenus.remove(id);
            const channel = guild.channels.cache.get(menu.channel_id);
            await channel?.messages.delete(id).catch(() => {});
            return reply('Menu deleted.');
        }

        const roles = [];
        for (let n = 1; n <= MAX_ROLES; n++) {
            const role = interaction.options.getRole(`role${n}`);
            if (role && !roles.some(r => r.id === role.id)) roles.push(role);
        }

        for (const role of roles) {
            if (roleMenus.isStaffRole(role)) return reply(`${role.name} has staff permissions, so it cannot go in a menu.`);
            if (!canManageRole(interaction.member, role).ok) return reply(`You cannot manage ${role.name}.`);
            if (!(await canBotManageRole(guild, role)).ok) return reply(`I cannot assign ${role.name}. Move my role above it first.`);
        }

        const channel = interaction.options.getChannel('channel') ?? interaction.channel;
        const mode = interaction.options.getString('mode') ?? 'toggle';

        const rows = [];
        for (let i = 0; i < roles.length; i += 5) {
            rows.push(new ActionRowBuilder().addComponents(
                roles.slice(i, i + 5).map(role =>
                    new ButtonBuilder()
                        .setCustomId(`oscar_rm:${role.id}`)
                        .setLabel(role.name.slice(0, 80))
                        .setStyle(ButtonStyle.Secondary))
            ));
        }

        const message = await channel.send({
            embeds: [embeds.card({
                title: interaction.options.getString('title'),
                description: interaction.options.getString('description') ?? (mode === 'single' ? 'Pick one role.' : 'Press a button to add or remove a role.')
            })],
            components: rows,
            allowedMentions: quiet
        });

        roleMenus.create({
            guildId: guild.id,
            channelId: channel.id,
            messageId: message.id,
            mode,
            roleIds: roles.map(r => r.id)
        });

        return reply(`Menu posted in ${channel}.`);
    }
};
