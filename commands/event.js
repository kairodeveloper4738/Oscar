const {
    SlashCommandBuilder,
    PermissionFlagsBits,
    ChannelType,
    MessageFlags,
    InteractionContextType
} = require('discord.js');

const events = require('../services/scheduledEvents');
const embeds = require('../utils/embeds');
const { canManage } = require('../utils/permissions');

const quiet = { parse: [] };
const idOption = o => o.setName('id').setDescription('The event number.').setRequired(true).setMinValue(1);

module.exports = {
    data: new SlashCommandBuilder()
        .setName('event')
        .setDescription('Schedule events with RSVP buttons and reminders.')
        .setContexts(InteractionContextType.Guild)
        .addSubcommand(sub =>
            sub.setName('create').setDescription('Schedule an event.')
                .addStringOption(o => o.setName('title').setDescription('Event name.').setRequired(true).setMaxLength(100))
                .addStringOption(o => o.setName('when').setDescription('YYYY-MM-DD HH:mm, or time from now like 2h or 1d12h.').setRequired(true).setMaxLength(32))
                .addStringOption(o => o.setName('description').setDescription('Details.').setMaxLength(1000))
                .addStringOption(o => o.setName('utc_offset').setDescription('Time zone of "when", for example +05:45 or -8. Default: UTC.').setMaxLength(10))
                .addIntegerOption(o => o.setName('reminder').setDescription('Minutes before the start to remind. Default: 30.').setMinValue(1).setMaxValue(10080))
                .addStringOption(o => o.setName('repeat').setDescription('Repeat this event. Requires a repeat-until date.').addChoices({ name: 'Daily', value: 'daily' }, { name: 'Weekly', value: 'weekly' }))
                .addStringOption(o => o.setName('repeat_until').setDescription('Last repeat date, YYYY-MM-DD, in the selected UTC offset.').setMaxLength(10))
                .addChannelOption(o => o.setName('channel').setDescription('Where to post it. Default: this channel.').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)))
        .addSubcommand(sub => sub.setName('list').setDescription('Upcoming events.'))
        .addSubcommand(sub =>
            sub.setName('attendees').setDescription('Who responded to an event.').addIntegerOption(idOption))
        .addSubcommand(sub =>
            sub.setName('cancel').setDescription('Cancel an event.').addIntegerOption(idOption)),

    meta: {
        category: 'Community',
        usage: '/event create <title> <when>',
        examples: ['/event create title:Game night when:2026-12-05 20:00 utc_offset:+05:45', '/event create title:Stream when:3h'],
        relatedCommands: ['remind', 'poll']
    },

    async execute(interaction) {
        const reply = (content, extra = {}) => interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: quiet, ...extra });
        const guildId = interaction.guildId;
        const sub = interaction.options.getSubcommand();

        if (sub === 'list') {
            const rows = events.upcoming(guildId);
            if (!rows.length) return reply('No upcoming events.');

            return interaction.reply({
                embeds: [embeds.card({
                    title: 'Upcoming events',
                    description: rows.map(e => `#${e.id} ${e.title} - <t:${Math.floor(e.starts_at / 1000)}:R>`).join('\n')
                })],
                flags: MessageFlags.Ephemeral
            });
        }

        if (sub === 'attendees') {
            const event = events.getForGuild(guildId, interaction.options.getInteger('id'));
            if (!event) return reply('There is no event with that number.');

            const lines = Object.entries(events.STATUS_LABEL).map(([key, label]) => {
                const ids = events.participants(event.id, key);
                const shown = ids.slice(0, 30).map(id => `<@${id}>`).join(', ');
                return `**${label} (${ids.length})**\n${ids.length ? shown + (ids.length > 30 ? ` and ${ids.length - 30} more` : '') : 'Nobody'}`;
            });

            return interaction.reply({
                embeds: [embeds.card({ title: event.title, description: lines.join('\n\n') })],
                flags: MessageFlags.Ephemeral,
                allowedMentions: quiet
            });
        }

        if (!canManage(interaction.member, PermissionFlagsBits.ManageEvents)) {
            return reply('You need the Manage Events permission for this.');
        }

        if (sub === 'cancel') {
            const event = events.getForGuild(guildId, interaction.options.getInteger('id'));
            if (!event) return reply('There is no event with that number.');
            if (!events.cancel(event.id)) return reply('That event is not scheduled any more.');

            await events.refreshMessage(interaction.client, events.get(event.id));
            return reply(`Cancelled ${event.title}.`);
        }

        const offset = events.parseOffset(interaction.options.getString('utc_offset'));
        if (offset === null) return reply('That time zone is not valid. Use a format like +05:45 or -8.');

        const startsAt = events.parseWhen(interaction.options.getString('when'), offset);
        if (!startsAt) return reply('I could not read that time. Use YYYY-MM-DD HH:mm, or a length of time like 2h or 1d12h.');
        if (startsAt <= Date.now() + 60 * 1000) return reply('The event has to start at least a minute from now.');
        if (startsAt > Date.now() + 366 * 86400000) return reply('Events can be scheduled up to a year ahead.');

        const repeat = interaction.options.getString('repeat');
        const repeatUntilInput = interaction.options.getString('repeat_until');
        let repeatUntil = null;
        if (repeat && !repeatUntilInput) return reply('Choose a repeat-until date when using recurrence.');
        if (!repeat && repeatUntilInput) return reply('Choose daily or weekly recurrence before setting repeat-until.');
        if (repeat) {
            if (!/^\d{4}-\d{2}-\d{2}$/.test(repeatUntilInput)) return reply('Repeat-until must use YYYY-MM-DD.');
            repeatUntil = events.parseWhen(`${repeatUntilInput} 23:59`, offset);
            if (!repeatUntil || repeatUntil <= startsAt || repeatUntil > Date.now() + 366 * 86400000) return reply('Repeat-until must be after the first event and within one year.');
        }

        const channel = interaction.options.getChannel('channel') ?? interaction.channel;
        const mine = channel.permissionsFor(interaction.guild.members.me);
        if (!mine?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks])) {
            return reply(`I need View Channel, Send Messages and Embed Links in ${channel}.`);
        }

        const id = events.create({
            guildId,
            channelId: channel.id,
            title: interaction.options.getString('title'),
            description: interaction.options.getString('description'),
            startsAt,
            remindMinutes: interaction.options.getInteger('reminder') ?? 30,
            createdBy: interaction.user.id,
            repeatIntervalMs: repeat === 'daily' ? 86400000 : repeat === 'weekly' ? 604800000 : 0,
            repeatUntil
        });

        if (!id) return reply(`A server can have ${events.MAX_ACTIVE_PER_GUILD} scheduled events at a time.`);

        try {
            await events.publish(channel, events.get(id));
        } catch (error) {
            events.cancel(id);
            return reply('The event could not be posted. Check my channel permissions and try again.');
        }
        return reply(`Event #${id} posted in ${channel}.${repeat ? ` It will repeat ${repeat} until ${repeatUntilInput}.` : ''}`);
    }
};
