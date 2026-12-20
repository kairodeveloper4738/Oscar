'use strict';

// /me: each member's own space in a server. Quiet hours, time capsules, how Oscar
// may contact them, and everything Oscar stores about them. Every control has a
// custom ID that starts with "oscar_me:", so it keeps working after a restart.

const {
    ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, StringSelectMenuOptionBuilder,
    ModalBuilder, TextInputBuilder, TextInputStyle, AttachmentBuilder, MessageFlags
} = require('discord.js');
const embeds = require('../utils/embeds');
const memberPrefs = require('./memberPrefs');
const quietHours = require('./quietHours');
const timeCapsules = require('./timeCapsules');
const featureSettings = require('./featureSettings');
const feedback = require('./feedback');

const PREFIX = 'oscar_me:';
const ephemeral = content => ({ content, flags: MessageFlags.Ephemeral });
const quiet = { parse: [] };

const DM_LABELS = {
    never: ['Never', 'Oscar does not send me DMs.'],
    important: ['Important only', 'Only things I need to know, like a problem with something I set up.'],
    everything: ['Everything', 'Also recaps and check-ins when a server uses them.']
};

const CAPSULE_ERRORS = {
    off: 'Time capsules are turned off in this server.',
    empty: 'Write something for the capsule first.',
    long: max => `A capsule can hold up to ${max} characters.`,
    when: 'I could not read that time. Use a length like 90d or 52w, or a date and time like 2027-06-01 12:00.',
    soon: 'A capsule has to wait at least a day.',
    far: 'A capsule can wait up to two years.',
    limit: max => `You can have ${max} capsules waiting at once. Cancel one first.`,
    filtered: 'That text uses a word this server does not allow.'
};

const show = (interaction, payload) =>
    (interaction.isMessageComponent?.() || interaction.isFromMessage?.())
        ? interaction.update(payload)
        : interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });

function describeQuiet(p) {
    if (p.quiet_start === null || p.quiet_end === null) return 'Off';
    return `${memberPrefs.formatClock(p.quiet_start)} to ${memberPrefs.formatClock(p.quiet_end)} (${p.tz ?? 'UTC'})`;
}

const button = (action, label, style = ButtonStyle.Secondary) =>
    new ButtonBuilder().setCustomId(`${PREFIX}${action}`).setLabel(label).setStyle(style);

function home(guild, user, note = null) {
    const prefs = memberPrefs.get(guild.id, user.id);
    const quietOn = featureSettings.isEnabled(guild.id, quietHours.FEATURE, true);
    const capsulesOn = featureSettings.isEnabled(guild.id, timeCapsules.FEATURE, true);

    const lines = [];
    if (quietOn) lines.push(`**Quiet hours:** ${describeQuiet(prefs)}`);
    if (capsulesOn) lines.push(`**Time capsules:** ${timeCapsules.listFor(guild.id, user.id).length} of ${timeCapsules.limitFor(guild.id)} waiting`);
    lines.push(`**Notifications:** ${DM_LABELS[prefs.dm_level][0]}`);

    const first = [];
    if (quietOn) first.push(button('quiet', 'Quiet hours'));
    if (capsulesOn) first.push(button('cap', 'Write a time capsule'), button('caps', 'My capsules'));
    first.push(button('notif', 'Notifications'));
    if (feedback.isEnabled(guild.id)) first.push(new ButtonBuilder().setCustomId(`oscar_fb:go:${guild.id}`).setLabel('Share feedback').setStyle(ButtonStyle.Secondary));

    const components = [
        new ActionRowBuilder().addComponents(...first.slice(0, 5)),
        new ActionRowBuilder().addComponents(button('data', 'My data'))
    ];

    return {
        content: note ?? undefined,
        embeds: [embeds.card({ title: `Your space in ${guild.name}`, description: lines.join('\n') })],
        components,
        allowedMentions: quiet
    };
}

const backRow = () => new ActionRowBuilder().addComponents(button('home', 'Back'));

function field(id, label, value, { required = true, max = 40, style = TextInputStyle.Short, placeholder = '' } = {}) {
    return new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style).setRequired(required).setMaxLength(max)
            .setValue(String(value ?? '')).setPlaceholder(placeholder)
    );
}

const quietForm = prefs => new ModalBuilder().setCustomId(`${PREFIX}quietform`).setTitle('Quiet hours').addComponents(
    field('start', 'Starts at (24 hour time, empty to turn off)', prefs.quiet_start === null ? '' : memberPrefs.formatClock(prefs.quiet_start), { required: false, max: 5, placeholder: '23:00' }),
    field('end', 'Ends at', prefs.quiet_end === null ? '' : memberPrefs.formatClock(prefs.quiet_end), { required: false, max: 5, placeholder: '08:00' }),
    field('zone', 'Your time zone', prefs.tz ?? '', { required: false, max: 40, placeholder: 'Europe/London or +05:45' })
);

const capsuleForm = channelId => new ModalBuilder().setCustomId(`${PREFIX}capform:${channelId}`).setTitle('Time capsule').addComponents(
    field('when', 'When should it be posted?', '', { max: 20, placeholder: '90d, 52w or 2027-06-01 12:00' }),
    field('text', 'Your message', '', { max: timeCapsules.MAX_LENGTH, style: TextInputStyle.Paragraph, placeholder: 'Write to the server, or to yourself.' })
);

function capsulesScreen(guild, user, note = null) {
    const rows = timeCapsules.listFor(guild.id, user.id);
    const lines = rows.map(r => `**${r.id}.** <t:${Math.floor(r.post_at / 1000)}:D> in <#${r.channel_id}>${r.failed_at ? ' (could not post)' : ''}\n${r.content.slice(0, 90)}${r.content.length > 90 ? '...' : ''}`);

    const components = [];
    if (rows.length) {
        components.push(new ActionRowBuilder().addComponents(
            new StringSelectMenuBuilder().setCustomId(`${PREFIX}capcancel`).setPlaceholder('Cancel a capsule')
                .addOptions(rows.slice(0, 25).map(r => new StringSelectMenuOptionBuilder().setLabel(`Capsule ${r.id}`).setDescription(r.content.slice(0, 90)).setValue(String(r.id))))
        ));
    }
    components.push(backRow());

    return {
        content: note ?? undefined,
        embeds: [embeds.card({ title: 'Your time capsules', description: lines.join('\n\n') || 'You have no capsules waiting.' })],
        components,
        allowedMentions: quiet
    };
}

function notificationsScreen(guild, user) {
    const level = memberPrefs.get(guild.id, user.id).dm_level;

    return {
        embeds: [embeds.card({ title: 'Notifications', description: 'Choose when Oscar may send you a DM. Oscar never sends a DM unless a feature needs one, and every feature checks this first.' })],
        components: [
            new ActionRowBuilder().addComponents(
                new StringSelectMenuBuilder().setCustomId(`${PREFIX}dm`).setPlaceholder('How Oscar may contact you')
                    .addOptions(memberPrefs.DM_LEVELS.map(v => new StringSelectMenuOptionBuilder().setLabel(DM_LABELS[v][0]).setDescription(DM_LABELS[v][1]).setValue(v).setDefault(v === level)))
            ),
            backRow()
        ]
    };
}

function dataScreen(guild, user) {
    const data = memberPrefs.exportData(guild.id, user.id);
    const lines = [
        `Saved preferences: ${data.preferences ? 'yes' : 'none'}`,
        `Time capsules waiting: ${data.timeCapsules.length}`,
        `Temporary roles running: ${data.temporaryRoles.length}`,
        `Feedback you sent: ${data.feedback.length}`
    ];

    return {
        embeds: [embeds.card({ title: 'Your data', description: `${lines.join('\n')}\n\nThis is everything Oscar stores about you in this server for these features. Messages you send are not stored by them.` })],
        components: [new ActionRowBuilder().addComponents(
            button('export', 'Download'),
            button('wipe', 'Delete everything', ButtonStyle.Danger),
            button('home', 'Back')
        )]
    };
}

async function handle(interaction) {
    if (!interaction.guild) return interaction.reply(ephemeral('This only works in a server.'));

    const [, action, extra] = interaction.customId.split(':');
    const guild = interaction.guild;
    const user = interaction.user;

    switch (action) {
        case 'home': return show(interaction, home(guild, user));
        case 'quiet': return interaction.showModal(quietForm(memberPrefs.get(guild.id, user.id)));
        case 'cap': return interaction.showModal(capsuleForm(interaction.channelId));
        case 'caps': return show(interaction, capsulesScreen(guild, user));
        case 'notif': return show(interaction, notificationsScreen(guild, user));
        case 'data': return show(interaction, dataScreen(guild, user));

        case 'quietform': {
            const start = interaction.fields.getTextInputValue('start').trim();
            const end = interaction.fields.getTextInputValue('end').trim();
            const zoneText = interaction.fields.getTextInputValue('zone').trim();

            if (!start && !end) {
                memberPrefs.clearQuiet(guild.id, user.id);
                return show(interaction, home(guild, user, 'Quiet hours are off.'));
            }

            const from = memberPrefs.parseClock(start);
            const to = memberPrefs.parseClock(end);
            if (from === null || to === null) return interaction.reply(ephemeral('Use 24 hour times like 23:00 and 08:00.'));
            if (from === to) return interaction.reply(ephemeral('The start and the end cannot be the same time.'));

            const current = memberPrefs.get(guild.id, user.id).tz;
            let zone = current;
            if (zoneText) {
                const parsed = memberPrefs.parseZone(zoneText);
                if (!parsed.ok) return interaction.reply(ephemeral('I could not read that time zone. Use a name like Europe/London or an offset like +05:45.'));
                zone = parsed.tz;
            }
            if (!zone) return interaction.reply(ephemeral('Add your time zone so I know when your quiet hours are, for example Europe/London or +05:45.'));

            memberPrefs.set(guild.id, user.id, { quiet_start: from, quiet_end: to, tz: zone });
            return show(interaction, home(guild, user, 'Quiet hours saved.'));
        }

        case 'capform': {
            const channelId = featureSettings.get(guild.id, timeCapsules.FEATURE, 'channel_id', null) ?? extra ?? interaction.channelId;
            const result = timeCapsules.create({
                guildId: guild.id, userId: user.id, channelId,
                when: interaction.fields.getTextInputValue('when'),
                content: interaction.fields.getTextInputValue('text')
            });

            if (!result.ok) {
                const message = CAPSULE_ERRORS[result.reason];
                return interaction.reply(ephemeral(typeof message === 'function' ? message(result.max) : message));
            }

            return show(interaction, home(guild, user, `Your capsule is saved. It will be posted in <#${channelId}> on <t:${Math.floor(result.postAt / 1000)}:D>.`));
        }

        case 'capcancel': {
            const id = Number(interaction.values[0]);
            const removed = timeCapsules.cancel(id, guild.id, user.id);
            return show(interaction, capsulesScreen(guild, user, removed ? 'Capsule cancelled.' : 'That capsule is already gone.'));
        }

        case 'dm': {
            const level = interaction.values[0];
            if (!memberPrefs.DM_LEVELS.includes(level)) return interaction.reply(ephemeral('That option is not available.'));
            memberPrefs.set(guild.id, user.id, { dm_level: level });
            return show(interaction, home(guild, user, 'Saved.'));
        }

        case 'export': {
            const file = new AttachmentBuilder(Buffer.from(JSON.stringify(memberPrefs.exportData(guild.id, user.id), null, 2)), { name: 'my-data.json' });
            return interaction.reply({ content: 'Here is your data.', files: [file], flags: MessageFlags.Ephemeral });
        }

        case 'wipe':
            return show(interaction, {
                embeds: [embeds.card({ title: 'Delete everything?', description: 'This removes your saved preferences, cancels every time capsule you have waiting and deletes the feedback you sent. It cannot be undone.' })],
                components: [new ActionRowBuilder().addComponents(button('wipeyes', 'Yes, delete', ButtonStyle.Danger), button('data', 'No, go back'))]
            });

        case 'wipeyes': {
            const removed = memberPrefs.deleteAll(guild.id, user.id);
            return show(interaction, home(guild, user, `Deleted. ${removed.capsules} capsule${removed.capsules === 1 ? '' : 's'} cancelled, ${removed.feedback} feedback entr${removed.feedback === 1 ? 'y' : 'ies'} removed and your preferences cleared.`));
        }

        default:
            return interaction.reply(ephemeral('That option is no longer available.'));
    }
}

module.exports = { PREFIX, home, capsulesScreen, notificationsScreen, dataScreen, handle };
