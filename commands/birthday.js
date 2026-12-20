const {
    SlashCommandBuilder,
    PermissionFlagsBits,
    ChannelType,
    MessageFlags,
    InteractionContextType
} = require('discord.js');

const birthdays = require('../services/birthdays');
const embeds = require('../utils/embeds');
const { canManage, canBotManageRole } = require('../utils/permissions');

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const quiet = { parse: [] };
const when = row => `${row.day} ${MONTHS[row.month - 1]}`;

module.exports = {
    data: new SlashCommandBuilder()
        .setName('birthday')
        .setDescription('Birthdays for this server.')
        .setContexts(InteractionContextType.Guild)
        .addSubcommand(sub =>
            sub.setName('set').setDescription('Save your birthday. Only the day and month are stored.')
                .addIntegerOption(o => o.setName('day').setDescription('Day.').setRequired(true).setMinValue(1).setMaxValue(31))
                .addIntegerOption(o =>
                    o.setName('month').setDescription('Month.').setRequired(true)
                        .addChoices(...MONTHS.map((name, i) => ({ name, value: i + 1 })))))
        .addSubcommand(sub => sub.setName('remove').setDescription('Delete your birthday.'))
        .addSubcommand(sub =>
            sub.setName('view').setDescription('Show a birthday.')
                .addUserOption(o => o.setName('user').setDescription('Member (default: you).')))
        .addSubcommand(sub => sub.setName('upcoming').setDescription('The next birthdays in this server.'))
        .addSubcommand(sub =>
            sub.setName('setup').setDescription('Staff: set the announcement channel, role and message.')
                .addChannelOption(o =>
                    o.setName('channel').setDescription('Where birthdays are announced.')
                        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
                .addRoleOption(o => o.setName('role').setDescription('Role given for the day.'))
                .addStringOption(o =>
                    o.setName('message').setMaxLength(300)
                        .setDescription('Use {user}, {username} and {server}. Type "default" to reset.'))
                .addIntegerOption(o =>
                    o.setName('utc_offset').setDescription('Server time zone as a UTC offset in hours, for example 5 or -8.')
                        .setMinValue(-12).setMaxValue(14))
                .addBooleanOption(o => o.setName('clear').setDescription('Turn announcements and the role off.'))),

    meta: {
        category: 'Utility',
        usage: '/birthday set <day> <month>',
        examples: ['/birthday set day:14 month:3', '/birthday setup channel:#general utc_offset:5'],
        relatedCommands: ['remind']
    },

    async execute(interaction) {
        const sub = interaction.options.getSubcommand();
        const guildId = interaction.guildId;
        const reply = (content, extra = {}) =>
            interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: quiet, ...extra });

        if (sub === 'set') {
            const day = interaction.options.getInteger('day');
            const month = interaction.options.getInteger('month');
            if (!birthdays.validDate(day, month)) return reply(`${MONTHS[month - 1]} does not have a day ${day}.`);
            birthdays.set(guildId, interaction.user.id, day, month);
            return reply(`Saved: ${day} ${MONTHS[month - 1]}.`);
        }

        if (sub === 'remove') {
            return reply(birthdays.remove(guildId, interaction.user.id) ? 'Your birthday was deleted.' : 'You have not saved a birthday.');
        }

        if (sub === 'view') {
            const user = interaction.options.getUser('user') ?? interaction.user;
            const row = birthdays.get(guildId, user.id);
            return reply(row ? `${user.username}: ${when(row)}` : `${user.username} has not saved a birthday.`);
        }

        if (sub === 'upcoming') {
            const cfg = birthdays.getConfig(guildId);
            const rows = birthdays.upcoming(guildId, Date.now(), cfg.utc_offset);
            if (!rows.length) return reply('No birthdays saved yet.');
            const lines = rows.map(r =>
                `<@${r.user_id}> - ${when(r)} (${r.in_days === 0 ? 'today' : r.in_days === 1 ? 'tomorrow' : `in ${r.in_days} days`})`);
            return interaction.reply({
                embeds: [embeds.card({ title: 'Upcoming birthdays', description: lines.join('\n') })],
                allowedMentions: quiet
            });
        }

        if (!canManage(interaction.member, PermissionFlagsBits.ManageGuild)) {
            return reply('You need the Manage Server permission to use this.');
        }

        const o = interaction.options;
        const patch = {};
        if (o.getBoolean('clear')) {
            patch.channel_id = null;
            patch.role_id = null;
        }
        const channel = o.getChannel('channel');
        const role = o.getRole('role');
        const message = o.getString('message');
        if (channel) patch.channel_id = channel.id;
        if (role) {
            const bot = await canBotManageRole(interaction.guild, role);
            if (!bot.ok) return reply('I cannot assign that role. Move my role above it first.');
            patch.role_id = role.id;
        }
        if (message !== null) patch.message = message.toLowerCase() === 'default' ? null : message;
        if (o.getInteger('utc_offset') !== null) patch.utc_offset = o.getInteger('utc_offset');

        const cfg = Object.keys(patch).length ? birthdays.setConfig(guildId, patch) : birthdays.getConfig(guildId);
        const offset = `UTC${cfg.utc_offset >= 0 ? '+' : ''}${cfg.utc_offset}`;
        return interaction.reply({
            embeds: [embeds.card({
                title: 'Birthday settings',
                fields: [
                    { name: 'Channel', value: cfg.channel_id ? `<#${cfg.channel_id}>` : 'Not set', inline: true },
                    { name: 'Role', value: cfg.role_id ? `<@&${cfg.role_id}>` : 'Not set', inline: true },
                    { name: 'Time zone', value: offset, inline: true },
                    { name: 'Message', value: cfg.message || birthdays.DEFAULT_MESSAGE }
                ]
            })],
            flags: MessageFlags.Ephemeral,
            allowedMentions: quiet
        });
    }
};
