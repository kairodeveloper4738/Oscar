const {
    SlashCommandBuilder,
    PermissionFlagsBits,
    ChannelType,
    MessageFlags,
    InteractionContextType
} = require('discord.js');

const counters = require('../services/counters');
const { canManage } = require('../utils/permissions');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('counters')
        .setDescription('Channels that show live server numbers.')
        .setContexts(InteractionContextType.Guild)
        .addSubcommand(sub =>
            sub.setName('create').setDescription('Create a counter channel.')
                .addStringOption(o => o.setName('type').setDescription('What to count.').setRequired(true)
                    .addChoices(...Object.entries(counters.TYPES).map(([value, name]) => ({ name, value }))))
                .addStringOption(o => o.setName('format').setDescription('Channel name. Use {count} for the number.').setMaxLength(90))
                .addRoleOption(o => o.setName('role').setDescription('Required for the role counter.')))
        .addSubcommand(sub =>
            sub.setName('remove').setDescription('Stop a counter.')
                .addChannelOption(o => o.setName('channel').setDescription('The counter channel.').setRequired(true)
                    .addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildText))
                .addBooleanOption(o => o.setName('delete').setDescription('Also delete the channel.')))
        .addSubcommand(sub => sub.setName('list').setDescription('Show the counters.'))
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels),

    meta: {
        category: 'Server Management',
        staffOnly: true,
        usage: '/counters create <type> [format]',
        examples: ['/counters create type:All members', '/counters create type:Bots format:Bots - {count}'],
        relatedCommands: ['serverinfo', 'membercount']
    },

    async execute(interaction) {
        const reply = content => interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });

        if (!canManage(interaction.member, PermissionFlagsBits.ManageChannels)) {
            return reply('You need the Manage Channels permission to use `/counters`.');
        }

        const guild = interaction.guild;
        const sub = interaction.options.getSubcommand();

        if (sub === 'list') {
            const rows = counters.list(guild.id);
            if (!rows.length) return reply('No counters are set up.');
            return reply(rows.map(r => `<#${r.channel_id}> - ${counters.TYPES[r.type]}`).join('\n'));
        }

        if (sub === 'remove') {
            const channel = interaction.options.getChannel('channel');
            if (!counters.remove(channel.id)) return reply(`${channel} is not a counter.`);

            if (interaction.options.getBoolean('delete')) {
                await channel.delete('Oscar counter removed').catch(() => {});
                return reply('Counter removed and the channel deleted.');
            }

            return reply('Counter removed. The channel was left as it is.');
        }

        const type = interaction.options.getString('type');
        const role = interaction.options.getRole('role');

        if (type === 'role' && !role) return reply('Pick a role for the role counter.');

        const format = interaction.options.getString('format') ?? counters.DEFAULT_FORMATS[type];
        if (!format.includes('{count}')) return reply('The format must contain {count}.');

        if (counters.list(guild.id).length >= counters.MAX_PER_GUILD) {
            return reply(`A server can have up to ${counters.MAX_PER_GUILD} counters.`);
        }

        if (!guild.members.me.permissions.has(PermissionFlagsBits.ManageChannels)) {
            return reply('I need the Manage Channels permission to create counters.');
        }

        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        // Members can see the counter but cannot join it.
        const channel = await guild.channels.create({
            name: counters.formatName(format, 0),
            type: ChannelType.GuildVoice,
            permissionOverwrites: [
                { id: guild.roles.everyone.id, allow: [PermissionFlagsBits.ViewChannel], deny: [PermissionFlagsBits.Connect] },
                { id: guild.members.me.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect, PermissionFlagsBits.ManageChannels] }
            ],
            reason: `Counter created by ${interaction.user.tag}`
        });

        counters.add(guild.id, channel.id, type, format, role?.id ?? null);
        await counters.refreshOne(guild, counters.get(channel.id)).catch(() => {});

        return interaction.editReply({ content: `Counter created: ${channel}` });
    }
};
